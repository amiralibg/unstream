"""One song's audio, fetched as segments and usable before all of it is here.

SoundCloud serves songs as HLS: a playlist of ten-second pieces. yt-dlp fetches
those one after another and hands over the file at the end, which made playing
a song mean downloading it first, and made one stalled piece stall everything.

`Song` fetches the pieces side by side, retries each on its own, and gives any
piece out as soon as it lands. The player asks for pieces in the order it needs
them; a download waits for the whole. Both use the same object, so a song that
was played is already downloaded and a song being downloaded already plays.

Finished songs stay on disk (`CACHE_DIR`), trimmed to the most recent.
"""

import hashlib
import json
import os
import re
import shutil
import tempfile
import threading
import time
from collections import OrderedDict
from collections.abc import Callable
from dataclasses import dataclass
from pathlib import Path
from urllib.parse import urljoin

from . import net

CACHE_DIR = Path(
    os.getenv("UNSTREAM_STREAM_CACHE", Path(tempfile.gettempdir()) / "unstream-stream")
)
CACHE_BYTES = int(float(os.getenv("STREAM_CACHE_MB", "600")) * 1024**2)

_WORKERS = 8
_MEMORY_SONGS = 16


class MediaError(Exception):
    """The audio could not be fetched."""


@dataclass(frozen=True)
class Playlist:
    parts: tuple[str, ...]  # the init segment first, when there is one
    seconds: tuple[float, ...]  # one per part; the init segment counts zero
    ext: str  # "m4a" | "mp3" | ...
    # Optional HTTP Range headers (e.g. "bytes=0-1048575"), one per part, for
    # direct progressive files fetched in parallel chunks.
    ranges: tuple[str, ...] = ()

    @property
    def has_init(self) -> bool:
        return bool(self.seconds) and self.seconds[0] == 0


def parse_playlist(text: str, base: str, ext: str) -> Playlist:
    if not text.lstrip().startswith("#EXTM3U"):
        raise MediaError("Not an HLS playlist")
    key = re.search(r"#EXT-X-KEY:.*?METHOD=([A-Z0-9-]+)", text)
    if key and key.group(1) != "NONE":
        raise MediaError("This upload is DRM protected")
    parts: list[str] = []
    seconds: list[float] = []
    if init := re.search(r'#EXT-X-MAP:.*?URI="([^"]+)"', text):
        parts.append(urljoin(base, init.group(1)))
        seconds.append(0.0)
    length = 0.0
    for line in text.splitlines():
        line = line.strip()
        if line.startswith("#EXTINF:"):
            length = float(re.match(r"[\d.]+", line[8:]).group(0))
        elif line and not line.startswith("#"):
            parts.append(urljoin(base, line))
            seconds.append(length)
    if not any(seconds):
        raise MediaError("The playlist has no audio in it")
    return Playlist(tuple(parts), tuple(seconds), ext)


class Song:
    """The pieces of one song: on their way, in memory, or on disk."""

    def __init__(self, key: str, playlist: Playlist, *, start: bool = True):
        self.key = key
        self.playlist = playlist
        self._cond = threading.Condition()
        self._data: dict[int, bytes] = {}
        self._sizes: dict[int, int] = {}
        self._taken: set[int] = set()
        self._next = 0
        self._error: Exception | None = None
        self._file: Path | None = None  # set once everything is on disk
        if start:
            for n in range(min(_WORKERS, len(playlist.parts))):
                threading.Thread(target=self._work, name=f"song-{key[:6]}-{n}", daemon=True).start()

    @property
    def id(self) -> str:
        return song_id(self.key)

    @property
    def seconds(self) -> float:
        return sum(self.playlist.seconds)

    @property
    def failed(self) -> bool:
        return self._error is not None

    @property
    def done(self) -> bool:
        return len(self._sizes) == len(self.playlist.parts)

    def _claim(self) -> int | None:
        """The next piece to fetch: from wherever the listener is, onwards."""
        total = len(self.playlist.parts)
        with self._cond:
            if self._error:
                return None
            for step in range(total):
                i = (self._next + step) % total
                if i not in self._taken:
                    self._taken.add(i)
                    return i
        return None

    def _work(self) -> None:
        single = len(self.playlist.parts) == 1
        while (i := self._claim()) is not None:
            try:
                hdrs = {"Range": self.playlist.ranges[i]} if i < len(self.playlist.ranges) else None
                data = net.fetch_steady(
                    self.playlist.parts[i],
                    headers=hdrs,
                    timeout=45.0 if single else 12.0,
                    hedge_after=15.0 if single else 4.0,
                    attempts=3 if single else 5,
                )
            except Exception as exc:  # noqa: BLE001 — handed to whoever is waiting
                with self._cond:
                    self._error = exc
                    self._cond.notify_all()
                return
            with self._cond:
                self._data[i] = data
                self._sizes[i] = len(data)
                last = self.done
                self._cond.notify_all()
            if last:
                self._save()

    def part(self, i: int, timeout: float = 45.0) -> bytes:
        """Piece `i`, waiting for it if need be and moving it up the line."""
        if not 0 <= i < len(self.playlist.parts):
            raise IndexError(i)
        deadline = time.monotonic() + timeout
        with self._cond:
            self._next = i
            while i not in self._sizes:
                if self._error:
                    raise MediaError(f"Could not reach the audio host: {self._error}")
                left = deadline - time.monotonic()
                if left <= 0:
                    raise MediaError("Could not reach the audio host: timed out")
                self._cond.wait(left)
            if i in self._data:
                return self._data[i]
            path, start = self._file, sum(self._sizes[n] for n in range(i))
            size = self._sizes[i]
        with path.open("rb") as handle:
            handle.seek(start)
            return handle.read(size)

    def write_to(
        self,
        dest: Path,
        on_progress: Callable[[float], None] | None = None,
        check: Callable[[], None] | None = None,
    ) -> Path:
        """The whole song as one file at `dest`. `check` may raise to stop."""
        total = len(self.playlist.parts)
        seen = -1
        # Generous, and measured from the last piece that arrived: a slow line
        # is allowed to be slow, a dead one is not.
        idle_until = time.monotonic() + 60
        while True:
            if check:
                check()
            with self._cond:
                if not self.done and not self._error:
                    self._cond.wait(0.25)
                have, error = len(self._sizes), self._error
            if error:
                raise MediaError(f"Could not reach the audio host: {error}")
            if have != seen:
                seen, idle_until = have, time.monotonic() + 60
                if on_progress:
                    on_progress(have / total)
            if have == total:
                break
            if time.monotonic() > idle_until:
                raise MediaError("Could not reach the audio host: timed out")
        dest.parent.mkdir(parents=True, exist_ok=True)
        with dest.open("wb") as out:
            for i in range(total):
                out.write(self.part(i))
        return dest

    def _save(self) -> None:
        """Move the finished song out of memory. Failing to only costs memory."""
        folder = CACHE_DIR / self.id
        try:
            folder.mkdir(parents=True, exist_ok=True)
            temp = folder / f"audio.{threading.get_ident()}.tmp"
            with temp.open("wb") as out:
                for i in range(len(self.playlist.parts)):
                    out.write(self._data[i])
            final = folder / "audio.bin"
            os.replace(temp, final)
            (folder / "song.json").write_text(
                json.dumps(
                    {
                        "key": self.key,
                        "ext": self.playlist.ext,
                        "seconds": self.playlist.seconds,
                        "sizes": [self._sizes[i] for i in range(len(self.playlist.parts))],
                    }
                )
            )
        except OSError:
            return
        with self._cond:
            self._file = final
            self._data.clear()
        _trim()


