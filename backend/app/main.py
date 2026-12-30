"""Unstream API — resolve music URLs and download their tracks.

Run with:  uvicorn app.main:app --reload --port 8000
"""

import collections
import hmac
import io
import json
import os
import re
import threading
import time
import uuid
import zipfile
from collections.abc import Iterator
from concurrent.futures import ThreadPoolExecutor, wait
from contextlib import asynccontextmanager
from dataclasses import asdict
from difflib import SequenceMatcher
from pathlib import Path
from typing import Annotated
from urllib.parse import quote, urlparse

from fastapi import FastAPI, HTTPException, Query, Request
from fastapi.middleware.cors import CORSMiddleware
from fastapi.responses import FileResponse, Response, StreamingResponse
from pydantic import BaseModel, Field, StringConstraints

# Importing `net` installs the proxy-aware opener every provider's urlopen()
# goes through, before the first request can be served.
from . import (
    analytics,
    deezer,
    discovery,
    downloader,
    embed,
    itunes,
    jobs,
    library,
    limits,
    lyrics,
    net,
    playlists,
    recommend,
    soundcloud,
    stream,
    ytdlp,
)
from .models import Collection, ProviderError, SearchResult, Track

# Every provider here is keyless and free — no accounts, no API credentials.
SEARCH_TIMEOUT_SECONDS = 20


class _TTLCache:
    """Small thread-safe bounded LRU+TTL cache for metadata calls."""

    def __init__(self, maxsize: int, ttl: float) -> None:
        self._maxsize = maxsize
        self._ttl = ttl
        self._lock = threading.Lock()
        self._data: collections.OrderedDict[object, tuple[float, object]] = collections.OrderedDict()

    def get(self, key: object):
        now = time.monotonic()
        with self._lock:
            entry = self._data.get(key)
            if entry is None:
                return None
            if now - entry[0] >= self._ttl:
                self._data.pop(key, None)
                return None
            self._data.move_to_end(key)
            return entry[1]

    def set(self, key: object, value: object) -> None:
        now = time.monotonic()
        with self._lock:
            self._data[key] = (now, value)
            self._data.move_to_end(key)
            while len(self._data) > self._maxsize:
                self._data.popitem(last=False)

    def clear(self) -> None:
        with self._lock:
            self._data.clear()


_resolve_cache = _TTLCache(maxsize=256, ttl=180.0)
_search_cache = _TTLCache(maxsize=128, ttl=90.0)
_artist_cache = _TTLCache(maxsize=128, ttl=300.0)


def resolve_any(url: str) -> Collection:
    """Route a URL to the right metadata provider.

    Deezer / Apple Music URLs go to their public JSON APIs; YouTube and
    SoundCloud go through yt-dlp. Spotify URLs go through the public embed
    pages — no account or API key is ever required.
    """
    if deezer.is_deezer_url(url):
        return deezer.resolve(url)
    if itunes.is_itunes_url(url):
        return itunes.resolve(url)
    # SoundCloud via its web API first — yt-dlp flat playlists often omit
    # titles, artwork and duration. Fall back to yt-dlp if the API is unreachable.
    if soundcloud.is_soundcloud_url(url):
        try:
            return soundcloud.resolve(url)
        except ProviderError:
            return ytdlp.resolve(url)
    if ytdlp.is_supported_url(url):
        return ytdlp.resolve(url)
    spotify_ref = embed.parse_url(url)
    if spotify_ref:
        return embed.resolve(*spotify_ref)
    raise ProviderError(
        "Unsupported link — paste a Spotify, Deezer, Apple Music, "
        "YouTube or SoundCloud URL, or search by name instead."
    )


def provider_of(url: str) -> str:
    """Which catalog a pasted link belongs to — an analytics dimension only."""
    if deezer.is_deezer_url(url):
        return "deezer"
    if itunes.is_itunes_url(url):
        return "apple"
    if soundcloud.is_soundcloud_url(url):
        return "soundcloud"
    if ytdlp.is_supported_url(url):
        return "youtube"
    if embed.parse_url(url):
        return "spotify"
    return "unknown"


def _squash(text: str) -> str:
    """Lowercase, strip punctuation, collapse whitespace — for comparing."""
    return re.sub(r"[^a-z0-9]+", " ", text.lower()).strip()


def dedup_key(result: SearchResult) -> str:
    """Identity of a result across providers: kind + name + lead artist.

    Sent to the client too, so it can drop cross-page duplicates that no
    single page could have caught on its own.
    """
    artist = _squash(result.subtitle.split("·")[0])
    return f"{result.kind}:{_squash(result.name).replace(' ', '')}:{artist.replace(' ', '')}"


# Catalog APIs carry cleaner metadata than raw user uploads, so an otherwise
# equal match from Deezer outranks the same song ripped to YouTube.
_SOURCE_WEIGHT = {"deezer": 1.0, "itunes": 0.97, "soundcloud": 0.9, "youtube": 0.87}


def relevance(result: SearchResult, query: str) -> float:
    """0–1 score for how well a result answers the query.

    Compared against the name alone *and* against "name + artist", because
    people search both ways ("bohemian rhapsody" and "queen bohemian").
    """
    q = _squash(query)
    name = _squash(result.name)
    both = f"{name} {_squash(result.subtitle)}".strip()

    score = max(
        SequenceMatcher(None, q, name).ratio(),
        SequenceMatcher(None, q, both).ratio(),
    )
    if name == q:
        score = 1.0
    elif name.startswith(q):
        score = max(score, 0.93)
    elif q in name:
        score = max(score, 0.86)
    # Every word of the query appears somewhere in the title or the artist.
    tokens = set(q.split())
    if tokens and tokens <= set(both.split()):
        score = max(score, 0.8)

    return score * _SOURCE_WEIGHT.get(result.source, 0.85)


