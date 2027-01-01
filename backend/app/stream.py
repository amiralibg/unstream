"""Play a song that is not on disk: find its audio and relay it to the player.

SoundCloud and YouTube are asked at the same time and the first sure match plays
(`_find`). A SoundCloud song reaches the player as a local HLS playlist
whose pieces are fetched side by side (`media.py`), so it starts on the first
ten seconds instead of the last. A YouTube one is a direct media URL whose
bytes come through this process on the way to the `<audio>` element. Relaying
rather than handing the webview the URL is not optional:

  * The webview does not follow the app's connection setting. Everything
    else goes out through `net.py` — the proxy, the VPN on a SOCKS port —
    and a stream that went direct would fail for exactly the people that
    setting exists for.
  * YouTube's media URLs are tied to the headers they were issued with, and
    an `<audio>` element cannot be told to send any.

Upstream ranges are asked for in bounded chunks, never "everything from
here": googlevideo throttles or cuts off an open-ended request, which is the
same reason yt-dlp itself downloads in chunks. The browser takes a 206 that
covers less than it asked for and simply asks again.

A resolved source is cached per song until shortly before its URL expires,
because the player asks for many ranges of one song and resolution takes
seconds; a URL that turns out to be dead is dropped and resolved once more.

A webview that cannot play HLS says so (`hls=0`) and gets the same song as one
file once all of it is here. So does the rare page yt-dlp can only offer as
segments, fetched whole into a small cache and served from there.

Desktop only, with no setting to turn it on anywhere else: on
a server the bytes would cross its bandwidth for every listener, and
YouTube refuses datacenter addresses before any of this gets a turn.
"""

import os
import re
import threading
import time
import urllib.error
import urllib.request
from collections import OrderedDict
from collections.abc import Iterator
from concurrent.futures import ThreadPoolExecutor
from dataclasses import dataclass
from pathlib import Path
from urllib.parse import parse_qs, urlparse

from . import downloader, matching, media, sources, ytdlp
from .models import Track
from .ytdlp import base_opts


def __getattr__(name: str):
    if name == "DownloadError":
        from yt_dlp.utils import DownloadError as _DownloadError

        globals()["DownloadError"] = _DownloadError
        return _DownloadError
    raise AttributeError(f"module {__name__!r} has no attribute {name!r}")

# Progressive formats only. HLS and DASH are playlists of fragments, which a
# single relayed URL cannot carry; m4a first because every webview this app
# ships in can decode AAC, while Opus-in-WebM is patchy on WebKit.
FORMAT = (
    "bestaudio[ext=m4a][protocol^=http]/bestaudio[acodec=mp3][protocol^=http]"
    "/bestaudio[protocol^=http]/best[protocol^=http]"
)

CHUNK_BYTES = 4 * 1024 * 1024
_READ_BYTES = 64 * 1024
_CACHE_SIZE = 256
_DEFAULT_TTL = 3600
_EXPIRY_MARGIN = 300

# Songs yt-dlp fetched whole because their page had no single-file stream.
# Small, and trimmed to the most recent few.
CACHE_DIR = media.CACHE_DIR / "pages"
CACHE_FILES = 40
_CACHED_TTL = 6 * 3600

_MEDIA_TYPES = {
    "m4a": "audio/mp4",
    "mp4": "audio/mp4",
    "mp3": "audio/mpeg",
    "webm": "audio/webm",
    "opus": "audio/ogg",
    "ogg": "audio/ogg",
    "aac": "audio/aac",
}


def enabled() -> bool:
    return os.getenv("UNSTREAM_DESKTOP", "").lower() in ("1", "true", "yes")


class StreamError(Exception):
    """No playable audio could be found or reached for this song."""


@dataclass
class Source:
    url: str
    headers: dict
    ext: str
    expires: float
    # Set when the song was fetched whole into the cache: served from disk.
    path: Path | None = None
    # Set when the audio is arriving in segments: served as a local playlist.
    song: media.Song | None = None

    @property
    def media_type(self) -> str:
        return _MEDIA_TYPES.get(self.ext, "application/octet-stream")


_cache: "OrderedDict[str, Source]" = OrderedDict()
_cache_lock = threading.Lock()
# One resolution per song at a time: the player's first range request and a
# prefetch for the same song otherwise both pay for a search.
_key_locks: dict[str, threading.Lock] = {}


