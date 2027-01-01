"""Find a track's audio, download it, encode it and tag it.

Pipeline per track:
  1. `sources.candidates()` lists the uploads that really are this song, best
     first: the track's own page if it has one, YouTube, then SoundCloud.
  2. The first that comes down whole wins. SoundCloud audio is fetched as
     parallel segments (`media.py`), YouTube's through yt-dlp. For
     an mp3 quality ffmpeg encodes at the requested bitrate. For "original"
     the upload's own stream is kept as-is, with no re-encode.
  3. The file's length is checked against the catalog's, so a thirty-second
     preview is never called a download.
  4. Tags + album art from the catalog metadata go in with mutagen, in
     whatever tag format the resulting container speaks.
"""

import base64
import collections
import re
import shutil
import subprocess
import threading
import time
from concurrent.futures import Future, ThreadPoolExecutor
from pathlib import Path
from typing import Callable

from . import analytics, lyrics, matching, media, net, sources, ytdlp
from .models import Track
from .ytdlp import base_opts

# Background pool for overlapping lyrics + cover fetching with audio downloads
# so slow metadata/lyrics calls never stall the scarce download workers.
_meta_pool = ThreadPoolExecutor(max_workers=6, thread_name_prefix="meta-prefetch")
# Shared pool for parallel byte-range chunks of direct progressive streams.
_range_pool = ThreadPoolExecutor(max_workers=12, thread_name_prefix="yt-range")
_RANGE_CHUNK_BYTES = 1024 * 1024
_RANGE_CONCURRENCY = 4

# Cache album cover bytes across tracks sharing the same cover_url.
_COVER_CACHE_MAX = 128
_COVER_CACHE_TTL = 900.0
_cover_lock = threading.Lock()
_cover_cache: collections.OrderedDict[str, tuple[float, bytes | None]] = collections.OrderedDict()

# What the user can ask for. The mp3 values are lame bitrates in kbps; the
# source upload is already lossy, so 320 adds no detail — it just stops the
# re-encode from throwing more away. "original" skips the encode entirely and
# keeps the upload's own stream, which is both the best fidelity available and
# the fastest: the encode is often longer than the download. It asks for m4a
# first, because that is the one every phone, car and player reads.
BITRATES = ("128", "192", "320")
ORIGINAL = "original"
QUALITIES = (*BITRATES, ORIGINAL)
DEFAULT_QUALITY = ORIGINAL

# Extensions the manual ffmpeg fallback will happily convert.
_AUDIO_EXTS = {".webm", ".m4a", ".opus", ".ogg", ".aac", ".wav", ".flac", ".mp4"}


class DownloadError(Exception):
    pass


class Cancelled(Exception):
    """The caller asked for this download to stop. Not a failure.

    Its own type rather than a DownloadError, because the retry loop below
    treats every failure as worth another attempt — and a cancellation is the
    one exception that must travel straight out.
    """


def _stop_if_cancelled(should_cancel: Callable[[], bool] | None) -> None:
    if should_cancel and should_cancel():
        raise Cancelled()


def safe_filename(name: str) -> str:
    return re.sub(r'[\\/:*?"<>|]', "_", name).strip().rstrip(".") or "track"


def _with_ext(dest: Path, ext: str) -> Path:
    """`dest` + ".ext". Not `with_suffix`: that treats a dot inside the
    title as an extension ("Still D.R.E" would become "Still D.mp3")."""
    return dest.with_name(f"{dest.name}.{ext}")


def _sibling_outputs(dest: Path) -> list[Path]:
    """Every file yt-dlp may have produced for this stem (dest.<ext>)."""
    if not dest.parent.exists():
        return []
    prefix = dest.name + "."
    return [p for p in dest.parent.iterdir() if p.name.startswith(prefix)]


def _clean_partials(dest: Path, keep_part: bool = False) -> None:
    """Drop leftovers from a failed attempt so a retry starts clean.

    A stale .part or half-converted .webm makes yt-dlp resume a broken
    download, which is one way ffmpeg ends up with no mp3 to produce.
    When `keep_part` is true, `.part` files are preserved so yt-dlp can
    resume a partial download on retry (critical for large files / flaky
    connections). Only cancelled downloads should drop everything.
    """
    for path in _sibling_outputs(dest):
        if keep_part and path.suffix == ".part":
            continue
        # also keep .ytdl temp fragments when resuming
        if keep_part and path.suffix in (".ytdl", ".temp"):
            continue
        path.unlink(missing_ok=True)