def search_any(query: str, page: int = 0) -> tuple[list[SearchResult], bool]:
    """Fan out to every free source in parallel and merge one page of results.

    Each provider pages independently (page N asks each for its own Nth
    slice), near-duplicates keep only the higher-quality hit, and what
    survives is ordered by relevance rather than by which provider answered
    first. A slow or failing source never blocks the others.

    Returns the page plus whether it's worth asking for another one.
    """
    def soundcloud_search(q: str, p: int) -> list[SearchResult]:
        try:
            return soundcloud.search(q, p)  # full parity: tracks/people/albums/sets
        except Exception:
            return ytdlp.search_soundcloud(q, p)  # fallback: tracks only

    UNSTREAM_YOUTUBE_DISABLED = os.getenv("UNSTREAM_YOUTUBE_DISABLED", "").lower() in (
        "1",
        "true",
        "yes",
    )
    providers = [deezer.search, itunes.search, soundcloud_search]
    if not UNSTREAM_YOUTUBE_DISABLED:
        providers.append(ytdlp.search_youtube)

    pool = ThreadPoolExecutor(max_workers=len(providers))
    futures = [pool.submit(p, query, page) for p in providers]
    wait(futures, timeout=SEARCH_TIMEOUT_SECONDS)
    # Don't block on stragglers — abandon anything still running.
    pool.shutdown(wait=False, cancel_futures=True)

    merged: list[SearchResult] = []
    seen: set[str] = set()
    errors: list[Exception] = []
    for future in futures:
        if not future.done():
            # Counted as a failure, so a search where every source hung says
            # it could not reach them instead of "no results".
            errors.append(TimeoutError("timed out"))
            continue
        if future.exception():
            errors.append(future.exception())
            continue
        for result in future.result():
            key = dedup_key(result)
            if key in seen:
                continue
            seen.add(key)
            merged.append(result)

    if not merged and errors:
        raise ProviderError(f"Search failed: {errors[0]}")

    merged.sort(key=lambda r: relevance(r, query), reverse=True)
    # Nothing came back for this page, so there is nothing deeper either.
    return merged, bool(merged)


@asynccontextmanager
async def lifespan(_app: FastAPI):
    analytics.start()
    jobs.start_sweeper()
    yield


_is_desktop_mode = ytdlp.is_desktop()
app = FastAPI(
    title="Unstream",
    version="0.0.1",
    lifespan=lifespan,
    openapi_url=None if _is_desktop_mode else "/openapi.json",
    docs_url=None if _is_desktop_mode else "/docs",
    redoc_url=None if _is_desktop_mode else "/redoc",
)

_LOCAL_HOSTS = {"localhost", "127.0.0.1", "::1"}
_LOCAL_SCHEMES = {"tauri", "app", "vscode-webview"}


def _is_origin_allowed(origin: str, request: Request) -> bool:
    """Allow requests with no origin (direct/curl/PWA), local schemes,
    loopback addresses, or matching Host / X-Forwarded-Host header."""
    if not origin:
        return True
    try:
        parsed = urlparse(origin)
    except Exception:
        return False

    if parsed.scheme in _LOCAL_SCHEMES:
        return True

    origin_host = (parsed.hostname or "").lower()
    if origin_host in _LOCAL_HOSTS or origin_host.endswith(".localhost"):
        return True

    req_host = (request.headers.get("host") or "").split(":")[0].lower()
    forwarded_host = (request.headers.get("x-forwarded-host") or "").split(":")[0].lower()
    if origin_host and (origin_host == req_host or origin_host == forwarded_host):
        return True

    extra_origins = os.getenv("ALLOWED_ORIGINS", "")
    if extra_origins:
        allowed_list = [o.strip() for o in extra_origins.split(",") if o.strip()]
        if origin in allowed_list or f"{parsed.scheme}://{parsed.netloc}" in allowed_list:
            return True

    return False


@app.middleware("http")
async def origin_check_middleware(request: Request, call_next):
    origin = request.headers.get("origin")
    if origin and not _is_origin_allowed(origin, request):
        return Response(status_code=403, content="Forbidden origin\n", media_type="text/plain")
    return await call_next(request)


app.add_middleware(
    CORSMiddleware,
    allow_origins=[
        "http://localhost:5173",
        "http://127.0.0.1:5173",
        "tauri://localhost",
        "https://tauri.localhost",
        "http://tauri.localhost",
    ],
    allow_methods=["*"],
    allow_headers=["*"],
)


class ResolveRequest(BaseModel):
    url: str


class DownloadRequest(BaseModel):
    url: str
    track_ids: list[str] | None = None  # None = everything
    quality: str = downloader.DEFAULT_QUALITY  # mp3 bitrate, or "original"
    lyrics: bool = True  # embed lyrics in the finished files' tags


# Served files are no longer always mp3 — "original" keeps the upload's own
# container, and the browser needs to be told which one it is getting.
_MEDIA_TYPES = {
    ".mp3": "audio/mpeg",
    ".m4a": "audio/mp4",
    ".mp4": "audio/mp4",
    ".opus": "audio/ogg",
    ".ogg": "audio/ogg",
    ".oga": "audio/ogg",
    ".webm": "audio/webm",
    ".aac": "audio/aac",
    ".wav": "audio/wav",
    ".flac": "audio/flac",
}


@app.get("/health")
def health() -> dict:
    return {"status": "ok"}


@app.get("/config.js", include_in_schema=False)
def config_js() -> Response:
    default_locale = os.getenv("UNSTREAM_DEFAULT_LOCALE", "")
    youtube_disabled = os.getenv("UNSTREAM_YOUTUBE_DISABLED", "").lower() in (
        "1",
        "true",
        "yes",
    )
    config = {
        "defaultLocale": default_locale,
        "youtubeDisabled": youtube_disabled,
    }
    content = f"window.__UNSTREAM_CONFIG__ = {json.dumps(config)};\n"
    return Response(
        content=content,
        media_type="application/javascript",
        headers={"Cache-Control": "no-cache"},
    )


def _unreachable(exc: OSError) -> HTTPException:
    """A connection that broke outside a provider's own error handling — a
    timeout mid-body, a reset while paging — is still "could not reach",
    not a 500 the UI can only call "the server didn't answer"."""
    return HTTPException(status_code=400, detail=f"Could not reach the source: {exc}")


_DEFAULT_RESOLVE_ANY = resolve_any
_DEFAULT_SEARCH_ANY = search_any
_DEFAULT_DEEZER_ARTIST = deezer.artist


def _resolve_cached(url: str) -> Collection:
    key = url.strip()
    if resolve_any is _DEFAULT_RESOLVE_ANY:
        hit = _resolve_cache.get(key)
        if hit is not None:
            return hit
    col = resolve_any(url)
    if resolve_any is _DEFAULT_RESOLVE_ANY:
        _resolve_cache.set(key, col)
    return col