def key_for(track: Track) -> str:
    artist = ", ".join(track.artists).casefold().strip()
    return "|".join(
        (track.source_url or "", artist, track.title.casefold().strip(), str(track.duration_ms // 1000))
    )


def _expiry(url: str) -> float:
    """When a media URL stops working. googlevideo says so in `expire`;
    anything else gets an hour, which is shorter than any host we've seen."""
    try:
        raw = parse_qs(urlparse(url).query).get("expire", [""])[0]
        if raw.isdigit():
            return float(raw) - _EXPIRY_MARGIN
    except ValueError:
        pass
    return time.time() + _DEFAULT_TTL


def _trim_cache() -> None:
    try:
        files = sorted(CACHE_DIR.iterdir(), key=lambda p: p.stat().st_mtime, reverse=True)
    except OSError:
        return
    for old in files[CACHE_FILES:]:
        old.unlink(missing_ok=True)


def _fetch_whole(page_url: str) -> Source:
    """The song downloaded into the cache, for uploads that only offer
    segmented (HLS) streams. No re-encode: the audio is kept as it came."""
    CACHE_DIR.mkdir(parents=True, exist_ok=True)
    stem = re.sub(r"[^A-Za-z0-9_-]+", "_", page_url)[-80:]
    opts = base_opts(
        format="bestaudio/best",
        outtmpl=str(CACHE_DIR / f"{stem}.%(ext)s"),
        noplaylist=True,
        retries=3,
        socket_timeout=15,
        overwrites=True,
        noprogress=True,
    )
    info = ytdlp.run(opts, lambda ydl: ydl.extract_info(page_url, download=True))
    path = Path(info["requested_downloads"][0]["filepath"]) if info.get("requested_downloads") else None
    if path is None or not path.is_file():
        raise StreamError("The audio could not be fetched")
    _trim_cache()
    return Source(
        url="",
        headers={},
        ext=path.suffix.lstrip(".").lower(),
        expires=time.time() + _CACHED_TTL,
        path=path,
    )


def _extract(page_url: str) -> Source:
    if (
        ytdlp.is_youtube_url(page_url)
        and not ytdlp.has_cookies()
        and not ytdlp.POT_PROVIDER_URL
        and not ytdlp.player_clients()
    ):
        direct = ytdlp.youtube_direct_audio(page_url)
        if direct and direct.get("url"):
            media_url = direct["url"]
            return Source(
                url=media_url,
                headers=dict(direct.get("headers") or {}),
                ext=(direct.get("ext") or "m4a").lower(),
                expires=_expiry(media_url),
            )
    opts = base_opts(
        format=FORMAT,
        noplaylist=True,
        skip_download=True,
        retries=2,
        socket_timeout=15,
    )
    from yt_dlp.utils import DownloadError

    try:
        info = ytdlp.run(opts, lambda ydl: ydl.extract_info(page_url, download=False))
    except DownloadError as exc:
        if "Requested format is not available" not in str(exc):
            raise
        return _fetch_whole(page_url)
    if not info or not info.get("url"):
        raise StreamError("No playable format on that page")
    media = info["url"]
    return Source(
        url=media,
        headers=dict(info.get("http_headers") or {}),
        ext=(info.get("ext") or "").lower(),
        expires=_expiry(media),
    )


def _open_candidate(track: Track, item: sources.Candidate) -> Source:
    try:
        if item.open:
            song = item.open()
            if song.playlist.ranges or len(song.playlist.parts) == 1:
                # Progressive byte-range file (e.g. Audius MP3): relay directly
                # from the chosen URL once part 0 is ready instead of waiting
                # for the entire 12 MB file before playback begins.
                if song.done and song._file and song._file.is_file():
                    source = Source("", {}, song.playlist.ext, time.time() + _CACHED_TTL, path=song._file)
                else:
                    media_url = song.playlist.parts[0]
                    source = Source(media_url, {"User-Agent": "Unstream/0.6"}, song.playlist.ext, time.time() + _CACHED_TTL)
            else:
                song.part(0)  # prove the host is really serving it before saying yes
                source = Source("", {}, song.playlist.ext, time.time() + _CACHED_TTL, song=song)
        else:
            source = _extract(item.url)
    except Exception as exc:
        if ytdlp.is_refusal(exc):
            ytdlp.note_refusal()
        raise
    sources.remember(track, item.url)
    return source


def _first_that_opens(track: Track, items: list[sources.Candidate]) -> Source:
    last: Exception = StreamError("nothing matched")
    for item in items:
        try:
            return _open_candidate(track, item)
        except Exception as exc:  # noqa: BLE001 — every failure is "try the next"
            last = exc
            if ytdlp.is_refusal(exc):
                break
    raise last


def _find_on_youtube(track: Track) -> Source:
    if not ytdlp.probe():
        raise StreamError(ytdlp.bot_check_message())
    return _first_that_opens(track, sources.on_youtube(track))


_find_pool = ThreadPoolExecutor(max_workers=12, thread_name_prefix="find")


def _find(track: Track) -> Source:
    """The first upload that is certainly this song, from whoever has it.

    A download can afford to ask YouTube first and the others after. Someone
    who pressed play cannot, so all are asked at once: SoundCloud usually
    answers in about a second and wins when title, artist and length all
    agree. Anything less sure waits to see whether YouTube has better.
    """
    last: Exception | None = None
    for url in dict.fromkeys(u for u in (track.source_url, sources.remembered(track)) if u):
        if url != track.source_url and ytdlp.youtube_blocked() and ytdlp.is_youtube_url(url):
            continue
        try:
            return _open_candidate(track, sources.at(url))
        except Exception as exc:  # noqa: BLE001
            last = exc
            if url != track.source_url:
                sources.forget(track)

    on_youtube = None
    if not ytdlp.youtube_disabled() and not ytdlp.youtube_blocked():
        on_youtube = _find_pool.submit(_find_on_youtube, track)
    found: list[sources.Candidate] = []
    try:
        found = sources.on_soundcloud(track)
        sure = [c for c in found if c.score >= matching.STRONG]
        if sure or on_youtube is None:
            return _first_that_opens(track, sure or found)
    except Exception as exc:  # noqa: BLE001
        last = exc
    if on_youtube is not None:
        try:
            return on_youtube.result()
        except Exception as exc:  # noqa: BLE001
            last = exc
    try:
        return _first_that_opens(track, [c for c in found if c.score < matching.STRONG])
    except Exception as exc:  # noqa: BLE001
        last = last or exc
    if not found:
        try:
            return _first_that_opens(track, sources.on_audius(track))
        except Exception as exc:  # noqa: BLE001
            last = last or exc
    raise StreamError(f"Could not find this song to play: {last}")


def resolve(track: Track, *, fresh: bool = False) -> Source:
    key = key_for(track)
    with _cache_lock:
        lock = _key_locks.setdefault(key, threading.Lock())
    with lock:
        with _cache_lock:
            hit = _cache.get(key)
            if hit and not fresh and hit.expires > time.time() and not (hit.song and hit.song.failed):
                _cache.move_to_end(key)
                return hit
        source = _find(track)
        with _cache_lock:
            _cache[key] = source
            _cache.move_to_end(key)
            while len(_cache) > _CACHE_SIZE:
                old, _ = _cache.popitem(last=False)
                _key_locks.pop(old, None)
        return source


_RANGE = re.compile(r"^bytes=(\d*)-(\d*)$")


def _bounded(range_header: str | None) -> str:
    """The browser's range, capped at one chunk. A suffix range ("the last N
    bytes", which is how a player reads an MP4 index stored at the end) is
    passed through as it is — it is already bounded."""
    match = _RANGE.match((range_header or "").strip())
    if not match:
        return f"bytes=0-{CHUNK_BYTES - 1}"
    start, end = match.groups()
    if not start:
        return f"bytes=-{end}" if end else f"bytes=0-{CHUNK_BYTES - 1}"
    first = int(start)
    last = first + CHUNK_BYTES - 1
    if end:
        last = min(last, int(end))
    return f"bytes={first}-{last}"


@dataclass
class Relay:
    status: int
    headers: dict
    body: Iterator[bytes]


def _open(source: Source, byte_range: str):
    last: OSError | None = None
    for attempt in (0, 1):
        request = urllib.request.Request(source.url, headers={**source.headers, "Range": byte_range})
        try:
            return urllib.request.urlopen(request, timeout=20)
        except urllib.error.HTTPError:
            raise
        except OSError as exc:
            last = exc
            if attempt == 0:
                continue
            raise
    raise last  # pragma: no cover


def _from_file(source: Source, byte_range: str) -> Relay:
    """A cached song, served with the same ranges a relay would answer."""
    path = source.path
    size = path.stat().st_size
    start, _, end = byte_range.removeprefix("bytes=").partition("-")
    if not start:
        first, last = max(0, size - int(end or 0)), size - 1
    else:
        first, last = int(start), min(int(end) if end else size - 1, size - 1)
    if first >= size:
        raise StreamError("Range past the end of the song")
    length = last - first + 1

    def body() -> Iterator[bytes]:
        with path.open("rb") as handle:
            handle.seek(first)
            left = length
            while left > 0 and (chunk := handle.read(min(_READ_BYTES, left))):
                left -= len(chunk)
                yield chunk

    return Relay(
        status=206,
        headers={
            "Accept-Ranges": "bytes",
            "Cache-Control": "no-store",
            "Content-Length": str(length),
            "Content-Range": f"bytes {first}-{last}/{size}",
            "Content-Type": source.media_type,
        },
        body=body(),
    )


def _slice(data: bytes, media_type: str, range_header: str | None) -> Relay:
    """Bytes already in hand, honouring a range: AVFoundation opens every URL
    by asking for its first two bytes and gives up if it is not given them."""
    headers = {"Accept-Ranges": "bytes", "Cache-Control": "no-store", "Content-Type": media_type}
    match = _RANGE.match((range_header or "").strip())
    status, first, last = 200, 0, len(data) - 1
    if match and (match[1] or match[2]):
        if match[1]:
            first, last = int(match[1]), min(int(match[2]) if match[2] else last, last)
        else:
            first = max(0, len(data) - int(match[2]))
        if first > last:
            raise StreamError("Range past the end of the song")
        status = 206
        headers["Content-Range"] = f"bytes {first}-{last}/{len(data)}"
    chunk = data[first : last + 1]
    headers["Content-Length"] = str(len(chunk))
    return Relay(status=status, headers=headers, body=iter((chunk,)))


def _playlist(song: media.Song) -> bytes:
    seconds, ext = song.playlist.seconds, song.playlist.ext
    lines = [
        "#EXTM3U",
        "#EXT-X-VERSION:7",
        f"#EXT-X-TARGETDURATION:{int(max(seconds)) + 1}",
        "#EXT-X-MEDIA-SEQUENCE:0",
        "#EXT-X-PLAYLIST-TYPE:VOD",
    ]
    for i, length in enumerate(seconds):
        url = f"/api/stream/part/{song.id}/{i}.{ext}"
        if length:
            lines += [f"#EXTINF:{length:.5f},", url]
        else:
            lines.append(f'#EXT-X-MAP:URI="{url}"')
    return ("\n".join([*lines, "#EXT-X-ENDLIST"]) + "\n").encode()


def open_part(song_id: str, index: int, range_header: str | None) -> Relay:
    """One piece of a song that is playing, as soon as it has arrived."""
    song = media.by_id(song_id)
    if song is None:
        raise StreamError("That song is no longer loaded")
    try:
        data = song.part(index)
    except (media.MediaError, OSError) as exc:
        raise StreamError(str(exc)) from exc
    return _slice(data, _MEDIA_TYPES.get(song.playlist.ext, "audio/mp4"), range_header)


def _whole_file(song: media.Song) -> Source:
    """The song as one ordinary file, for a webview without HLS."""
    out = media.CACHE_DIR / song.id / f"whole.{song.playlist.ext}"
    if not out.is_file():
        raw = song.write_to(out.with_name(f"whole.{threading.get_ident()}.part"))
        temp = out.with_name(f"whole.{threading.get_ident()}.{song.playlist.ext}")
        try:
            if song.playlist.ranges or len(song.playlist.parts) == 1:
                os.replace(raw, out)
            else:
                downloader.remux(raw, temp)
                os.replace(temp, out)
        except downloader.DownloadError as exc:
            raise StreamError(str(exc)) from exc
        finally:
            raw.unlink(missing_ok=True)
    return Source("", {}, song.playlist.ext, time.time() + _CACHED_TTL, path=out)


def open_relay(track: Track, range_header: str | None, *, hls: bool = True) -> Relay:
    """Open the song at the requested range, re-resolving once if the cached
    URL has gone stale under us (403/404/410 from the media host)."""
    byte_range = _bounded(range_header)
    source = resolve(track)
    if source.song is not None:
        if hls and not source.song.playlist.ranges and len(source.song.playlist.parts) > 1:
            return _slice(_playlist(source.song), "application/vnd.apple.mpegurl", range_header)
        try:
            source = _whole_file(source.song)
        except (media.MediaError, OSError) as exc:
            raise StreamError(str(exc)) from exc
    if source.path is not None:
        if not source.path.is_file():
            source = resolve(track, fresh=True)
        if source.path is not None:
            return _from_file(source, byte_range)
    try:
        upstream = _open(source, byte_range)
    except urllib.error.HTTPError as exc:
        if exc.code == 416:
            raise
        if exc.code not in (403, 404, 410):
            raise StreamError(f"The audio host answered {exc.code}") from exc
        source = resolve(track, fresh=True)
        if source.song is not None:
            # YouTube's link died and the song turned up on SoundCloud instead:
            # the same request again now gets the playlist.
            return open_relay(track, range_header, hls=hls)
        upstream = _open(source, byte_range)
    except OSError as exc:
        raise StreamError(f"Could not reach the audio host: {exc}") from exc

    headers = {"Accept-Ranges": "bytes", "Cache-Control": "no-store"}
    for name in ("Content-Length", "Content-Range"):
        value = upstream.headers.get(name)
        if value:
            headers[name] = value
    status = upstream.status
    if status == 200 and headers.get("Content-Range"):
        status = 206

    def body() -> Iterator[bytes]:
        with upstream:
            while chunk := upstream.read(_READ_BYTES):
                yield chunk

    return Relay(status=status, headers=headers | {"Content-Type": source.media_type}, body=body())