def _run_ffmpeg(args: list[str], produced: Path, what: str) -> None:
    proc = subprocess.run(
        ["ffmpeg", "-y", *args, str(produced)], capture_output=True, timeout=300
    )
    if proc.returncode != 0 or not produced.exists():
        produced.unlink(missing_ok=True)  # ffmpeg may leave an empty shell
        tail = proc.stderr.decode(errors="replace").strip().splitlines()[-1:]
        raise DownloadError(f"ffmpeg {what} failed: {' '.join(tail)}")


def _ffmpeg_convert(source: Path, mp3: Path, bitrate: str = "192") -> None:
    _run_ffmpeg(
        ["-i", str(source), "-vn", "-codec:a", "libmp3lame", "-b:a", f"{bitrate}k"],
        mp3,
        "conversion",
    )


def remux(source: Path, out: Path) -> None:
    """Joined segments are a fragmented file; a copy-codec pass makes it an
    ordinary one that seeks properly and can carry tags. Nothing is re-encoded."""
    flags = ["-movflags", "+faststart"] if out.suffix == ".m4a" else []
    _run_ffmpeg(["-i", str(source), "-vn", "-codec:a", "copy", *flags], out, "remux")


def _downloaded_audio(dest: Path) -> Path | None:
    """The largest raw audio file yt-dlp left behind for this stem."""
    files = [p for p in _sibling_outputs(dest) if p.suffix.lower() in _AUDIO_EXTS]
    return max(files, key=lambda p: p.stat().st_size) if files else None


def _keep_original(dest: Path) -> Path:
    """Return the untouched stream, moved into a pure-audio container.

    Nothing is re-encoded — every case below is a copy-codec container swap.
    It exists because "original" promises the upload's own *audio*, and both
    of the containers that can smuggle a video track in (webm, mp4) either
    baffle mutagen or arrive as a music video instead of a song:

      * YouTube's audio-only streams are webm (Opus), which mutagen cannot
        tag, so they are remuxed into .opus (or .ogg for the Vorbis cases).
      * A video with no audio-only stream falls back to a combined mp4 whose
        audio track *is* the song — dropping the picture keeps the music and
        names the file honestly (.m4a) instead of shipping a video clip.

    A real m4a/opus/ogg/aac/flac stream is already pure audio and is returned
    untouched.
    """
    source = _downloaded_audio(dest)
    if source is None:
        raise DownloadError("no audio file was produced")
    suffix = source.suffix.lower()
    if suffix not in (".webm", ".mp4"):
        return source

    remux = ["-i", str(source), "-vn", "-codec:a", "copy"]
    if suffix == ".mp4":
        # The mp4 fallback's audio is AAC; .m4a is its honest, taggable name.
        out = _with_ext(dest, "m4a")
        _run_ffmpeg(remux, out, "remux")
    else:
        try:
            # YouTube's webm audio is Opus in practice; .opus is the honest name.
            out = _with_ext(dest, "opus")
            _run_ffmpeg(remux, out, "remux")
        except DownloadError:
            # Vorbis (or anything else the Opus muxer rejects) still fits in Ogg.
            out = _with_ext(dest, "ogg")
            _run_ffmpeg(remux, out, "remux")
    source.unlink(missing_ok=True)
    return out


