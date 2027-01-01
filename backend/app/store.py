"""A small key-value cache on disk, for answers worth keeping past a restart.

Search pages, resolved links, the SoundCloud client id and the page each song
was found on all cost a network round trip (or several) to learn and stay true
for hours or weeks. Everything here can be deleted at any time: a miss is
always answered by asking again.
"""

import collections
import json
import os
import sqlite3
import threading
import time
from pathlib import Path


def _default_path() -> Path:
    if explicit := os.getenv("CACHE_DB_PATH"):
        return Path(explicit)
    # Beside the other databases, wherever the deployment put those.
    if lyrics := os.getenv("LYRICS_DB_PATH"):
        return Path(lyrics).with_name("cache.db")
    return Path(__file__).resolve().parent.parent / "data" / "cache.db"


PATH = _default_path()
_MAX_ROWS = 20_000
_MEM_MAX = 512

_lock = threading.Lock()
_db: sqlite3.Connection | None = None
_failed = False
_writes = 0
_mem_path: Path | None = None
_mem: collections.OrderedDict[tuple[str, str], tuple[float, object]] = collections.OrderedDict()


def _sync_mem_locked() -> None:
    global _mem_path
    if _mem_path != PATH:
        _mem.clear()
        _mem_path = PATH


def _mem_put_locked(space: str, key: str, at: float, value) -> None:
    k = (space, key)
    _mem[k] = (at, value)
    _mem.move_to_end(k)
    while len(_mem) > _MEM_MAX:
        _mem.popitem(last=False)


def _open() -> sqlite3.Connection | None:
    """The connection, or None when the disk won't have us. Caller holds the lock."""
    global _db, _failed
    if _db is not None or _failed:
        return _db
    try:
        PATH.parent.mkdir(parents=True, exist_ok=True)
        db = sqlite3.connect(PATH, check_same_thread=False, timeout=3)
        db.execute("PRAGMA journal_mode=WAL")
        db.execute("PRAGMA synchronous=OFF")
        db.execute(
            "CREATE TABLE IF NOT EXISTS kv ("
            " space TEXT NOT NULL, key TEXT NOT NULL, at REAL NOT NULL, value TEXT NOT NULL,"
            " PRIMARY KEY (space, key)) WITHOUT ROWID"
        )
        _db = db
    except (sqlite3.Error, OSError):
        _failed = True  # a read-only disk: run without a cache rather than retry per call
    return _db


def get(space: str, key: str, max_age: float):
    """The stored value, or None if it is missing or older than `max_age` seconds."""
    now = time.time()
    with _lock:
        _sync_mem_locked()
        hit = _mem.get((space, key))
        if hit is not None:
            if now - hit[0] <= max_age:
                _mem.move_to_end((space, key))
                return hit[1]
            return None
        db = _open()
        if db is None:
            return None
        try:
            row = db.execute(
                "SELECT at, value FROM kv WHERE space = ? AND key = ?", (space, key)
            ).fetchone()
        except sqlite3.Error:
            return None
    if row is None:
        return None
    try:
        parsed = json.loads(row[1])
    except ValueError:
        return None
    with _lock:
        _sync_mem_locked()
        _mem_put_locked(space, key, row[0], parsed)
    if now - row[0] > max_age:
        return None
    return parsed


def put(space: str, key: str, value) -> None:
    global _writes
    now = time.time()
    with _lock:
        _sync_mem_locked()
        _mem_put_locked(space, key, now, value)
        db = _open()
        if db is None:
            return
        try:
            with db:
                db.execute(
                    "INSERT OR REPLACE INTO kv VALUES (?, ?, ?, ?)",
                    (space, key, now, json.dumps(value, ensure_ascii=False)),
                )
                _writes += 1
                if _writes % 500 == 0:
                    db.execute(
                        "DELETE FROM kv WHERE (space, key) IN (SELECT space, key FROM kv"
                        " ORDER BY at DESC LIMIT -1 OFFSET ?)",
                        (_MAX_ROWS,),
                    )
        except (sqlite3.Error, TypeError):
            pass


def drop(space: str, key: str | None = None) -> None:
    with _lock:
        _sync_mem_locked()
        if key is None:
            for k in [k for k in _mem if k[0] == space]:
                _mem.pop(k, None)
        else:
            _mem.pop((space, key), None)
        db = _open()
        if db is None:
            return
        try:
            with db:
                if key is None:
                    db.execute("DELETE FROM kv WHERE space = ?", (space,))
                else:
                    db.execute("DELETE FROM kv WHERE space = ? AND key = ?", (space, key))
        except sqlite3.Error:
            pass
