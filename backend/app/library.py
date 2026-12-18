"""The on-disk music library: scan the downloads folder into playable tracks.

Jobs live in memory and die on restart; the files on disk are the durable
artifact, so the player reads the folder, not the job table. Every scan
rebuilds a hash → absolute-path index, and the file endpoint re-scans once
on a miss — added or renamed files show up with no restart. Everything
served is jailed inside DOWNLOADS_DIR: ids are content-free hashes, never
paths, and a resolved path outside the root is refused outright.

Tag reads are the expensive part — mutagen opens each file twice — so they
are memoised on (path, mtime, size). A rescan of an unchanged library then
costs one stat() per file instead of two file opens, which is what lets the
library view refetch freely while a download is writing into the same folder.
"""

import collections
import hashlib
import os
import re
import sqlite3
import threading
from dataclasses import asdict, dataclass
from pathlib import Path

from . import jobs, lyrics

DB_PATH = Path(
    os.getenv("LIBRARY_DB_PATH", Path(__file__).resolve().parent.parent / "data" / "library.db")
)

_EXTS = {".mp3", ".m4a", ".opus", ".ogg", ".wav", ".flac", ".mp4"}

# Cap the walk: a library is thousands of files, not millions, and an
# unbounded rglob on a folder the user repointed at / would hang the request.
# Generous by default because this runs against somebody's own music folder;
# the cache below is what keeps a library this size cheap to re-list.
MAX_FILES = max(1, int(os.getenv("UNSTREAM_LIBRARY_MAX_FILES", "20000")))

# Cover art is served to an <img>, so the mime type has to be right or the
# browser refuses it. Sniffed from the bytes rather than trusted from the
# tag, which is routinely "image/jpeg" on a PNG.
_MAGIC = (
    (b"\xff\xd8\xff", "image/jpeg"),
    (b"\x89PNG\r\n\x1a\n", "image/png"),
    (b"GIF8", "image/gif"),
    (b"RIFF", "image/webp"),
)


@dataclass
class LibraryTrack:
    id: str
    title: str
    artist: str
    album: str
    duration_ms: int
    size: int
    mtime: float
    has_lyrics: bool
    has_cover: bool

    def as_dict(self) -> dict:
        return asdict(self)


# Hash → absolute path, swapped atomically on every scan so concurrent
# cover/stream requests never observe a cleared half-built index.
_index_lock = threading.Lock()
_index: dict[str, Path] = {}

# Absolute path → (mtime_ns, size, title, artist, album, duration_ms,
# has_lyrics, has_cover). Backed by SQLite so cold restarts don't re-open
# every file on disk.
_tag_lock = threading.Lock()
_tag_cache: dict[str, tuple] = {}
_db_conn: sqlite3.Connection | None = None
_db_loaded_roots: set[str] = set()

# Small in-memory cover LRU cache keyed by (path_str, mtime_ns, size) -> (bytes, mime).
_COVER_CACHE_MAX = 64
_cover_cache_lock = threading.Lock()
_cover_cache: collections.OrderedDict[tuple[str, int, int], tuple[bytes, str] | None] = (
    collections.OrderedDict()
)

_LIB_SCHEMA = """
CREATE TABLE IF NOT EXISTS tracks_meta (
    path        TEXT PRIMARY KEY,
    root        TEXT NOT NULL,
    mtime_ns    INTEGER NOT NULL,
    size        INTEGER NOT NULL,
    title       TEXT NOT NULL,
    artist      TEXT NOT NULL,
    album       TEXT NOT NULL,
    duration_ms INTEGER NOT NULL,
    has_lyrics  INTEGER NOT NULL,
    has_cover   INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_tracks_meta_root ON tracks_meta(root);
"""