def _download_ranged(
    url: str,
    headers: dict[str, str],
    content_length: int,
    out_path: Path,
    on_progress: Callable[[float], None] | None,
    should_cancel: Callable[[], bool] | None,
) -> Path:
    """Download a direct progressive audio URL in parallel 1 MB byte-range
    chunks over the pooled HTTP client."""
    ranges = [
        (start, min(start + _RANGE_CHUNK_BYTES - 1, content_length - 1))
        for start in range(0, content_length, _RANGE_CHUNK_BYTES)
    ]
    total = len(ranges)
    results: list[bytes | None] = [None] * total
    done_bytes = 0
    done_lock = threading.Lock()
    stop_event = threading.Event()
    first_err: list[Exception] = []

    def fetch_one(idx: int, start: int, end: int) -> None:
        nonlocal done_bytes
        if stop_event.is_set() or (should_cancel and should_cancel()):
            return
        try:
            data = net.fetch_steady(
                url,
                headers={**headers, "Range": f"bytes={start}-{end}"},
                timeout=15.0,
                hedge_after=4.0,
                attempts=4,
            )
        except Exception as exc:  # noqa: BLE001
            with done_lock:
                if not first_err:
                    first_err.append(exc)
                stop_event.set()
            return
        with done_lock:
            results[idx] = data
            done_bytes += len(data)
            frac = min(1.0, done_bytes / content_length)
        if on_progress:
            on_progress(frac)

    # Bound in-flight chunks per track to _RANGE_CONCURRENCY so a single track
    # stays polite to the CDN while keeping the pipe saturated.
    sem = threading.Semaphore(_RANGE_CONCURRENCY)

    def bounded(idx: int, start: int, end: int) -> None:
        with sem:
            fetch_one(idx, start, end)

    futures = [_range_pool.submit(bounded, i, a, b) for i, (a, b) in enumerate(ranges)]
    try:
        for fut in futures:
            while not fut.done():
                if should_cancel and should_cancel():
                    stop_event.set()
                    raise Cancelled()
                fut.result(timeout=0.2) if fut.done() else time.sleep(0.05)
            fut.result()
    except Cancelled:
        stop_event.set()
        raise

    _stop_if_cancelled(should_cancel)
    if first_err:
        raise first_err[0]
    out_path.parent.mkdir(parents=True, exist_ok=True)
    with out_path.open("wb") as handle:
        for chunk in results:
            if chunk is None:
                raise DownloadError("incomplete ranged download")
            handle.write(chunk)
    return out_path


def download_audio(
    url: str,
    dest: Path,
    on_progress: Callable[[float], None] | None = None,
    quality: str = DEFAULT_QUALITY,
    should_cancel: Callable[[], bool] | None = None,
) -> Path:
    """Download `url` into `dest` (a path without extension) at `quality`.

    Returns the audio file actually produced — an mp3 for a bitrate, or the
    upload's own m4a/opus for "original".

    `should_cancel` is polled from the progress hook, which is the only thread
    of control the caller has while bytes are moving; a transfer is otherwise
    uninterruptible until the whole file is down.
    """
    if (
        ytdlp.is_youtube_url(url)
        and not ytdlp.has_cookies()
        and not ytdlp.POT_PROVIDER_URL
        and not ytdlp.player_clients()
    ):
        direct = ytdlp.youtube_direct_audio(url)
        if direct and direct["content_length"] > 0:
            raw = _with_ext(dest, direct["ext"])
            try:
                _download_ranged(
                    direct["url"],
                    direct["headers"],
                    direct["content_length"],
                    raw,
                    on_progress,
                    should_cancel,
                )
                if quality == ORIGINAL:
                    return _keep_original(dest)
                mp3 = _with_ext(dest, "mp3")
                _ffmpeg_convert(raw, mp3, quality)
                raw.unlink(missing_ok=True)
                return mp3
            except Cancelled:
                raise
            except Exception:  # noqa: BLE001 — fall through to yt-dlp
                _clean_partials(dest)

    from yt_dlp.utils import DownloadCancelled

    def hook(status: dict) -> None:
        # yt-dlp's own signal for "stop, this was called off" — anything else
        # raised here is reported as a download failure and retried.
        if should_cancel and should_cancel():
            raise DownloadCancelled()
        if on_progress and status.get("status") == "downloading":
            total = status.get("total_bytes") or status.get("total_bytes_estimate")
            if total:
                on_progress(status.get("downloaded_bytes", 0) / total)

    is_soundcloud = "soundcloud.com" in url
    opts = base_opts(
        include_cookies=not is_soundcloud,
        # Never a "preview" stream: SoundCloud lists its thirty-second clips
        # beside the real thing, and with the song locked they are all there is.
        format=(
            "bestaudio[ext=m4a][format_id!*=preview]/bestaudio[format_id!*=preview]"
            "/best[format_id!*=preview]"
        ),
        outtmpl=str(dest) + ".%(ext)s",
        noplaylist=True,
        retries=5,
        fragment_retries=5,
        concurrent_fragment_downloads=4,
        socket_timeout=15,
        nopart=False,
        overwrites=True,
        progress_hooks=[hook],
    )
    if quality != ORIGINAL:
        opts["postprocessors"] = [
            {
                "key": "FFmpegExtractAudio",
                "preferredcodec": "mp3",
                "preferredquality": quality,
            }
        ]

    try:
        ytdlp.run(opts, lambda ydl: ydl.download([url]))
    except DownloadCancelled as exc:
        raise Cancelled() from exc
    # A postprocessor runs after the last progress hook fires, so the encode
    # of a file nobody wants any more can only be caught here.
    _stop_if_cancelled(should_cancel)

    if quality == ORIGINAL:
        return _keep_original(dest)

    mp3 = _with_ext(dest, "mp3")
    if mp3.exists():
        return mp3

    # The postprocessor sometimes leaves the raw audio behind (odd container,
    # interrupted convert). Salvage it with a direct ffmpeg pass instead of
    # declaring the track failed.
    source = _downloaded_audio(dest)
    if source:
        _ffmpeg_convert(source, mp3, quality)
        source.unlink(missing_ok=True)
        return mp3
    raise DownloadError("no audio file was produced")