def _search_cached(query: str, page: int) -> tuple[list[SearchResult], bool]:
    key = (query.lower(), page, os.getenv("UNSTREAM_YOUTUBE_DISABLED", ""))
    if search_any is _DEFAULT_SEARCH_ANY:
        hit = _search_cache.get(key)
        if hit is not None:
            return hit
    res = search_any(query, page)
    if search_any is _DEFAULT_SEARCH_ANY and res[0]:
        _search_cache.set(key, res)
    return res


def _artist_cached(artist_id: str) -> dict:
    if deezer.artist is _DEFAULT_DEEZER_ARTIST:
        hit = _artist_cache.get(artist_id)
        if hit is not None:
            return dict(hit)
    data = deezer.artist(artist_id)
    if deezer.artist is _DEFAULT_DEEZER_ARTIST:
        _artist_cache.set(artist_id, data)
    return dict(data)


@app.get("/api/search")
def search(request: Request, q: str, page: int = 0) -> dict:
    q = q.strip()
    if not q:
        raise HTTPException(status_code=400, detail="Empty search query")
    if page < 0:
        raise HTTPException(status_code=400, detail="Bad page number")
    limits.enforce("search", request)
    try:
        results, has_more = _search_cached(q, page)
    except ProviderError as exc:
        raise HTTPException(status_code=400, detail=str(exc))
    # Only the first page counts as "a search" — infinite scroll would
    # otherwise report one curious visitor as five.
    if page == 0:
        analytics.record(
            "search",
            visitor=limits.visitor(request),
            detail="hit" if results else "empty",
            label=" ".join(q.lower().split()),
            value=len(results),
        )
    return {
        "results": [asdict(r) | {"dedup_key": dedup_key(r)} for r in results],
        "page": page,
        "has_more": has_more,
    }


@app.get("/api/artist/{artist_id}")
def artist(request: Request, artist_id: str) -> dict:
    if not artist_id.isdigit():
        raise HTTPException(status_code=400, detail="Bad artist id")
    # One Deezer fetch, same cost profile as opening a link.
    limits.enforce("resolve", request)
    try:
        data = _artist_cached(artist_id)
    except ProviderError as exc:
        raise HTTPException(status_code=400, detail=str(exc))
    except OSError as exc:
        raise _unreachable(exc) from exc
    analytics.record(
        "artist_view",
        visitor=limits.visitor(request),
        source="deezer",
        label=data.get("name"),
    )
    # Same shape as /api/search results, dedup_key included, so the client
    # can render an artist's tracks and albums with the same components.
    for key in ("top_tracks", "albums"):
        data[key] = [asdict(r) | {"dedup_key": dedup_key(r)} for r in data[key]]
    return data


@app.post("/api/resolve")
def resolve(body: ResolveRequest, request: Request) -> dict:
    limits.enforce("resolve", request)
    try:
        collection = _resolve_cached(body.url)
    except ProviderError as exc:
        analytics.record(
            "resolve_error",
            visitor=limits.visitor(request),
            source=provider_of(body.url),
        )
        raise HTTPException(status_code=400, detail=str(exc))
    except OSError as exc:
        raise _unreachable(exc) from exc
    analytics.record(
        "resolve",
        visitor=limits.visitor(request),
        source=provider_of(body.url),
        detail=collection.kind,
        label=collection.name,
        value=len(collection.tracks),
    )
    return asdict(collection)


@app.get("/api/lyrics")
def get_lyrics(
    request: Request,
    artist: str = Query(max_length=200),
    title: str = Query(max_length=200),
    album: str = Query("", max_length=200),
    duration_ms: int = 0,
    refresh: bool = False,
) -> dict:
    """Lyrics for a track, keyed by its catalog metadata.

    Always 200, with `status` saying which kind of nothing a null is:

      found        we have the words
      absent       every source answered, none has this song
      unavailable  the sources could not be reached — ask again later

    `absent` and `unavailable` are kept apart on purpose, and collapsing them
    hides source outages in the very numbers meant to reveal them — see
    docs/DESIGN.md. `refresh=1` is what the retry button sends: an outage is
    cached briefly so an album does not re-pay it per track, and a person
    asking again is exactly the caller that cache should not apply to.

    `synced` is only ever non-null when `plain` is, so the UI can treat it as
    a future enhancement and ignore it today.

    The length caps are load-bearing: a miss is cached under a key built from
    these strings, so without them a caller can write rows of arbitrary size
    into lyrics.db. No real catalog title comes close to 200.
    """
    limits.enforce("lyrics", request)
    found = None
    try:
        found = lyrics.fetch(artist, title, album, duration_ms / 1000, force=refresh)
        status = "found" if found else "absent"
    except lyrics.LyricsUnavailable:
        # Not a 500 — the page still renders — but not "absent" either. The
        # sources were unreachable, and saying "this song has no lyrics" would
        # be a claim we cannot make. The client offers a retry on this.
        status = "unavailable"
    analytics.record(
        "lyrics_view",
        visitor=limits.visitor(request),
        detail=status,
        label=f"{artist} - {title}",
    )
    return {
        "status": status,
        "plain": found.plain if found else None,
        "synced": found.synced if found else None,
        "source": found.source if found else None,
    }


class SongDownload(BaseModel):
    title: str
    artists: list[str] = []
    album: str = ""
    duration_ms: int = 0
    cover_url: str | None = None
    source_url: str | None = None
    quality: str = downloader.DEFAULT_QUALITY
    lyrics: bool = True


@app.post("/api/download/song")
def download_song(body: SongDownload, request: Request) -> dict:
    """Download one song known only by its metadata — the one the player is
    streaming has no catalog page to hand to /api/download."""
    if body.quality not in downloader.QUALITIES:
        raise HTTPException(
            status_code=400,
            detail=f"Quality must be one of: {', '.join(downloader.QUALITIES)}",
        )
    if not body.title.strip():
        raise HTTPException(status_code=400, detail="No tracks to download")
    client = limits.enforce("download", request)
    if limits.MAX_ACTIVE_JOBS > 0 and jobs.active_count(client) >= limits.MAX_ACTIVE_JOBS:
        raise HTTPException(
            status_code=429,
            detail="Too many downloads at once — wait for one to finish.",
        )
    source_url = body.source_url if body.source_url and re.match(r"^https?://", body.source_url) else None
    track = Track(
        id=uuid.uuid4().hex,
        title=body.title.strip(),
        artists=body.artists or [""],
        album=body.album,
        duration_ms=max(0, body.duration_ms),
        cover_url=body.cover_url,
        source_url=source_url,
    )
    name = f"{', '.join(a for a in track.artists if a)} - {track.title}".strip(" -")
    visitor = limits.visitor(request)
    job = jobs.start(
        name, [track], body.quality, embed_lyrics=body.lyrics, owner=client, visitor=visitor
    )
    analytics.record(
        "download_start", visitor=visitor, source="song", detail=body.quality, label=name, value=1
    )
    return {"job_id": job.id, "name": name, "tracks": [{"id": track.id, "title": track.title}]}