def _get_db() -> sqlite3.Connection | None:
    global _db_conn
    if _db_conn is not None:
        return _db_conn
    try:
        DB_PATH.parent.mkdir(parents=True, exist_ok=True)
        conn = sqlite3.connect(DB_PATH, timeout=5, check_same_thread=False)
        conn.execute("PRAGMA journal_mode=WAL")
        conn.execute("PRAGMA synchronous=NORMAL")
        conn.executescript(_LIB_SCHEMA)
        conn.commit()
        _db_conn = conn
        return conn
    except sqlite3.Error:
        return None


def _hydrate_root_cache(root_key: str) -> None:
    if root_key in _db_loaded_roots:
        return
    with _tag_lock:
        if root_key in _db_loaded_roots:
            return
        _db_loaded_roots.add(root_key)
        conn = _get_db()
        if conn is None:
            return
        try:
            rows = conn.execute(
                "SELECT path, mtime_ns, size, title, artist, album, duration_ms, has_lyrics, has_cover "
                "FROM tracks_meta WHERE root = ?",
                (root_key,),
            ).fetchall()
            for row in rows:
                path_str, mtime_ns, size, title, artist, album, dur, hl, hc = row
                _tag_cache[path_str] = (mtime_ns, size, title, artist, album, dur, bool(hl), bool(hc))
        except sqlite3.Error:
            pass


def _persist_tags(root_key: str, upserts: list[tuple], removed: list[str]) -> None:
    if not upserts and not removed:
        return
    with _tag_lock:
        conn = _get_db()
        if conn is None:
            return
        try:
            if upserts:
                conn.executemany(
                    """INSERT INTO tracks_meta
                       (path, root, mtime_ns, size, title, artist, album, duration_ms, has_lyrics, has_cover)
                       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
                       ON CONFLICT(path) DO UPDATE SET
                         root = excluded.root,
                         mtime_ns = excluded.mtime_ns,
                         size = excluded.size,
                         title = excluded.title,
                         artist = excluded.artist,
                         album = excluded.album,
                         duration_ms = excluded.duration_ms,
                         has_lyrics = excluded.has_lyrics,
                         has_cover = excluded.has_cover""",
                    upserts,
                )
            if removed:
                conn.executemany("DELETE FROM tracks_meta WHERE path = ?", [(p,) for p in removed])
            conn.commit()
        except sqlite3.Error:
            pass


def _file_id_resolved(resolved_root: Path, resolved_path: Path) -> str:
    rel = resolved_path.relative_to(resolved_root).as_posix()
    return hashlib.sha1(rel.encode("utf-8")).hexdigest()


def _file_id(root: Path, path: Path) -> str:
    return _file_id_resolved(root.resolve(), path.resolve())


def _raw_text(tags, *keys: str) -> str:
    """First non-empty text for any of `keys` across ID3 frames, MP4 atoms
    and Vorbis comments — three shapes of "a list of strings". Anything odd
    returns "" rather than raising; this runs on user files."""
    for key in keys:
        try:
            vals = tags.get(key)
        except Exception:
            continue
        if not vals:
            continue
        first = vals[0] if isinstance(vals, list) else vals
        text = getattr(first, "text", first)
        if isinstance(text, list):
            text = text[0] if text else ""
        if text:
            return str(text)
    return ""


def _lyric_frames(tags) -> list[str]:
    """Every embedded lyric string, whatever the container calls it.

    ID3 keys a USLT frame by language and descriptor (`USLT::eng`), so the
    prefix match is the only way to find it without guessing the suffix.
    """
    out: list[str] = []
    try:
        keys = list(tags.keys())
    except Exception:
        return out
    for key in keys:
        name = str(key)
        if not (
            name.startswith("USLT")
            or name in ("\xa9lyr", "LYRICS", "lyrics", "UNSYNCEDLYRICS", "unsyncedlyrics")
        ):
            continue
        text = _raw_text(tags, key)
        if text:
            out.append(text)
    return out