def _download_song(
    song: media.Song,
    dest: Path,
    on_progress: Callable[[float], None],
    quality: str,
    should_cancel: Callable[[], bool] | None,
) -> Path:
    """A song arriving in segments, into `dest` at `quality`."""
    ext = song.playlist.ext
    cached_whole = media.CACHE_DIR / song.id / f"whole.{ext}"
    if quality == ORIGINAL and cached_whole.is_file():
        _stop_if_cancelled(should_cancel)
        out = _with_ext(dest, ext)
        out.parent.mkdir(parents=True, exist_ok=True)
        shutil.copyfile(cached_whole, out)
        if on_progress:
            on_progress(1.0)
        return out

    raw = song.write_to(
        _with_ext(dest, "part"), on_progress, lambda: _stop_if_cancelled(should_cancel)
    )
    try:
        if quality != ORIGINAL:
            out = _with_ext(dest, "mp3")
            _ffmpeg_convert(raw, out, quality)
        elif song.playlist.ranges or len(song.playlist.parts) == 1:
            # Progressive file fetched in byte ranges (e.g. Audius MP3): already
            # a contiguous container, no fragmented-MP4 remux required.
            out = _with_ext(dest, ext)
            raw.replace(out)
        else:
            out = _with_ext(dest, ext)
            remux(raw, out)
            try:
                cached_whole.parent.mkdir(parents=True, exist_ok=True)
                tmp_whole = cached_whole.with_name(f"whole.{threading.get_ident()}.tmp")
                shutil.copyfile(out, tmp_whole)
                tmp_whole.replace(cached_whole)
            except OSError:
                pass  # cache write is best-effort
    finally:
        raw.unlink(missing_ok=True)
    _stop_if_cancelled(should_cancel)
    return out


def _audio_seconds(path: Path) -> float:
    from mutagen import File as MutagenFile

    try:
        return float(MutagenFile(path).info.length)
    except Exception:  # noqa: BLE001 — unreadable means unknown, not short
        return 0.0


def _require_whole_song(path: Path, track: Track) -> None:
    seconds = _audio_seconds(path)
    if seconds and not matching.is_full_length(track, seconds):
        raise DownloadError(f"That upload is only a {seconds:.0f}-second clip")


def _cover_bytes(track: Track) -> bytes | None:
    url = track.cover_url
    if not url:
        return None
    now = time.monotonic()
    with _cover_lock:
        hit = _cover_cache.get(url)
        if hit is not None and (now - hit[0]) < _COVER_CACHE_TTL:
            _cover_cache.move_to_end(url)
            return hit[1]
    try:
        data = net.fetch_steady(url, timeout=8, attempts=3)
    except OSError:
        data = None  # cover art is nice-to-have
    with _cover_lock:
        _cover_cache[url] = (time.monotonic(), data)
        _cover_cache.move_to_end(url)
        while len(_cover_cache) > _COVER_CACHE_MAX:
            _cover_cache.popitem(last=False)
    return data