@app.post("/api/download")
def download(body: DownloadRequest, request: Request) -> dict:
    if body.quality not in downloader.QUALITIES:
        raise HTTPException(
            status_code=400,
            detail=f"Quality must be one of: {', '.join(downloader.QUALITIES)}",
        )
    client = limits.enforce("download", request)
    # Before resolving: a caller at their limit shouldn't get a provider fetch
    # out of the request that turns them away.
    if limits.MAX_ACTIVE_JOBS > 0 and jobs.active_count(client) >= limits.MAX_ACTIVE_JOBS:
        raise HTTPException(
            status_code=429,
            detail="Too many downloads at once — wait for one to finish.",
        )

    try:
        collection = _resolve_cached(body.url)
    except ProviderError as exc:
        raise HTTPException(status_code=400, detail=str(exc))
    except OSError as exc:
        raise _unreachable(exc) from exc

    tracks = collection.tracks
    if body.track_ids is not None:
        wanted = set(body.track_ids)
        tracks = [t for t in tracks if t.id in wanted]
    if not tracks:
        raise HTTPException(status_code=400, detail="No tracks to download")
    if limits.MAX_TRACKS_PER_JOB > 0 and len(tracks) > limits.MAX_TRACKS_PER_JOB:
        raise HTTPException(
            status_code=400,
            detail=f"Too many tracks — {limits.MAX_TRACKS_PER_JOB} at a time at most.",
        )

    job_name = collection.name
    if body.track_ids is not None and len(tracks) == 1:
        # If single track selected, name folder/job after that single track
        job_name = f"{', '.join(tracks[0].artists)} - {tracks[0].title}"

    visitor = limits.visitor(request)
    job = jobs.start(
        job_name,
        tracks,
        body.quality,
        embed_lyrics=body.lyrics,
        owner=client,
        visitor=visitor,
    )
    analytics.record(
        "download_start",
        visitor=visitor,
        source=provider_of(body.url),
        detail=body.quality,
        label=collection.name,
        value=len(tracks),
    )
    return {"job_id": job.id}


@app.get("/api/jobs")
def job_statuses(ids: str) -> dict:
    """Poll several jobs at once: ?ids=a,b,c

    Unknown ids are omitted rather than raising, so a client restoring a job
    list from a previous session learns which the server has already swept
    without failing the whole poll.
    """
    wanted = [i for i in (part.strip() for part in ids.split(",")) if i]
    if limits.MAX_POLL_IDS > 0:
        wanted = wanted[: limits.MAX_POLL_IDS]
    return {"jobs": [job.as_dict() for i in wanted if (job := jobs.get(i))]}


@app.get("/api/jobs/stream")
def job_stream(ids: str) -> StreamingResponse:
    """Server-Sent Events stream for live job progress: ?ids=a,b,c

    Pushes an immediate snapshot and then only whenever one of the watched jobs
    advances, replacing continuous 900ms HTTP polling. Closes automatically
    once every watched job has settled.
    """
    wanted = [i for i in (part.strip() for part in ids.split(",")) if i]
    if limits.MAX_POLL_IDS > 0:
        wanted = wanted[: limits.MAX_POLL_IDS]

    def event_iter() -> Iterator[str]:
        seq = jobs.current_seq(wanted)
        while True:
            live = [job for i in wanted if (job := jobs.get(i))]
            payload = {"jobs": [job.as_dict() for job in live]}
            yield f"data: {json.dumps(payload, separators=(',', ':'))}\n\n"
            if not live or all(job.finished for job in live):
                yield "event: done\ndata: {}\n\n"
                return
            next_seq = jobs.wait_for_updates(wanted, seq, timeout=15.0)
            if next_seq == seq:
                yield ": keepalive\n\n"
                if not any((j := jobs.get(i)) and not j.finished for i in wanted):
                    live_final = [job for i in wanted if (job := jobs.get(i))]
                    yield f"data: {json.dumps({'jobs': [j.as_dict() for j in live_final]}, separators=(',', ':'))}\n\n"
                    yield "event: done\ndata: {}\n\n"
                    return
                continue
            seq = next_seq

    return StreamingResponse(
        event_iter(),
        media_type="text/event-stream",
        headers={
            "Cache-Control": "no-cache",
            "Connection": "keep-alive",
            "X-Accel-Buffering": "no",
        },
    )


@app.get("/api/jobs/{job_id}")
def job_status(job_id: str) -> dict:
    job = jobs.get(job_id)
    if not job:
        raise HTTPException(status_code=404, detail="Unknown job")
    return job.as_dict()


@app.post("/api/jobs/{job_id}/cancel")
def cancel_job(job_id: str, request: Request) -> dict:
    """Stop a running job and answer with its new state.

    Unmetered, like the polling routes and for the same reasons: the job id is
    the capability (it is unguessable, and holding one is the whole of the
    authorization model here), the call is idempotent, and it only ever takes
    work away from the process. It also frees a slot against MAX_ACTIVE_JOBS
    immediately, which is the point for anyone who queued the wrong album.
    """
    job = jobs.get(job_id)
    if not job:
        raise HTTPException(status_code=404, detail="Unknown job")
    stopped = jobs.cancel(job)
    analytics.record(
        "download_cancel",
        visitor=limits.visitor(request),
        detail=job.quality,
        label=job.name,
        value=stopped,
    )
    return job.as_dict()


@app.post("/api/jobs/{job_id}/retry")
def retry_job(job_id: str, request: Request) -> dict:
    """Retry all failed tracks in a job."""
    job = jobs.get(job_id)
    if not job:
        raise HTTPException(status_code=404, detail="Unknown job")
    count = jobs.retry_failed(job)
    if count == 0:
        raise HTTPException(status_code=400, detail="No failed tracks to retry")
    analytics.record(
        "download_retry",
        visitor=limits.visitor(request),
        detail=job.quality,
        label=job.name,
        value=count,
    )
    return job.as_dict()