def _has_cover(raw) -> bool:
    """Whether the file carries embedded art, without decoding it."""
    try:
        if getattr(raw, "pictures", None):
            return True
        tags = getattr(raw, "tags", None)
        if tags is None:
            return False
        keys = set(str(k) for k in tags.keys())
        if any(k.startswith("APIC") for k in keys):
            return True
        if "covr" in keys:
            return bool(tags.get("covr"))
        return "metadata_block_picture" in keys
    except Exception:
        return False


def _read_tags(path: Path) -> tuple[str, str, str, int, bool, bool]:
    """Best-effort (title, artist, album, duration_ms, has_lyrics, has_cover)
    in a single MutagenFile open.

    Anything unreadable falls back to the filename — "Artist - Title" splits,
    anything else is a title with no artist — because a library that hides
    files it can't parse is worse than one that shows them plainly.
    """
    title = artist = album = ""
    duration_ms = 0
    has_lyrics = has_cover = False
    try:
        from mutagen import File as MutagenFile

        raw = MutagenFile(path)
        if raw is not None:
            info = getattr(raw, "info", None)
            if info is not None:
                try:
                    duration_ms = int((getattr(info, "length", 0) or 0) * 1000)
                except Exception:
                    pass
            has_cover = _has_cover(raw)
            tags = getattr(raw, "tags", None)
            if tags is not None:
                # Covers ID3 (mp3/wav), MP4/M4A atoms, and Vorbis/FLAC/Opus comments
                # in one pass without opening the file a second time with easy=True.
                title = _raw_text(tags, "TIT2", "\xa9nam", "title", "TITLE")
                artist = _raw_text(tags, "TPE1", "\xa9ART", "artist", "ARTIST")
                album = _raw_text(tags, "TALB", "\xa9alb", "album", "ALBUM")
                has_lyrics = bool(_lyric_frames(tags))
    except Exception:
        pass
    # A sidecar .lrc counts as lyrics even when the container carries none —
    # it is what the karaoke view actually wants, and wav/aac can't hold a
    # USLT frame at all.
    if not has_lyrics and _sidecar(path) is not None:
        has_lyrics = True
    if not title:
        stem = path.stem
        if " - " in stem:
            left, right = stem.split(" - ", 1)
            artist, title = left.strip(), right.strip()
        else:
            title = stem
    return title or "Unknown", artist, album, duration_ms, has_lyrics, has_cover


def _cached_tags(
    path: Path, mtime_ns: int, size: int
) -> tuple[tuple[str, str, str, int, bool, bool], bool]:
    """`_read_tags`, skipped when the file has not changed since last scan.
    Returns (tags_tuple, was_dirty)."""
    key = str(path)
    hit = _tag_cache.get(key)
    if hit is not None and hit[0] == mtime_ns and hit[1] == size:
        return hit[2:], False
    fresh = _read_tags(path)
    _tag_cache[key] = (mtime_ns, size, *fresh)
    return fresh, True


