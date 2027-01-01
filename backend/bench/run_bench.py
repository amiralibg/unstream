#!/usr/bin/env python3
"""Repeatable performance and reliability benchmark for Unstream.

Runs every measurement in an isolated subprocess with temporary data/cache
directories so the user's installed app and data are never touched, and so
two versions of the backend (baseline vs candidate) can be alternated cleanly
in the same session.

Examples:
    # Run individual suites against the current backend:
    uv run python bench/run_bench.py --suite local
    uv run python bench/run_bench.py --suite network --out /tmp/unstream-bench/out.json

    # Compare baseline commit vs current working tree (alternating runs):
    uv run python bench/run_bench.py compare --baseline-ref ea79f02 --rounds 3
"""

from __future__ import annotations

import argparse
import json
import os
import shutil
import socket
import statistics
import subprocess
import sys
import tempfile
import time
from collections import Counter
from pathlib import Path
from typing import Any

BENCH_DIR = Path(__file__).resolve().parent
BACKEND_DIR = BENCH_DIR.parent
SONGS_FILE = BENCH_DIR / "songs.json"


def _stats(values: list[float]) -> dict[str, Any]:
    if not values:
        return {"n": 0, "median": None, "min": None, "max": None, "iqr": None, "values": []}
    s = sorted(values)
    n = len(s)
    med = statistics.median(s)
    q1 = statistics.median(s[: n // 2]) if n >= 2 else s[0]
    q3 = statistics.median(s[(n + 1) // 2 :]) if n >= 2 else s[-1]
    return {
        "n": n,
        "median": round(med, 4),
        "min": round(s[0], 4),
        "max": round(s[-1], 4),
        "iqr": round(q3 - q1, 4),
        "values": [round(v, 4) for v in values],
    }


def _isolated_env(app_dir: Path, tmp_root: Path, extra: dict[str, str] | None = None) -> dict[str, str]:
    env = os.environ.copy()
    env["PYTHONPATH"] = str(app_dir)
    env["UNSTREAM_DESKTOP"] = "1"
    env["UNSTREAM_DOWNLOADS_DIR"] = str(tmp_root / "downloads")
    env["CACHE_DB_PATH"] = str(tmp_root / "data" / "cache.db")
    env["LYRICS_DB_PATH"] = str(tmp_root / "data" / "lyrics.db")
    env["LIBRARY_DB_PATH"] = str(tmp_root / "data" / "library.db")
    env["ANALYTICS_DB_PATH"] = str(tmp_root / "data" / "analytics.db")
    env["PLAYLISTS_PATH"] = str(tmp_root / "data" / "playlists.json")
    env["UNSTREAM_STREAM_CACHE"] = str(tmp_root / "stream-cache")
    env["YTDLP_CACHE_DIR"] = str(tmp_root / "ytdlp-cache")
    env.pop("UNSTREAM_ENGINE_DIR", None)
    if extra:
        env.update(extra)
    return env


def _run_worker(app_dir: Path, tmp_root: Path, code: str, *, timeout: int = 600, extra_env: dict[str, str] | None = None) -> dict[str, Any]:
    env = _isolated_env(app_dir, tmp_root, extra_env)
    proc = subprocess.run(
        [sys.executable, "-c", code],
        cwd=str(app_dir),
        env=env,
        capture_output=True,
        text=True,
        timeout=timeout,
    )
    if proc.returncode != 0:
        raise RuntimeError(
            f"Worker failed (rc={proc.returncode}):\nSTDOUT:\n{proc.stdout[-2000:]}\nSTDERR:\n{proc.stderr[-2000:]}"
        )
    # Find last JSON line prefixed with __RESULT__
    for line in reversed(proc.stdout.splitlines()):
        if line.startswith("__RESULT__"):
            return json.loads(line[len("__RESULT__") :])
    raise RuntimeError(f"Worker produced no __RESULT__ line:\n{proc.stdout[-2000:]}\n{proc.stderr[-2000:]}")


def _free_port() -> int:
    with socket.socket(socket.AF_INET, socket.SOCK_STREAM) as s:
        s.bind(("127.0.0.1", 0))
        return s.getsockname()[1]


# ---------------------------------------------------------------------------
# Individual benchmark runners


def bench_diag(app_dir: Path, tmp_root: Path) -> dict[str, Any]:
    code = r"""
import json, time
from app import net, soundcloud

t0 = time.monotonic()
services = net.check_services()
diag_s = time.monotonic() - t0

# Raw throughput check: measure a small real audio segment from SoundCloud CDN if reachable
throughput_kbps = None
throughput_bytes = 0
throughput_s = None
sc_ok = any(s["id"] == "soundcloud" and s["ok"] for s in services)
if sc_ok:
    try:
        ups = soundcloud.uploads("Queen Bohemian Rhapsody", limit=5)
        if ups:
            song = soundcloud.open_song(ups[0])
            # Fetch first 3 media segments sequentially with fresh fetch_bytes to measure line speed
            parts = song.playlist.parts[:4]
            t1 = time.monotonic()
            total = 0
            for u in parts:
                data = net.fetch_bytes(u, timeout=15)
                total += len(data)
            dt = time.monotonic() - t1
            throughput_bytes = total
            throughput_s = round(dt, 3)
            throughput_kbps = round((total * 8 / 1000) / dt, 1) if dt > 0 else None
    except Exception as exc:
        throughput_kbps = f"err: {exc}"

print("__RESULT__" + json.dumps({
    "proxy": net.setting(),
    "system_proxy": net.detect_system(),
    "services": services,
    "tools": net.tools(),
    "diag_s": round(diag_s, 3),
    "throughput_bytes": throughput_bytes,
    "throughput_s": throughput_s,
    "throughput_kbps": throughput_kbps,
}))
"""
    return _run_worker(app_dir, tmp_root / "diag", code, timeout=120)


def bench_cold_start(app_dir: Path, tmp_root: Path, runs: int = 5) -> dict[str, Any]:
    """Measure backend cold start: process launch until GET /health returns 200, plus import time."""
    import_times: list[float] = []
    ready_times: list[float] = []
    for i in range(runs):
        run_dir = tmp_root / f"cold-{i}"
        run_dir.mkdir(parents=True, exist_ok=True)
        # 1) Measure import time
        res = _run_worker(
            app_dir,
            run_dir,
            "import json, time; t0=time.perf_counter(); import app.main; print('__RESULT__'+json.dumps({'ms': (time.perf_counter()-t0)*1000}))",
            timeout=60,
        )
        import_times.append(res["ms"] / 1000.0)

        # 2) Measure full server cold start via launcher.py -> /health 200
        port = _free_port()
        env = _isolated_env(app_dir, run_dir)
        t0 = time.perf_counter()
        proc = subprocess.Popen(
            [sys.executable, str(app_dir / "launcher.py"), "--host", "127.0.0.1", "--port", str(port)],
            cwd=str(app_dir),
            env=env,
            stdout=subprocess.DEVNULL,
            stderr=subprocess.PIPE,
        )
        try:
            deadline = t0 + 30.0
            up_s = None
            while time.perf_counter() < deadline:
                if proc.poll() is not None:
                    err = proc.stderr.read().decode(errors="replace") if proc.stderr else ""
                    raise RuntimeError(f"Server exited early ({proc.returncode}): {err[-1000:]}")
                try:
                    with socket.create_connection(("127.0.0.1", port), timeout=0.2) as sock:
                        sock.sendall(b"GET /health HTTP/1.1\r\nHost: 127.0.0.1\r\nConnection: close\r\n\r\n")
                        resp = sock.recv(256)
                        if b"200 OK" in resp:
                            up_s = time.perf_counter() - t0
                            break
                except OSError:
                    time.sleep(0.01)
            if up_s is None:
                raise RuntimeError("Server did not become healthy within 30s")
            ready_times.append(up_s)
        finally:
            proc.terminate()
            try:
                proc.wait(timeout=5)
            except subprocess.TimeoutExpired:
                proc.kill()
                proc.wait(timeout=5)
    return {
        "import_s": _stats(import_times),
        "ready_s": _stats(ready_times),
    }


def _create_synthetic_library(lib_dir: Path, count: int = 2000) -> list[dict[str, Any]]:
    """Create `count` minimal valid MP3 files with real ID3 tags (TIT2, TPE1, TALB, APIC) across album dirs."""
    from mutagen.id3 import APIC, ID3, TALB, TIT2, TPE1

    lib_dir.mkdir(parents=True, exist_ok=True)
    # Minimal valid MPEG1 Layer 3 128kbps 44.1kHz frame (417 bytes, ~26ms) repeated 4x
    mp3_frame = b"\xff\xfb\x90\x00" + b"\x00" * 413
    mp3_payload = mp3_frame * 4
    fake_jpeg = b"\xff\xd8\xff\xe0" + b"\x00" * 64 + b"\xff\xd9"

    # Build a template MP3 once, then write ID3 tags fast in-memory
    created: list[dict[str, Any]] = []
    for i in range(count):
        album_idx = i // 15
        folder = lib_dir / f"Artist_{album_idx % 80:03d} - Album_{album_idx:03d}"
        folder.mkdir(exist_ok=True)
        artist = f"Artist {album_idx % 80}"
        album = f"Album {album_idx}"
        title = f"Track {i:04d}"
        path = folder / f"{artist} - {title}.mp3"
        if not path.exists():
            path.write_bytes(mp3_payload)
            tags = ID3()
            tags.add(TIT2(encoding=3, text=title))
            tags.add(TPE1(encoding=3, text=artist))
            tags.add(TALB(encoding=3, text=album))
            if i % 4 == 0:
                tags.add(APIC(encoding=3, mime="image/jpeg", type=3, desc="Cover", data=fake_jpeg))
            tags.save(path)
        created.append({
            "title": title,
            "artists": [artist],
            "album": album,
            "duration_ms": 200000,
            "rel": path.relative_to(lib_dir).as_posix(),
        })
    return created


def bench_library_and_playlist(app_dir: Path, tmp_root: Path, lib_dir: Path, lib_meta: list[dict[str, Any]], runs: int = 3) -> dict[str, Any]:
    """Benchmark scanning a large library (cold, restart-warm, hot) and opening a 1,000-track playlist."""
    cold_scans: list[float] = []
    restart_scans: list[float] = []
    hot_scans: list[float] = []
    playlist_get_s: list[float] = []
    playlist_list_s: list[float] = []

    # Prepare a fixed playlists.json with 1 long playlist (1,000 tracks) + 9 medium playlists (100 each)
    pl_file = tmp_root / "playlists.json"
    pl_tracks_long = []
    for idx in range(1000):
        if idx < 500:
            # Match by relative file path
            m = lib_meta[idx]
            pl_tracks_long.append({
                "uid": f"u{idx:04d}",
                "title": m["title"],
                "artists": m["artists"],
                "album": m["album"],
                "duration_ms": m["duration_ms"],
                "cover_url": None,
                "source_url": None,
                "file": m["rel"],
                "added_at": 1700000000.0,
            })
        elif idx < 750:
            # Match by title + lead artist (no saved file path)
            m = lib_meta[idx]
            pl_tracks_long.append({
                "uid": f"u{idx:04d}",
                "title": f"{m['title']} (2020 Remaster)",
                "artists": m["artists"],
                "album": m["album"],
                "duration_ms": m["duration_ms"],
                "cover_url": None,
                "source_url": None,
                "file": "",
                "added_at": 1700000000.0,
            })
        else:
            # Missing from library
            pl_tracks_long.append({
                "uid": f"u{idx:04d}",
                "title": f"Remote Song {idx}",
                "artists": [f"Remote Artist {idx % 50}"],
                "album": "Remote Album",
                "duration_ms": 210000,
                "cover_url": None,
                "source_url": None,
                "file": "",
                "added_at": 1700000000.0,
            })

    playlists_payload = {
        "version": 1,
        "playlists": [
            {
                "id": "long1000",
                "name": "Long 1000-track Playlist",
                "created_at": 1700000000.0,
                "updated_at": 1700000010.0,
                "tracks": pl_tracks_long,
            },
            *[
                {
                    "id": f"med{p}",
                    "name": f"Medium Playlist {p}",
                    "created_at": 1700000000.0,
                    "updated_at": 1700000000.0 + p,
                    "tracks": pl_tracks_long[p * 100 : (p + 1) * 100],
                }
                for p in range(9)
            ],
        ],
    }

    for r in range(runs):
        run_dir = tmp_root / f"lib-run-{r}"
        run_dir.mkdir(parents=True, exist_ok=True)
        run_pl = run_dir / "data" / "playlists.json"
        run_pl.parent.mkdir(parents=True, exist_ok=True)
        run_pl.write_text(json.dumps(playlists_payload), encoding="utf-8")

        extra = {
            "UNSTREAM_DOWNLOADS_DIR": str(lib_dir),
            "PLAYLISTS_PATH": str(run_pl),
        }

        # 1) Cold scan (empty library.db) + hot rescan in same process
        res1 = _run_worker(
            app_dir,
            run_dir,
            r"""
import json, time
from app import library
t0 = time.perf_counter()
tracks = library.scan()
cold = time.perf_counter() - t0
t1 = time.perf_counter()
tracks2 = library.scan()
hot = time.perf_counter() - t1
print("__RESULT__" + json.dumps({"count": len(tracks), "cold_s": cold, "hot_s": hot}))
""",
            extra_env=extra,
        )
        cold_scans.append(res1["cold_s"])
        hot_scans.append(res1["hot_s"])

        # 2) Restart-warm scan (fresh process with populated library.db) + playlist get + list_all
        res2 = _run_worker(
            app_dir,
            run_dir,
            r"""
import json, time
from app import library, playlists
t0 = time.perf_counter()
tracks = library.scan()
restart_s = time.perf_counter() - t0

# Warm playlist get (measure steady-state opening of 1000-track playlist)
# First call may persist matched rel paths; measure both first and subsequent opens
t1 = time.perf_counter()
pl = playlists.get("long1000")
pl_first_s = time.perf_counter() - t1

t2 = time.perf_counter()
pl2 = playlists.get("long1000")
pl_steady_s = time.perf_counter() - t2

t3 = time.perf_counter()
all_pl = playlists.list_all()
list_s = time.perf_counter() - t3

print("__RESULT__" + json.dumps({
    "count": len(tracks),
    "restart_s": restart_s,
    "pl_tracks": len(pl2["tracks"]),
    "pl_on_disk": sum(1 for t in pl2["tracks"] if t["file_id"]),
    "pl_first_s": pl_first_s,
    "pl_steady_s": pl_steady_s,
    "list_s": list_s,
    "list_count": len(all_pl),
}))
""",
            extra_env=extra,
        )
        restart_scans.append(res2["restart_s"])
        playlist_get_s.append(res2["pl_steady_s"])
        playlist_list_s.append(res2["list_s"])

    return {
        "library_count": len(lib_meta),
        "library_cold_scan_s": _stats(cold_scans),
        "library_restart_scan_s": _stats(restart_scans),
        "library_hot_scan_s": _stats(hot_scans),
        "playlist_1000_open_s": _stats(playlist_get_s),
        "playlist_list_all_s": _stats(playlist_list_s),
    }


def bench_search(app_dir: Path, tmp_root: Path, queries: list[str]) -> dict[str, Any]:
    """Measure fresh search (first streaming result & final done) and repeated cached search."""
    code = f"""
import json, time
from app import search

queries = {json.dumps(queries)}
fresh_first = []
fresh_done = []
fresh_counts = []
cached_first = []
cached_done = []

for q in queries:
    t0 = time.perf_counter()
    first_t = None
    last_count = 0
    for page in search.stream(q, 0):
        if first_t is None and page.results:
            first_t = time.perf_counter() - t0
        last_count = len(page.results)
    done_t = time.perf_counter() - t0
    fresh_first.append(first_t if first_t is not None else done_t)
    fresh_done.append(done_t)
    fresh_counts.append(last_count)

# Repeated (cached) searches on the exact same queries
for q in queries:
    t0 = time.perf_counter()
    first_t = None
    for page in search.stream(q, 0):
        if first_t is None and page.results:
            first_t = time.perf_counter() - t0
    done_t = time.perf_counter() - t0
    cached_first.append(first_t if first_t is not None else done_t)
    cached_done.append(done_t)

print("__RESULT__" + json.dumps({{
    "queries": queries,
    "fresh_first": fresh_first,
    "fresh_done": fresh_done,
    "fresh_counts": fresh_counts,
    "cached_first": cached_first,
    "cached_done": cached_done,
}}))
"""
    res = _run_worker(app_dir, tmp_root / "search", code, timeout=240)
    return {
        "queries": res["queries"],
        "fresh_counts": res["fresh_counts"],
        "fresh_first_s": _stats(res["fresh_first"]),
        "fresh_done_s": _stats(res["fresh_done"]),
        "cached_first_s": _stats(res["cached_first"]),
        "cached_done_s": _stats(res["cached_done"]),
    }


def bench_stream(app_dir: Path, tmp_root: Path, songs: list[dict[str, Any]]) -> dict[str, Any]:
    """Measure time until a song starts playing (first playable audio bytes / HLS part 0+1), fresh and cached."""
    code = f"""
import json, re, time
from app import stream
from app.models import Track

songs_raw = {json.dumps(songs)}
fresh_results = []
cached_results = []

def measure_one(s):
    t = Track(
        id=s["id"], title=s["title"], artists=s["artists"],
        album=s["album"], duration_ms=s["duration_ms"], cover_url=None,
    )
    t0 = time.perf_counter()
    try:
        relay = stream.open_relay(t, None, hls=True)
        if relay.headers.get("Content-Type") == "application/vnd.apple.mpegurl":
            body = b"".join(relay.body)
            # Player fetches init segment (if any) + first audio segment before playing
            text = body.decode("utf-8", "replace")
            part_urls = re.findall(r"/api/stream/part/([0-9a-f]+)/(\\d+)\\.", text)
            fetched_bytes = 0
            # Fetch up to first 2 parts (init + first media segment, or just first media segment)
            to_fetch = part_urls[:2] if "#EXT-X-MAP" in text else part_urls[:1]
            for sid, idx in to_fetch:
                p = stream.open_part(sid, int(idx), None)
                fetched_bytes += len(b"".join(p.body))
            dt = time.perf_counter() - t0
            return {{"id": s["id"], "ok": True, "mode": "hls", "ttfa_s": round(dt, 4), "bytes": fetched_bytes}}
        else:
            # Progressive relay: read first 64KB playable chunk
            chunk = b""
            for part in relay.body:
                chunk += part
                if len(chunk) >= 65536:
                    break
            dt = time.perf_counter() - t0
            return {{"id": s["id"], "ok": True, "mode": "progressive", "ttfa_s": round(dt, 4), "bytes": len(chunk)}}
    except Exception as exc:
        dt = time.perf_counter() - t0
        return {{"id": s["id"], "ok": False, "error": str(exc)[:200], "ttfa_s": round(dt, 4)}}

for s in songs_raw:
    fresh_results.append(measure_one(s))

for s in songs_raw:
    if any(r["id"] == s["id"] and r["ok"] for r in fresh_results):
        cached_results.append(measure_one(s))

print("__RESULT__" + json.dumps({{"fresh": fresh_results, "cached": cached_results}}))
"""
    res = _run_worker(app_dir, tmp_root / "stream", code, timeout=300)
    fresh_ok = [r["ttfa_s"] for r in res["fresh"] if r["ok"]]
    cached_ok = [r["ttfa_s"] for r in res["cached"] if r["ok"]]
    return {
        "ok_count": len(fresh_ok),
        "total": len(songs),
        "fresh_ttfa_s": _stats(fresh_ok),
        "cached_ttfa_s": _stats(cached_ok),
        "per_song": res["fresh"],
    }


def bench_downloads(app_dir: Path, tmp_root: Path, songs: list[dict[str, Any]], *, embed_lyrics: bool = True) -> dict[str, Any]:
    """Run full download benchmark on `songs`, recording timing, success, failure reason, and accuracy."""
    code = f"""
import json, time
from pathlib import Path
from mutagen import File as MutagenFile
from app import downloader, matching, net
from app.models import Track

songs_raw = {json.dumps(songs)}
embed_lyrics = {embed_lyrics!r}
out_dir = Path({str(tmp_root / 'dl-out')!r})
out_dir.mkdir(parents=True, exist_ok=True)

rows = []
for idx, s in enumerate(songs_raw):
    t = Track(
        id=s["id"], title=s["title"], artists=s["artists"],
        album=s["album"], duration_ms=s["duration_ms"], cover_url=None,
    )
    stages = {{}}
    chosen = {{"url": None, "attempts": 0}}
    t0 = time.perf_counter()

    def on_progress(stage, frac):
        if stage not in stages:
            stages[stage] = round(time.perf_counter() - t0, 4)

    def on_source(url, attempt):
        chosen["url"] = url
        chosen["attempts"] = attempt

    try:
        path = downloader.download_track(
            t, out_dir, on_progress,
            filename=f"{{idx:02d}}_{{s['id']}}",
            quality="original",
            on_source=on_source,
            embed_lyrics=embed_lyrics,
        )
        total_s = time.perf_counter() - t0
        mf = MutagenFile(path)
        actual_s = float(mf.info.length) if mf and getattr(mf, "info", None) else 0.0
        expected_s = s["duration_ms"] / 1000.0
        drift_s = round(actual_s - expected_s, 2) if expected_s else None
        full_len = matching.is_full_length(t, actual_s) if actual_s else False
        right_len = (abs(actual_s - expected_s) <= 30.0) if (actual_s and expected_s) else full_len
        size = path.stat().st_size
        url = chosen["url"] or ""
        host = "youtube" if "youtu" in url else ("soundcloud" if "soundcloud" in url else ("audius" if "audius" in url else ("other" if url else "none")))
        rows.append({{
            "id": s["id"],
            "category": s["category"],
            "title": s["title"],
            "artist": s["artists"][0],
            "ok": True,
            "right_length": bool(full_len and right_len),
            "expected_s": round(expected_s, 1),
            "actual_s": round(actual_s, 1),
            "drift_s": drift_s,
            "ext": path.suffix.lstrip("."),
            "bytes": size,
            "source_host": host,
            "source_url": url,
            "attempts": chosen["attempts"],
            "total_s": round(total_s, 4),
            "stages": stages,
            "error": None,
            "error_kind": None,
        }})
    except Exception as exc:
        total_s = time.perf_counter() - t0
        err = str(exc)
        rows.append({{
            "id": s["id"],
            "category": s["category"],
            "title": s["title"],
            "artist": s["artists"][0],
            "ok": False,
            "right_length": False,
            "expected_s": round(s["duration_ms"] / 1000.0, 1),
            "actual_s": 0.0,
            "drift_s": None,
            "ext": None,
            "bytes": 0,
            "source_host": "none",
            "source_url": chosen["url"],
            "attempts": chosen["attempts"],
            "total_s": round(total_s, 4),
            "stages": stages,
            "error": err[:300],
            "error_kind": net.error_kind(err),
        }})

# Also measure warm/cached re-download on first 5 succeeded songs (stream cache + remembered URL)
cached_dl_s = []
succeeded_ids = [r["id"] for r in rows if r["ok"]][:5]
cached_dir = Path({str(tmp_root / 'dl-cached')!r})
cached_dir.mkdir(parents=True, exist_ok=True)
for sid in succeeded_ids:
    s = next(x for x in songs_raw if x["id"] == sid)
    t = Track(id=s["id"], title=s["title"], artists=s["artists"], album=s["album"], duration_ms=s["duration_ms"], cover_url=None)
    t0 = time.perf_counter()
    downloader.download_track(t, cached_dir, lambda st, fr: None, filename=f"c_{{sid}}", quality="original", embed_lyrics=embed_lyrics)
    cached_dl_s.append(round(time.perf_counter() - t0, 4))

print("__RESULT__" + json.dumps({{"rows": rows, "cached_dl_s": cached_dl_s}}))
"""
    res = _run_worker(app_dir, tmp_root / "downloads", code, timeout=1200)
    rows = res["rows"]
    ok_rows = [r for r in rows if r["ok"]]
    fail_rows = [r for r in rows if not r["ok"]]
    reasons = Counter(r["error_kind"] or "other" for r in fail_rows)
    by_host = Counter(r["source_host"] for r in ok_rows)
    right_count = sum(1 for r in ok_rows if r["right_length"])
    return {
        "total": len(rows),
        "ok": len(ok_rows),
        "right_length": right_count,
        "failed": len(fail_rows),
        "failure_reasons": dict(reasons),
        "source_hosts": dict(by_host),
        "fresh_download_ok_s": _stats([r["total_s"] for r in ok_rows]),
        "fresh_download_fail_s": _stats([r["total_s"] for r in fail_rows]),
        "cached_download_s": _stats(res["cached_dl_s"]),
        "rows": rows,
    }


def bench_album(app_dir: Path, tmp_root: Path, songs: list[dict[str, Any]], *, embed_lyrics: bool = True) -> dict[str, Any]:
    """Download an 8-track album concurrently via jobs.start() and measure wall-clock completion time."""
    code = f"""
import json, time
from app import jobs
from app.models import Track

songs_raw = {json.dumps(songs)}
tracks = [
    Track(id=s["id"], title=s["title"], artists=s["artists"], album=s["album"], duration_ms=s["duration_ms"], cover_url=None)
    for s in songs_raw
]
t0 = time.perf_counter()
job = jobs.start("Bench Album", tracks, quality="original", embed_lyrics={embed_lyrics!r})
while not job.finished:
    time.sleep(0.05)
elapsed = time.perf_counter() - t0
snap = job.as_dict()
print("__RESULT__" + json.dumps({{
    "elapsed_s": round(elapsed, 4),
    "done": snap["done"],
    "failed": snap["failed"],
    "total": snap["total"],
}}))
"""
    return _run_worker(app_dir, tmp_root / "album", code, timeout=600)


# ---------------------------------------------------------------------------
# Baseline extraction & CLI


def _export_git_ref(ref: str, dest: Path) -> Path:
    dest.mkdir(parents=True, exist_ok=True)
    archive = subprocess.Popen(
        ["git", "archive", ref, "backend/"],
        cwd=str(BACKEND_DIR.parent),
        stdout=subprocess.PIPE,
    )
    subprocess.run(["tar", "-x", "-C", str(dest)], stdin=archive.stdout, check=True)
    archive.wait()
    if archive.returncode != 0:
        raise RuntimeError(f"git archive {ref} failed")
    return dest / "backend"


def _run_suite(app_dir: Path, tmp_root: Path, suite: str, songs_data: dict[str, Any], lib_dir: Path | None, lib_meta: list[dict[str, Any]] | None, args: argparse.Namespace) -> dict[str, Any]:
    out: dict[str, Any] = {}
    if suite in ("all", "diag"):
        out["diag"] = bench_diag(app_dir, tmp_root)
    if suite in ("all", "local", "cold-start"):
        out["cold_start"] = bench_cold_start(app_dir, tmp_root, runs=args.cold_runs)
    if suite in ("all", "local", "library"):
        assert lib_dir is not None and lib_meta is not None
        out["library_playlist"] = bench_library_and_playlist(app_dir, tmp_root, lib_dir, lib_meta, runs=args.local_runs)
    if suite in ("all", "network", "search"):
        out["search"] = bench_search(app_dir, tmp_root, songs_data["search_queries"])
    if suite in ("all", "network", "stream"):
        stream_songs = [s for s in songs_data["songs"] if s["id"] in songs_data["stream_subset_ids"]]
        out["stream"] = bench_stream(app_dir, tmp_root, stream_songs)
    if suite in ("all", "network", "album"):
        album_songs = [s for s in songs_data["songs"] if s["id"] in songs_data["album_subset_ids"]]
        out["album"] = bench_album(app_dir, tmp_root, album_songs)
    if suite in ("all", "network", "download"):
        songs = songs_data["songs"][: args.limit] if args.limit else songs_data["songs"]
        out["download"] = bench_downloads(app_dir, tmp_root, songs)
    return out


def main() -> None:
    parser = argparse.ArgumentParser(description="Unstream performance & reliability benchmark")
    parser.add_argument("--suite", default="all", choices=("all", "local", "network", "diag", "cold-start", "library", "search", "stream", "album", "download"))
    parser.add_argument("--baseline-ref", default=None, help="Git ref to compare against (alternating runs)")
    parser.add_argument("--rounds", type=int, default=1, help="Number of alternating rounds for compare/repeat")
    parser.add_argument("--cold-runs", type=int, default=5, help="Cold start repetitions per round")
    parser.add_argument("--local-runs", type=int, default=3, help="Library/playlist repetitions per round")
    parser.add_argument("--limit", type=int, default=0, help="Limit number of songs in download suite (0=all 40)")
    parser.add_argument("--lib-size", type=int, default=2000, help="Synthetic library size for library/playlist suite")
    parser.add_argument("--out", type=Path, default=None, help="Write JSON results to this path")
    args = parser.parse_args()

    songs_data = json.loads(SONGS_FILE.read_text(encoding="utf-8"))
    tmp_base = Path(tempfile.mkdtemp(prefix="unstream-bench-"))
    try:
        lib_dir = None
        lib_meta = None
        if args.suite in ("all", "local", "library"):
            lib_dir = tmp_base / "synthetic-library"
            lib_meta = _create_synthetic_library(lib_dir, count=args.lib_size)

        if args.baseline_ref:
            base_app = _export_git_ref(args.baseline_ref, tmp_base / "baseline-src")
            results: dict[str, Any] = {
                "baseline_ref": args.baseline_ref,
                "rounds": args.rounds,
                "baseline": [],
                "candidate": [],
            }
            for r in range(args.rounds):
                # Alternate order across rounds to cancel network drift
                order = [("baseline", base_app), ("candidate", BACKEND_DIR)] if r % 2 == 0 else [("candidate", BACKEND_DIR), ("baseline", base_app)]
                for label, app_dir in order:
                    print(f"[round {r + 1}/{args.rounds}] running {label} ({args.suite})...", file=sys.stderr, flush=True)
                    res = _run_suite(app_dir, tmp_base / f"r{r}-{label}", args.suite, songs_data, lib_dir, lib_meta, args)
                    results[label].append(res)
        else:
            results = {
                "ref": "HEAD",
                "suite": args.suite,
                "rounds": args.rounds,
                "runs": [],
            }
            for r in range(args.rounds):
                print(f"[run {r + 1}/{args.rounds}] running ({args.suite})...", file=sys.stderr, flush=True)
                res = _run_suite(BACKEND_DIR, tmp_base / f"r{r}", args.suite, songs_data, lib_dir, lib_meta, args)
                results["runs"].append(res)

        text = json.dumps(results, indent=2, ensure_ascii=False)
        if args.out:
            args.out.parent.mkdir(parents=True, exist_ok=True)
            args.out.write_text(text, encoding="utf-8")
            print(f"Wrote results to {args.out}", file=sys.stderr)
        else:
            print(text)
    finally:
        shutil.rmtree(tmp_base, ignore_errors=True)


if __name__ == "__main__":
    main()