@app.post("/api/jobs/{job_id}/tracks/{track_id}/retry")
def retry_track(job_id: str, track_id: str, request: Request) -> dict:
    """Retry a single failed track."""
    job = jobs.get(job_id)
    if not job:
        raise HTTPException(status_code=404, detail="Unknown job")
    ok = jobs.retry_track(job, track_id)
    if not ok:
        raise HTTPException(status_code=400, detail="Track not retryable")
    analytics.record(
        "download_retry",
        visitor=limits.visitor(request),
        detail=job.quality,
        label=job.name,
        value=1,
    )
    return job.as_dict()


@app.get("/api/jobs/{job_id}/tracks/{track_id}/file")
def track_file(job_id: str, track_id: str, request: Request) -> FileResponse:
    limits.enforce("file", request)
    job = jobs.get(job_id)
    if not job:
        raise HTTPException(status_code=404, detail="Unknown job")
    state = job.tracks.get(track_id)
    if not state or state.status != "done" or not state.file_path:
        raise HTTPException(status_code=404, detail="Track not ready")
    # The file leaving the server is the closest thing to "a download" in
    # the sense a user means it — everything before this is just a queue.
    analytics.record(
        "file_save",
        visitor=limits.visitor(request),
        detail=job.quality,
        label=f"{', '.join(state.track.artists)} - {state.track.title}",
    )
    return FileResponse(
        state.file_path,
        media_type=_MEDIA_TYPES.get(
            state.file_path.suffix.lower(), "application/octet-stream"
        ),
        filename=state.file_path.name,
    )


@app.get("/api/jobs/{job_id}/tracks/{track_id}/path")
def track_path(job_id: str, track_id: str) -> dict:
    """Local absolute path of a downloaded track, for the desktop shell."""
    job = jobs.get(job_id)
    if not job:
        raise HTTPException(status_code=404, detail="Unknown job")
    state = job.tracks.get(track_id)
    if not state or state.status != "done" or not state.file_path:
        raise HTTPException(status_code=404, detail="Track not ready")
    return {
        "path": str(state.file_path.resolve()),
        "dir": str(state.file_path.parent.resolve()),
        "filename": state.file_path.name,
    }


@app.get("/api/jobs/{job_id}/path")
def job_path(job_id: str) -> dict:
    """Local absolute path of a job folder, for the desktop shell."""
    job = jobs.get(job_id)
    if not job:
        raise HTTPException(status_code=404, detail="Unknown job")
    return {
        "dir": str(job.dir.resolve()),
        "downloads_dir": str(jobs.DOWNLOADS_DIR.resolve()),
    }


class DesktopConfigUpdate(BaseModel):
    downloads_dir: str | None = None
    # Browser to read YouTube cookies from (see app/ytdlp.py). Empty clears.
    cookies_from_browser: str | None = None
    # "system", "off", or a proxy URL (see app/net.py).
    proxy: str | None = None


def _desktop_config() -> dict:
    return {
        "downloads_dir": str(jobs.DOWNLOADS_DIR.resolve()),
        "cookies_from_browser": ytdlp.cookies_from_browser() or None,
        "proxy": net.setting(),
        "system_proxy": net.detect_system(),
    }


@app.post("/api/desktop/config")
def update_desktop_config(payload: DesktopConfigUpdate) -> dict:
    """Apply desktop settings to the running backend, no restart needed.

    A changed cookie browser is read on the spot, so the settings page can
    say whether it worked instead of the next download finding out.
    """
    if payload.proxy is not None:
        try:
            net.configure(payload.proxy)
        except ValueError as exc:
            raise HTTPException(status_code=400, detail=f"Bad proxy: {exc}")
    if payload.downloads_dir:
        jobs.set_downloads_dir(payload.downloads_dir)
    if payload.cookies_from_browser is not None:
        try:
            ytdlp.set_cookies_from_browser(payload.cookies_from_browser)
        except ValueError:
            raise HTTPException(status_code=400, detail="Unsupported browser")
    config = _desktop_config()
    if payload.cookies_from_browser:
        config["cookies_status"] = ytdlp.browser_cookie_status(fresh=True)
    return config


@app.get("/api/desktop/config")
def get_desktop_config() -> dict:
    """Return currently active backend configuration."""
    return _desktop_config()


@app.get("/api/desktop/proxy/detect")
def detect_proxy() -> dict:
    """Proxies a VPN app is serving on this machine, for one-click setup.

    Loopback only, and the answer is a list of candidates — nothing is
    switched until the person picks one.
    """
    return net.detect()


@app.get("/api/desktop/diagnose")
def diagnose() -> dict:
    """Can this machine reach each service, and is everything else in place?

    Every check runs through the same routing the real requests use, so a
    green row here means search and downloads will get through too.
    """
    with ThreadPoolExecutor(max_workers=2) as pool:
        services = pool.submit(net.check_services)
        cookies = pool.submit(ytdlp.browser_cookie_status, fresh=True)
        return {
            "proxy": net.setting(),
            "system_proxy": net.detect_system(),
            "services": services.result(),
            "cookies": cookies.result(),
            "tools": net.tools(),
        }


@app.get("/api/library")
def library_list() -> dict:
    """Every playable file under the downloads folder, newest first."""
    tracks = library.scan()
    return {
        "root": str(jobs.DOWNLOADS_DIR.resolve()),
        "tracks": [t.as_dict() for t in tracks],
    }


@app.get("/api/library/file/{file_id}")
def library_file(file_id: str, request: Request) -> FileResponse:
    """Stream one library track. Ids are hashes, resolved inside the
    downloads folder — anything else is a 404, never a path."""
    limits.enforce("file", request)
    path = library.resolve(file_id)
    if path is None:
        raise HTTPException(status_code=404, detail="Track not ready")
    return FileResponse(
        path,
        media_type=_MEDIA_TYPES.get(path.suffix.lower(), "application/octet-stream"),
        filename=path.name,
    )