def scan(root: Path | None = None) -> list[LibraryTrack]:
    """Walk the downloads folder; newest files first, like a shelf of arrivals."""
    base = root or jobs.DOWNLOADS_DIR
    tracks: list[LibraryTrack] = []
    if not base.exists():
        with _index_lock:
            _index.clear()
        _tag_cache.clear()
        return tracks
    resolved_base = base.resolve()
    root_key = str(resolved_base)
    _hydrate_root_cache(root_key)
    try:
        # One stat() per file, kept — sorting by mtime needs it and so does
        # the cache check, and os.scandir hands it over without a second
        # syscall on every platform that matters.
        found: list[tuple[Path, os.stat_result]] = []
        for entry in _walk(base):
            try:
                found.append((Path(entry.path), entry.stat()))
            except OSError:
                continue
        found.sort(key=lambda pair: pair[1].st_mtime, reverse=True)
        files = found[:MAX_FILES]
    except OSError:
        return tracks
    seen: set[str] = set()
    new_index: dict[str, Path] = {}
    upserts: list[tuple] = []
    for path, stat in files:
        try:
            resolved_path = path.resolve()
            # A symlink pointing outside the root raises here — skipped, not
            # served, which is exactly what the jail is for.
            file_id = _file_id_resolved(resolved_base, resolved_path)
            (title, artist, album, duration_ms, has_lyrics, has_cover), dirty = _cached_tags(
                path, stat.st_mtime_ns, stat.st_size
            )
        except (OSError, ValueError):
            continue
        key = str(path)
        seen.add(key)
        if dirty:
            upserts.append(
                (
                    key,
                    root_key,
                    stat.st_mtime_ns,
                    stat.st_size,
                    title,
                    artist,
                    album,
                    duration_ms,
                    int(has_lyrics),
                    int(has_cover),
                )
            )
        new_index[file_id] = resolved_path
        tracks.append(
            LibraryTrack(
                id=file_id,
                title=title,
                artist=artist,
                album=album,
                duration_ms=duration_ms,
                size=stat.st_size,
                mtime=stat.st_mtime,
                has_lyrics=has_lyrics,
                has_cover=has_cover,
            )
        )
    # Swap the index atomically so concurrent cover/stream requests never see
    # an empty map during a rescan.
    with _index_lock:
        _index.clear()
        _index.update(new_index)
    # Drop cache entries for files that are gone, so a long-running app that
    # downloads and deletes for weeks doesn't grow a dictionary forever.
    removed: list[str] = []
    if len(_tag_cache) > len(seen):
        prefix = str(base)
        for key in [k for k in _tag_cache if k not in seen and (k.startswith(prefix) or k.startswith(root_key))]:
            _tag_cache.pop(key, None)
            removed.append(key)
    _persist_tags(root_key, upserts, removed)
    return tracks


def _walk(base: Path):
    """Audio files under `base`, depth-first, skipping what we can't read."""
    stack = [base]
    while stack:
        current = stack.pop()
        try:
            with os.scandir(current) as it:
                for entry in it:
                    try:
                        if entry.is_dir(follow_symlinks=False):
                            stack.append(Path(entry.path))
                        elif entry.is_file() and Path(entry.name).suffix.lower() in _EXTS:
                            yield entry
                    except OSError:
                        continue
        except OSError:
            continue


def resolve(file_id: str, root: Path | None = None) -> Path | None:
    """Absolute path for an id, or None. Re-scans once so a file added since
    the last listing still plays; refuses anything outside the root."""
    base = (root or jobs.DOWNLOADS_DIR).resolve()
    with _index_lock:
        path = _index.get(file_id)
    if path is None:
        scan(root)
        with _index_lock:
            path = _index.get(file_id)
    if path is None or not path.is_file():
        return None
    try:
        path.relative_to(base)
    except ValueError:
        return None
    return path


def relative(file_id: str, root: Path | None = None) -> str | None:
    """The id's path relative to the downloads folder, as posix text.

    What a playlist stores instead of the id: the id is a hash of exactly
    this string, so the two say the same thing, but only the path still
    means something once it has been exported to another machine.
    """
    path = _index.get(file_id)
    if path is None:
        path = resolve(file_id, root)
    if path is None:
        return None
    try:
        return path.relative_to((root or jobs.DOWNLOADS_DIR).resolve()).as_posix()
    except ValueError:
        return None


def _sniff(data: bytes) -> str:
    for magic, mime in _MAGIC:
        if data.startswith(magic):
            return mime
    return "application/octet-stream"