def _tag_mp3(path: Path, track: Track, cover: bytes | None, lyrics_text: str | None) -> None:
    from mutagen.id3 import APIC, ID3, TALB, TDRC, TIT2, TPE1, TPE2, TRCK, USLT

    tags = ID3()
    tags.add(TIT2(encoding=3, text=track.title))
    tags.add(TPE1(encoding=3, text=", ".join(track.artists)))
    tags.add(TPE2(encoding=3, text=track.artists[0] if track.artists else ""))
    tags.add(TALB(encoding=3, text=track.album))
    if track.track_number:
        tags.add(TRCK(encoding=3, text=str(track.track_number)))
    if track.release_date:
        tags.add(TDRC(encoding=3, text=track.release_date[:4]))
    if lyrics_text:
        # `lang` is ISO 639-2: 'fas' for Arabic-script text (Persian, Arabic),
        # 'eng' otherwise — players use it to pick an LRC file per language.
        tags.add(
            USLT(
                encoding=3,
                lang=lyrics.detect_lang(lyrics_text),
                desc="",
                text=lyrics_text,
            )
        )
    if cover:
        tags.add(
            APIC(
                encoding=3,
                mime="image/jpeg",
                type=3,  # front cover
                desc="Cover",
                data=cover,
            )
        )
    tags.save(path)


def _tag_mp4(path: Path, track: Track, cover: bytes | None, lyrics_text: str | None) -> None:
    """iTunes-style atoms, for the m4a an "original" download usually is."""
    from mutagen.mp4 import MP4, MP4Cover

    audio = MP4(path)
    if audio.tags is None:
        audio.add_tags()
    tags = audio.tags
    tags["\xa9nam"] = [track.title]
    tags["\xa9ART"] = [", ".join(track.artists)]
    tags["aART"] = [track.artists[0] if track.artists else ""]
    tags["\xa9alb"] = [track.album]
    if track.track_number:
        tags["trkn"] = [(track.track_number, 0)]
    if track.release_date:
        tags["\xa9day"] = [track.release_date[:4]]
    if lyrics_text:
        tags["\xa9lyr"] = [lyrics_text]
    if cover:
        tags["covr"] = [MP4Cover(cover, imageformat=MP4Cover.FORMAT_JPEG)]
    audio.save()


def _tag_ogg(path: Path, track: Track, cover: bytes | None, lyrics_text: str | None) -> None:
    """Vorbis comments — mutagen picks Opus vs Vorbis from the file itself."""
    from mutagen import File as MutagenFile
    from mutagen.flac import Picture

    audio = MutagenFile(path)
    if audio is None:
        return
    audio["title"] = [track.title]
    audio["artist"] = [", ".join(track.artists)]
    audio["albumartist"] = [track.artists[0] if track.artists else ""]
    audio["album"] = [track.album]
    if track.track_number:
        audio["tracknumber"] = [str(track.track_number)]
    if track.release_date:
        audio["date"] = [track.release_date[:4]]
    if lyrics_text:
        audio["lyrics"] = [lyrics_text]
    if cover:
        picture = Picture()
        picture.data = cover
        picture.type = 3  # front cover
        picture.mime = "image/jpeg"
        # Ogg carries art as a base64 FLAC picture block in a comment.
        audio["metadata_block_picture"] = [
            base64.b64encode(picture.write()).decode("ascii")
        ]
    audio.save()


_TAGGERS = {
    ".mp3": _tag_mp3,
    ".m4a": _tag_mp4,
    ".mp4": _tag_mp4,
    ".opus": _tag_ogg,
    ".ogg": _tag_ogg,
    ".oga": _tag_ogg,
}