@app.get("/api/library/cover/{file_id}")
def library_cover(file_id: str, request: Request) -> Response:
    """Embedded cover art for one library track.

    A library view asks for one of these per row, so the answer is priced
    like a static asset: an ETag off the file's own mtime and size, an
    immutable-ish max-age, and a 304 for anything the browser already holds.
    Re-tagging a file changes its mtime, which changes the ETag, which is
    what makes new art appear without a hard reload.
    """
    path = library.resolve(file_id)
    if path is None:
        raise HTTPException(status_code=404, detail="Track not ready")
    try:
        stat = path.stat()
    except OSError:
        raise HTTPException(status_code=404, detail="Track not ready") from None
    etag = f'"{file_id[:16]}-{int(stat.st_mtime)}-{stat.st_size}"'
    headers = {"ETag": etag, "Cache-Control": "private, max-age=86400"}
    if request.headers.get("if-none-match") == etag:
        return Response(status_code=304, headers=headers)
    art = library.cover(file_id)
    if art is None:
        # 404 rather than a placeholder: the <img> falls back to the note
        # glyph, and a negative answer this cheap is worth caching too.
        return Response(status_code=404, headers={"Cache-Control": "private, max-age=300"})
    data, mime = art
    return Response(content=data, media_type=mime, headers=headers)


@app.get("/api/library/lyrics/{file_id}")
def library_lyrics(file_id: str) -> dict:
    """Lyrics already on disk for one library track — no network.

    This is what makes karaoke work on a plane: the sidecar `.lrc` written
    at download time carries the timings, the embedded frame carries the
    words. A 404 here is the client's cue to try the online lookup.
    """
    found = library.lyrics_for(file_id)
    if found is None:
        raise HTTPException(status_code=404, detail="No lyrics on disk")
    return found


# --------------------------------------------------------------------------
# Playlists and streaming — the desktop's player. See playlists.py and
# stream.py for why both are off on a hosted instance.


def _require_playlists() -> None:
    if not playlists.enabled():
        raise HTTPException(status_code=404, detail="Playlists are not enabled here")


def _playlist_error(exc: playlists.PlaylistError) -> HTTPException:
    status = 404 if isinstance(exc, playlists.NotFound) else 400
    return HTTPException(status_code=status, detail=str(exc))


class PlaylistTrackIn(BaseModel):
    """One song as the UI hands it over: catalog metadata, or a library
    file id for a song that only exists on disk."""

    title: str
    artists: list[str] = []
    album: str = ""
    duration_ms: int = 0
    cover_url: str | None = None
    source_url: str | None = None
    file_id: str | None = None


class PlaylistCreate(BaseModel):
    name: str
    tracks: list[PlaylistTrackIn] = []


class PlaylistUpdate(BaseModel):
    name: str | None = None
    order: list[str] | None = None


class PlaylistTracksAdd(BaseModel):
    tracks: list[PlaylistTrackIn]


class PlaylistDownload(BaseModel):
    quality: str = downloader.DEFAULT_QUALITY
    lyrics: bool = True


class PlaylistExport(BaseModel):
    format: str = "json"


class PlaylistImport(BaseModel):
    text: str
    filename: str = ""


@app.get("/api/playlists")
def playlist_list() -> dict:
    _require_playlists()
    try:
        return {"playlists": playlists.list_all()}
    except playlists.PlaylistError as exc:
        raise _playlist_error(exc) from exc


@app.post("/api/playlists")
def playlist_create(body: PlaylistCreate) -> dict:
    _require_playlists()
    try:
        return playlists.create(body.name, [t.model_dump() for t in body.tracks])
    except playlists.PlaylistError as exc:
        raise _playlist_error(exc) from exc


@app.post("/api/playlists/import")
def playlist_import(body: PlaylistImport) -> dict:
    """Make a playlist from an exported file's text. The file is read in the
    webview and posted here, so the backend never opens a path it was given."""
    _require_playlists()
    try:
        return playlists.import_text(body.text, body.filename)
    except playlists.PlaylistError as exc:
        raise _playlist_error(exc) from exc


@app.get("/api/playlists/{playlist_id}")
def playlist_get(playlist_id: str) -> dict:
    _require_playlists()
    try:
        return playlists.get(playlist_id)
    except playlists.PlaylistError as exc:
        raise _playlist_error(exc) from exc


@app.patch("/api/playlists/{playlist_id}")
def playlist_update(playlist_id: str, body: PlaylistUpdate) -> dict:
    _require_playlists()
    try:
        return playlists.update(playlist_id, name=body.name, order=body.order)
    except playlists.PlaylistError as exc:
        raise _playlist_error(exc) from exc


@app.delete("/api/playlists/{playlist_id}")
def playlist_delete(playlist_id: str) -> dict:
    _require_playlists()
    try:
        playlists.delete(playlist_id)
    except playlists.PlaylistError as exc:
        raise _playlist_error(exc) from exc
    return {"ok": True}


@app.post("/api/playlists/{playlist_id}/tracks")
def playlist_add(playlist_id: str, body: PlaylistTracksAdd) -> dict:
    _require_playlists()
    try:
        full, added, skipped = playlists.add_tracks(
            playlist_id, [t.model_dump() for t in body.tracks]
        )
    except playlists.PlaylistError as exc:
        raise _playlist_error(exc) from exc
    return {"playlist": full, "added": added, "skipped": skipped}


@app.delete("/api/playlists/{playlist_id}/tracks/{uid}")
def playlist_remove(playlist_id: str, uid: str) -> dict:
    _require_playlists()
    try:
        return playlists.remove_track(playlist_id, uid)
    except playlists.PlaylistError as exc:
        raise _playlist_error(exc) from exc


@app.post("/api/playlists/{playlist_id}/download")
def playlist_download(playlist_id: str, body: PlaylistDownload, request: Request) -> dict:
    """Download every song in the playlist that is not on disk yet, as one
    job named after the playlist. Songs already in the library are skipped,
    so pressing it again after a partial failure fetches only what is left."""
    _require_playlists()
    if body.quality not in downloader.QUALITIES:
        raise HTTPException(
            status_code=400,
            detail=f"Quality must be one of: {', '.join(downloader.QUALITIES)}",
        )
    try:
        name, tracks = playlists.missing_tracks(playlist_id)
    except playlists.PlaylistError as exc:
        raise _playlist_error(exc) from exc
    if not tracks:
        raise HTTPException(status_code=400, detail="Everything is already downloaded")
    client = limits.enforce("download", request)
    if limits.MAX_ACTIVE_JOBS > 0 and jobs.active_count(client) >= limits.MAX_ACTIVE_JOBS:
        raise HTTPException(
            status_code=429,
            detail="Too many downloads at once — wait for one to finish.",
        )
    if limits.MAX_TRACKS_PER_JOB > 0 and len(tracks) > limits.MAX_TRACKS_PER_JOB:
        raise HTTPException(
            status_code=400,
            detail=f"Too many tracks — {limits.MAX_TRACKS_PER_JOB} at a time at most.",
        )
    visitor = limits.visitor(request)
    job = jobs.start(
        name, tracks, body.quality, embed_lyrics=body.lyrics, owner=client, visitor=visitor
    )
    analytics.record(
        "download_start",
        visitor=visitor,
        source="playlist",
        detail=body.quality,
        label=name,
        value=len(tracks),
    )
    return {
        "job_id": job.id,
        "name": name,
        "tracks": [{"id": t.id, "title": t.title} for t in tracks],
    }