def cover(file_id: str, root: Path | None = None) -> tuple[bytes, str] | None:
    """Embedded art for one track as (bytes, mime), or None.

    Cached in a small bounded LRU keyed on (path, mtime_ns, size) so scrolling
    a library or switching tabs doesn't re-parse mutagen tags repeatedly.
    """
    path = resolve(file_id, root)
    if path is None:
        return None
    cache_key: tuple[str, int, int] | None = None
    try:
        st = path.stat()
        cache_key = (str(path), st.st_mtime_ns, st.st_size)
        with _cover_cache_lock:
            if cache_key in _cover_cache:
                _cover_cache.move_to_end(cache_key)
                return _cover_cache[cache_key]
    except OSError:
        pass

    result: tuple[bytes, str] | None = None
    try:
        from mutagen import File as MutagenFile

        raw = MutagenFile(path)
        if raw is not None:
            pictures = getattr(raw, "pictures", None)
            if pictures:
                data = bytes(pictures[0].data)
                if data:
                    result = (data, _sniff(data))
            if result is None:
                tags = getattr(raw, "tags", None)
                if tags is not None:
                    for key in list(tags.keys()):
                        if str(key).startswith("APIC"):
                            frame = tags.get(key)
                            frame = frame[0] if isinstance(frame, list) else frame
                            data = bytes(getattr(frame, "data", b"") or b"")
                            if data:
                                result = (data, _sniff(data))
                                break
                    if result is None:
                        covr = tags.get("covr") if "covr" in tags else None
                        if covr:
                            data = bytes(covr[0])
                            if data:
                                result = (data, _sniff(data))
                    if result is None:
                        block = (
                            tags.get("metadata_block_picture")
                            if "metadata_block_picture" in tags
                            else None
                        )
                        if block:
                            import base64

                            from mutagen.flac import Picture

                            data = bytes(Picture(base64.b64decode(block[0])).data)
                            if data:
                                result = (data, _sniff(data))
    except Exception:
        result = None

    if cache_key is not None:
        with _cover_cache_lock:
            _cover_cache[cache_key] = result
            _cover_cache.move_to_end(cache_key)
            while len(_cover_cache) > _COVER_CACHE_MAX:
                _cover_cache.popitem(last=False)
    return result


# A line that opens with [mm:ss] — the difference between a karaoke roll and
# a wall of text.
_LRC_RE = re.compile(r"^\s*\[\d+:\d+(?:[.:]\d+)?\]")


def _sidecar(path: Path) -> Path | None:
    """The `.lrc` next to a track, if one is there.

    Sidecars are how every desktop player stores synced lyrics, and they are
    the only option for containers with no lyric frame at all.
    """
    lrc = path.with_suffix(".lrc")
    try:
        return lrc if lrc.is_file() else None
    except OSError:
        return None


def lyrics_for(file_id: str, root: Path | None = None) -> dict | None:
    """Offline lyrics for one library track: `{plain, synced, source}`.

    Reads what is already on the machine — the sidecar `.lrc` first, since
    only that carries timings, then the embedded frame. Returns None when
    the track has neither, which is the caller's cue to go to the network.
    """
    path = resolve(file_id, root)
    if path is None:
        return None
    synced = plain = ""
    lrc = _sidecar(path)
    if lrc is not None:
        try:
            text = lrc.read_text(encoding="utf-8", errors="replace").strip()
        except OSError:
            text = ""
        if text:
            if any(_LRC_RE.match(line) for line in text.splitlines()):
                synced = text
            else:
                plain = text
    if not plain:
        try:
            from mutagen import File as MutagenFile

            raw = MutagenFile(path)
            tags = getattr(raw, "tags", None) if raw is not None else None
            frames = _lyric_frames(tags) if tags is not None else []
        except Exception:
            frames = []
        for text in frames:
            text = text.strip()
            if not text:
                continue
            # An embedded frame is usually plain, but a player that wrote LRC
            # into it is common enough to be worth checking.
            if not synced and any(_LRC_RE.match(line) for line in text.splitlines()):
                synced = text
            elif not plain:
                plain = text
    if not synced and not plain:
        return None
    if synced and not plain:
        # A synced-only sidecar is the common case — LRCLIB hands back LRC and
        # `_write_lrc` stores it verbatim. Answering with an empty `plain`
        # would make this endpoint's own contract read as "timings but no
        # words" to any caller that only knows how to render the plain text.
        plain = lyrics.strip_lrc(synced)
    return {"plain": plain, "synced": synced, "source": "file"}