def embed_tags(
    path: Path,
    track: Track,
    lyrics_text: str | None = None,
    *,
    cover: bytes | None = None,
    _cover_fetched: bool = False,
) -> None:
    """Write catalog metadata + art (+ lyrics) in whatever format the file speaks.

    A container with no tag support (raw aac, wav) is left alone — the
    audio is still perfectly good, it just arrives unlabelled.
    """
    tagger = _TAGGERS.get(path.suffix.lower())
    if tagger:
        art = cover if _cover_fetched else _cover_bytes(track)
        tagger(path, track, art, lyrics_text)


def _write_lrc(audio: Path, synced: str) -> None:
    """Drop the time-synced lyric next to the audio as `<stem>.lrc`.

    The embedded frame can only hold words; timings have to live in a
    sidecar, which is also the convention every desktop player already
    reads. This is what lets the karaoke view run with no network — the
    file and its timings travel together.
    """
    try:
        audio.with_suffix(".lrc").write_text(synced, encoding="utf-8")
    except OSError:
        pass  # a lyric is never worth failing a download over


def _find_lyrics(track: Track) -> lyrics.Lyrics | None:
    """Best-effort lyrics for embedding. Never raises, never blocks a download.

    Same contract as cover art: nice to have, silent when it fails.

    The outcome is counted here and not only at the API, because embedding is
    where most lookups happen: an album asks once per track, while the sheet is
    opened one song at a time. Anything that is not a clear found-or-absent
    counts as "unavailable" — including a bug in here, which is the honest
    reading, since what it means is that we did not get an answer.
    """
    artist = ", ".join(track.artists)
    outcome, result = "unavailable", None
    try:
        found = lyrics.fetch(artist, track.title, track.album, track.duration_ms / 1000)
        outcome = "found" if found else "absent"
        result = found or None
    except Exception:
        pass  # a lyric is never worth failing a download over
    # `record` swallows its own errors, so counting cannot cost a download.
    analytics.record("lyrics_embed", detail=outcome, label=f"{artist} - {track.title}")
    return result


# How long a finished song waits for its lyrics. They start loading with the
# audio, so they are nearly always there first; past this the song is worth
# more than the words, which the app looks up again when someone opens them.
_LYRICS_PATIENCE = 6.0


def _settled(future: Future | None, timeout: float):
    if future is None:
        return None
    try:
        return future.result(timeout=timeout)
    except Exception:  # noqa: BLE001 — art and words are extras, late or not
        return None


def _fetch(
    candidate: sources.Candidate,
    dest: Path,
    on_progress: Callable[[float], None],
    quality: str,
    should_cancel: Callable[[], bool] | None,
) -> Path:
    if candidate.open is not None:
        return _download_song(candidate.open(), dest, on_progress, quality, should_cancel)
    return download_audio(candidate.url, dest, on_progress, quality, should_cancel)


# Rounds over every source when the connection itself keeps failing, and the
# pause before each: long enough for a VPN to reconnect.
_ROUND_PAUSES = (0, 3, 10)