@app.post("/api/playlists/{playlist_id}/export")
def playlist_export(playlist_id: str, body: PlaylistExport) -> dict:
    """Write the playlist into the music folder's Playlists/ and say where,
    so the desktop shell can show it in the file manager."""
    _require_playlists()
    try:
        path = playlists.export(playlist_id, body.format)
    except playlists.PlaylistError as exc:
        raise _playlist_error(exc) from exc
    except OSError as exc:
        raise HTTPException(status_code=400, detail=f"Could not write the file: {exc}") from exc
    return {"path": str(path.resolve()), "dir": str(path.parent.resolve()), "filename": path.name}


class DiscoveryRequest(BaseModel):
    artists: list[Annotated[str, StringConstraints(strip_whitespace=True, min_length=1, max_length=160)]] = Field(
        min_length=1, max_length=4
    )


@app.post("/api/discover")
def discover(request: Request, payload: DiscoveryRequest) -> dict:
    """Related album and track metadata. Keep seed names out of access logs."""
    if not stream.enabled():
        raise HTTPException(status_code=404, detail="Discovery is not enabled here")
    limits.enforce("search", request)
    seeds = list(dict.fromkeys(payload.artists))
    try:
        return discovery.discover(seeds)
    except ProviderError as exc:
        raise HTTPException(status_code=502, detail=str(exc)) from exc


@app.get("/api/recommend")
def recommend_tracks(
    request: Request,
    title: str = Query("", max_length=500),
    artist: str = Query("", max_length=500),
) -> dict:
    """Songs like this one, for autoplay to queue when the queue runs out.
    Each carries `file_id` when it is already in the library."""
    if not stream.enabled():
        raise HTTPException(status_code=404, detail="Streaming is not enabled here")
    if not title.strip() and not artist.strip():
        raise HTTPException(status_code=400, detail="Nothing to suggest from")
    limits.enforce("resolve", request)
    try:
        tracks = recommend.similar(title.strip(), artist.strip())
    except ProviderError as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc
    except OSError as exc:
        raise _unreachable(exc) from exc
    return {"tracks": tracks}


@app.api_route("/api/stream", methods=["GET", "HEAD"])
def stream_track(
    request: Request,
    title: str = Query(max_length=500),
    artist: str = Query("", max_length=500),
    album: str = Query("", max_length=500),
    duration_ms: int = 0,
    source_url: str = Query("", max_length=2000),
) -> Response:
    """Full-length playback of a song that is not on disk.

    Keyed by metadata rather than an id, so any row anywhere — a search
    result, an album, a playlist entry — can be played with nothing saved
    first. HEAD resolves the song and answers without a body, which is how
    the player warms up the next song in the queue while this one plays.
    """
    if not stream.enabled():
        raise HTTPException(status_code=404, detail="Streaming is not enabled here")
    track = Track(
        id="stream",
        title=title,
        artists=[artist] if artist else [],
        album=album,
        duration_ms=max(0, duration_ms),
        cover_url=None,
        source_url=source_url if re.match(r"^https?://", source_url) else None,
    )
    try:
        if request.method == "HEAD":
            source = stream.resolve(track)
            return Response(
                headers={"Accept-Ranges": "bytes", "Content-Type": source.media_type}
            )
        relay = stream.open_relay(track, request.headers.get("range"))
    except stream.StreamError as exc:
        raise HTTPException(status_code=502, detail=str(exc)) from exc
    except OSError as exc:
        # A 416 from the host: the player asked past the end. Pass it on so
        # it stops asking rather than reading it as a broken song.
        if getattr(exc, "code", None) == 416:
            return Response(status_code=416)
        raise HTTPException(status_code=502, detail=f"Could not reach the audio host: {exc}")
    return StreamingResponse(relay.body, status_code=relay.status, headers=relay.headers)


class _ZipSink(io.RawIOBase):
    """Holds what ZipFile writes until the generator can yield it away.

    ZipFile insists on a file object; the response wants an iterator. This
    is the seam. Unseekable on purpose — that makes ZipFile emit each entry
    with a data descriptor instead of rewinding to patch its header, which
    is what allows the archive to be produced in one forward pass.
    """

    def __init__(self) -> None:
        self._chunks: list[bytes] = []

    def writable(self) -> bool:
        return True

    def write(self, data) -> int:  # noqa: ANN001 — memoryview or bytes
        self._chunks.append(bytes(data))
        return len(data)

    def drain(self) -> bytes:
        out = b"".join(self._chunks)
        self._chunks.clear()
        return out


# One track's worth of bytes in flight at a time, not one album's.
_ZIP_CHUNK_BYTES = 256 * 1024


def _zip_chunks(files: list[Path]) -> Iterator[bytes]:
    """Yield a ZIP of `files` as it is built.

    Buffering the whole archive was a memory bomb: a 100-track album at 320
    kbps is a few hundred MB, doubled while the response was assembled, with
    nothing capping how many people asked at once. Stored (not deflated), so
    a file's bytes pass through once and peak memory is one chunk.
    """
    sink = _ZipSink()
    with zipfile.ZipFile(sink, "w", zipfile.ZIP_STORED) as zf:
        for path in files:
            try:
                source = path.open("rb")
            except OSError:
                continue  # swept mid-download; the rest of the album is fine
            with source, zf.open(path.name, "w") as entry:
                while chunk := source.read(_ZIP_CHUNK_BYTES):
                    entry.write(chunk)
                    if data := sink.drain():
                        yield data
            if data := sink.drain():
                yield data
    # The central directory, written when ZipFile closed.
    if data := sink.drain():
        yield data