def song_id(key: str) -> str:
    return hashlib.sha256(key.encode()).hexdigest()[:24]


def _load(key: str) -> Song | None:
    """A song fetched earlier, even before a restart."""
    folder = CACHE_DIR / song_id(key)
    try:
        meta = json.loads((folder / "song.json").read_text())
        audio = folder / "audio.bin"
        sizes = meta["sizes"]
        if audio.stat().st_size != sum(sizes) or meta["key"] != key:
            return None
        song = Song(
            key,
            Playlist(("",) * len(sizes), tuple(meta["seconds"]), meta["ext"]),
            start=False,
        )
        song._sizes = dict(enumerate(sizes))
        song._file = audio
        os.utime(folder)
        return song
    except (OSError, ValueError, KeyError, TypeError):
        return None


def _trim() -> None:
    """Hold the cache under its budget, oldest songs first."""
    try:
        folders = [p for p in CACHE_DIR.iterdir() if (p / "song.json").is_file()]
        sized = sorted(
            ((p.stat().st_mtime, sum(f.stat().st_size for f in p.iterdir()), p) for p in folders),
            reverse=True,
        )
    except OSError:
        return
    total = 0
    now = time.time()
    for modified, size, path in sized:
        total += size
        # A song touched in the last hour may still be playing.
        if total > CACHE_BYTES and now - modified > 3600:
            shutil.rmtree(path, ignore_errors=True)


_songs: OrderedDict[str, Song] = OrderedDict()
_songs_lock = threading.Lock()
_opening: dict[str, threading.Lock] = {}


def by_id(ident: str) -> Song | None:
    """A song somebody opened, by the id its pieces are served under."""
    with _songs_lock:
        song = _songs.get(ident)
        if song:
            _songs.move_to_end(ident)
            return song
    if not re.fullmatch(r"[0-9a-f]{24}", ident):
        return None
    try:
        key = json.loads((CACHE_DIR / ident / "song.json").read_text())["key"]
    except (OSError, ValueError, KeyError, TypeError):
        return None
    return cached(key)


def cached(key: str) -> Song | None:
    """The song if any of it is already here, without asking the network."""
    ident = song_id(key)
    with _songs_lock:
        song = _songs.get(ident)
    if song and not song.failed:
        return song
    song = _load(key)
    if song:
        with _songs_lock:
            _songs[ident] = song
    return song


def open_song(key: str, find_playlist: Callable[[], Playlist]) -> Song:
    """The song known as `key`, starting to fetch it if nobody has yet."""
    if song := cached(key):
        return song
    ident = song_id(key)
    with _songs_lock:
        lock = _opening.setdefault(ident, threading.Lock())
    with lock:
        if song := cached(key):
            return song
        song = Song(key, find_playlist())
        with _songs_lock:
            _songs[ident] = song
            _songs.move_to_end(ident)
            for old in list(_songs):
                if len(_songs) <= _MEMORY_SONGS:
                    break
                # Only songs already on disk: dropping one in flight would
                # leave its listener waiting on nothing.
                if _songs[old].done and old != ident:
                    del _songs[old]
                    _opening.pop(old, None)
        return song