def download_track(
    track: Track,
    out_dir: Path,
    on_progress: Callable[[str, float], None],
    filename: str | None = None,
    quality: str = DEFAULT_QUALITY,
    on_source: Callable[[str, int], None] | None = None,
    embed_lyrics: bool = True,
    should_cancel: Callable[[], bool] | None = None,
) -> Path:
    """Full pipeline for one track. Reports (stage, fraction) via callback.

    `filename` (no extension) lets the caller guarantee a unique name —
    two tracks sharing one stem would otherwise clobber each other's files
    mid-download when they run concurrently. `quality` is an mp3 bitrate in
    kbps or "original"; see QUALITIES.

    `on_source` is told which upload each attempt settled on, and which
    attempt it was.

    `embed_lyrics` toggles the best-effort lyric lookup that runs during
    tagging; its failure is swallowed by `_find_lyrics`, so lyrics can never
    make a track fail that would otherwise download fine.

    `should_cancel` makes the whole pipeline abandonable: it is polled between
    attempts and while bytes move, and raises `Cancelled` rather than a
    `DownloadError`, so the loop below cannot mistake being called off for a
    broken upload and go looking for another one. Partial files are cleaned up
    on the way out — a cancelled download leaves nothing behind.
    """
    if quality not in QUALITIES:
        raise DownloadError(f"Unsupported quality: {quality}")
    out_dir.mkdir(parents=True, exist_ok=True)
    stem = safe_filename(filename or f"{', '.join(track.artists)} - {track.title}")
    dest = out_dir / stem

    if shutil.which("ffmpeg") is None:
        raise DownloadError("ffmpeg is not installed or not on PATH")

    # Cover art and lyrics load beside the audio, so slow lookups finish while
    # bytes are moving instead of holding the worker afterwards.
    cover_future: Future[bytes | None] | None = (
        _meta_pool.submit(_cover_bytes, track) if track.cover_url else None
    )
    lyrics_future: Future[lyrics.Lyrics | None] | None = (
        _meta_pool.submit(_find_lyrics, track) if embed_lyrics else None
    )

    problems: list[Exception] = []
    tried = 0
    refused = False
    audio: Path | None = None
    try:
        for round_no, pause in enumerate(_ROUND_PAUSES):
            if round_no:
                on_progress("retrying", 0.0)
                _pause(pause, should_cancel)
            problems = []
            _stop_if_cancelled(should_cancel)
            on_progress("searching", 0.0)
            for candidate in sources.candidates(track, problems):
                _stop_if_cancelled(should_cancel)
                tried += 1
                if on_source:
                    on_source(candidate.url, tried)
                _clean_partials(dest)
                on_progress("downloading", 0.0)
                try:
                    audio = _fetch(
                        candidate,
                        dest,
                        lambda frac: on_progress("downloading", frac),
                        quality,
                        should_cancel,
                    )
                    _require_whole_song(audio, track)
                except Cancelled:
                    raise
                except Exception as exc:  # noqa: BLE001 — on to the next upload
                    audio = None
                    problems.append(exc)
                    if ytdlp.is_refusal(exc):
                        ytdlp.note_refusal()
                    if candidate.url == sources.remembered(track):
                        sources.forget(track)
                    on_progress("searching", 0.0)
                    continue
                if ytdlp.is_youtube_url(candidate.url):
                    ytdlp.note_success()
                sources.remember(track, candidate.url)
                break
            refused = refused or any(ytdlp.is_refusal(p) for p in problems)
            if audio is not None:
                break
            # Only a broken connection is worth another round. A song that is
            # nowhere will still be nowhere in ten seconds.
            if not any(net.error_kind(str(p)) == "network" for p in problems):
                break
    except Cancelled:
        # Whatever came down is half a song nobody asked to keep, and the stem
        # is reused verbatim on a later download of the same track.
        _clean_partials(dest)
        raise

    if audio is None:
        _clean_partials(dest)
        raise _failure(problems, refused or ytdlp.youtube_blocked())

    on_progress("tagging", 1.0)
    found = _settled(lyrics_future, _LYRICS_PATIENCE)
    cover = _settled(cover_future, _LYRICS_PATIENCE)
    try:
        embed_tags(audio, track, found.plain if found else None, cover=cover, _cover_fetched=True)
    except Exception:  # noqa: BLE001
        pass  # an unlabelled song is still the song
    if found and found.synced:
        _write_lrc(audio, found.synced)
    return audio


def _pause(seconds: float, should_cancel: Callable[[], bool] | None) -> None:
    until = time.monotonic() + seconds
    while time.monotonic() < until:
        _stop_if_cancelled(should_cancel)
        time.sleep(0.2)


def _failure(problems: list[Exception], refused: bool) -> DownloadError:
    """The one cause worth reporting, out of everything that went wrong.

    Several sources failing leaves several messages, and the last is rarely the
    useful one. A dead connection explains all the others; YouTube's refusal
    has a setting that fixes it; and only then is the song simply not there.
    """
    network = next((p for p in problems if net.error_kind(str(p)) == "network"), None)
    if network is not None:
        error = DownloadError(str(network))
        error.__cause__ = network
    elif refused:
        error = DownloadError(ytdlp.bot_check_message())
    else:
        detail = f" ({problems[-1]})" if problems else ""
        error = DownloadError(f"No full-length match for this song was found{detail}")
    if problems and error.__cause__ is None:
        error.__cause__ = problems[-1]
    return error