@app.get("/api/jobs/{job_id}/zip")
def job_zip(job_id: str, request: Request) -> Response:
    limits.enforce("zip", request)
    job = jobs.get(job_id)
    if not job:
        raise HTTPException(status_code=404, detail="Unknown job")
    files = [
        s.file_path
        for s in job.tracks.values()
        if s.status == "done" and s.file_path and s.file_path.exists()
    ]
    if not files:
        raise HTTPException(status_code=404, detail="No completed tracks yet")

    analytics.record(
        "zip_download",
        visitor=limits.visitor(request),
        detail=job.quality,
        label=job.name,
        value=len(files),
    )

    # HTTP headers are latin-1 only; non-ASCII names (e.g. "PERSIĀDELICĀ")
    # need the RFC 5987 filename* form with an ASCII fallback.
    name = (job.name or "unstream").replace('"', "").replace("\\", "")
    ascii_name = name.encode("ascii", "ignore").decode().strip() or "unstream"
    disposition = (
        f'attachment; filename="{ascii_name}.zip"; '
        f"filename*=UTF-8''{quote(name)}.zip"
    )
    return StreamingResponse(
        _zip_chunks(files),
        media_type="application/zip",
        headers={"Content-Disposition": disposition},
    )


# --------------------------------------------------------------------------
# Analytics: one beacon in, a token-gated dashboard out.


class CollectRequest(BaseModel):
    """What the browser is allowed to tell us. Everything else is ignored."""

    name: str
    path: str | None = None
    referrer: str | None = None
    device: str | None = None
    standalone: bool = False  # running as an installed PWA
    detail: str | None = None


# The server records everything it can see by itself; these are the few
# things only the browser knows.
_CLIENT_EVENTS = {"page_view", "share", "pwa_install", "install_prompt"}
_DEVICES = {"mobile", "tablet", "desktop"}


def _referrer_host(referrer: str | None, request: Request) -> str | None:
    """Host that sent the visitor, or None for direct and self-referrals."""
    if not referrer:
        return "direct"
    try:
        host = urlparse(referrer).hostname
    except ValueError:
        return None
    if not host or host == request.url.hostname:
        return None  # in-app navigation, not an arrival
    return host[:80]


@app.post("/api/collect", status_code=204)
def collect(body: CollectRequest, request: Request) -> Response:
    """Page views and other browser-only events, from `sendBeacon`.

    Deliberately forgiving: an unknown event name is dropped rather than
    answered with an error, because nothing on the page waits for this
    response and a beacon must never turn into a visible failure.
    """
    limits.enforce("collect", request)
    if body.name in _CLIENT_EVENTS:
        analytics.record(
            body.name,
            surface="pwa" if body.standalone else "web",
            visitor=limits.visitor(request),
            source=_referrer_host(body.referrer, request) if body.name == "page_view" else None,
            detail=body.device if body.device in _DEVICES else body.detail,
            # Query strings can carry a search term; the search event already
            # records those properly, so keep paths to the path.
            label=(body.path or "/").split("?")[0][:120],
        )
    return Response(status_code=204)


ADMIN_TOKEN = os.getenv("ADMIN_TOKEN", "")


def require_admin(request: Request) -> None:
    """Bearer-token gate. Unset token means the dashboard does not exist."""
    if not ADMIN_TOKEN:
        raise HTTPException(
            status_code=503, detail="Admin dashboard is off — set ADMIN_TOKEN to enable it."
        )
    header = request.headers.get("authorization", "")
    token = header[7:] if header[:7].lower() == "bearer " else ""
    if not hmac.compare_digest(token, ADMIN_TOKEN):
        # Charged only on failure, so normal polling is never throttled.
        limits.enforce("admin", request)
        raise HTTPException(status_code=401, detail="Bad admin token")


@app.get("/api/admin/stats")
def admin_stats(request: Request, days: int = 30) -> dict:
    require_admin(request)
    days = max(1, min(days, analytics.RETENTION_DAYS))
    return analytics.stats(days) | {"live": jobs.live_counts()}


@app.get("/api/admin/events")
def admin_events(request: Request, limit: int = 200) -> dict:
    """Raw event feed — for confirming the wiring works, not for reading."""
    require_admin(request)
    return {"events": analytics.recent(limit)}


@app.get("/api/admin/extraction")
def admin_extraction(request: Request) -> dict:
    """What the anti-bot settings resolved to inside the container.

    Both of them are mounts and environment variables rather than code, so
    the failure they share is arriving at neither: YouTube answers "sign in
    to confirm you're not a bot" the same way whether the provider is
    unreachable, the cookie file never got mounted, or both are fine and the
    IP is simply burnt. This says which of those it is.
    """
    require_admin(request)
    return ytdlp.status()


@app.get("/{full_path:path}", include_in_schema=False)
def serve_spa(full_path: str) -> Response:
    """Serve built frontend assets, with SPA fallback to index.html."""
    # An unmatched /api path is a bug or a version skew, never a client
    # route — and answering it with 200 text/html is the worst possible
    # shape: an <img> shows a broken cover, a JSON caller parses the page
    # as an empty object, and nothing anywhere reports an error. A desktop
    # build whose frontend is newer than its backend hits exactly this, so
    # the honest 404 is what lets callers fall back deliberately.
    if full_path in ("api", "health") or full_path.startswith(("api/", "health/")):
        raise HTTPException(status_code=404, detail="Not Found")
    static_dir_str = os.getenv("UNSTREAM_STATIC_DIR", "")
    if not static_dir_str:
        raise HTTPException(status_code=404, detail="Not Found")
    static_dir = Path(static_dir_str).resolve()
    if not static_dir.is_dir():
        raise HTTPException(status_code=404, detail="Not Found")

    index_file = static_dir / "index.html"
    if full_path:
        try:
            target = (static_dir / full_path).resolve()
            if target.is_relative_to(static_dir) and target.is_file():
                headers = {}
                if full_path.startswith(("assets/", "fonts/")):
                    headers["Cache-Control"] = "public, max-age=31536000, immutable"
                elif full_path in ("sw.js", "manifest.webmanifest"):
                    headers["Cache-Control"] = "no-cache"
                return FileResponse(target, headers=headers)
        except Exception:
            pass
    if index_file.is_file():
        return FileResponse(index_file, headers={"Cache-Control": "no-cache"})
    raise HTTPException(status_code=404, detail="Not Found")

