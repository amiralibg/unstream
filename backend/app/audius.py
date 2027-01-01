"""Audius audio fallback via its official public keyless REST API.

Audius is an open-protocol music catalog with a documented, unauthenticated
REST API (`https://api.audius.co/v1`). Tracks marked `is_streamable` carry a
direct 320 kbps MP3 stream URL (no account, no API key, no DRM, no browser
headers). It is only consulted when neither YouTube nor SoundCloud has a
full-length match — e.g. when YouTube refuses a VPN address and SoundCloud
only has a Go+ locked upload.
"""

import json
import re
import threading
from collections import OrderedDict
from dataclasses import dataclass
from urllib.error import HTTPError, URLError
from urllib.parse import urlencode

from . import media, net
from .models import ProviderError

_API = "https://api.audius.co"
_APP_NAME = "unstream"
_URL_RE = re.compile(r"^https://api\.audius\.co/v1/tracks/([A-Za-z0-9]+)/stream")
_CHUNK_BYTES = 1024 * 1024


@dataclass(frozen=True)
class Upload:
    url: str  # canonical stable key (https://api.audius.co/v1/tracks/{id}/stream)
    track_id: str
    title: str
    uploader: str
    seconds: float
    stream_url: str
    mirrors: tuple[str, ...] = ()


_uploads: OrderedDict[str, Upload] = OrderedDict()
_uploads_lock = threading.Lock()


def is_audius_url(url: str) -> bool:
    return _URL_RE.match(url or "") is not None


def _upload(item: dict) -> Upload | None:
    if not item.get("is_streamable") or item.get("is_stream_gated"):
        return None
    track_id = str(item.get("id") or "").strip()
    if not track_id:
        return None
    stream_info = item.get("stream") if isinstance(item.get("stream"), dict) else {}
    fallback_url = f"{_API}/v1/tracks/{track_id}/stream?app_name={_APP_NAME}"
    stream_url = stream_info.get("url") or fallback_url
    mirrors = tuple(m.rstrip("/") for m in (stream_info.get("mirrors") or []) if isinstance(m, str) and m.startswith("https://"))
    canonical = f"{_API}/v1/tracks/{track_id}/stream"
    upload = Upload(
        url=canonical,
        track_id=track_id,
        title=item.get("title") or "",
        uploader=(item.get("user") or {}).get("name") or "",
        seconds=float(item.get("duration") or 0),
        stream_url=stream_url,
        mirrors=mirrors,
    )
    with _uploads_lock:
        _uploads[canonical] = upload
        while len(_uploads) > 256:
            _uploads.popitem(last=False)
    return upload


def uploads(query: str, limit: int = 20) -> list[Upload]:
    """Streamable Audius uploads for `query`, in Audius's relevance order."""
    params = urlencode({"query": query, "app_name": _APP_NAME})
    try:
        raw = net.fetch_steady(
            f"{_API}/v1/tracks/search?{params}",
            timeout=10.0,
            hedge_after=2.5,
            attempts=2,
        )
        data = json.loads(raw.decode("utf-8"))
    except (URLError, HTTPError, OSError, ValueError) as exc:
        raise ProviderError(f"Could not reach Audius: {exc}") from exc
    return [u for item in (data.get("data") or [])[:limit] if (u := _upload(item))]


def upload_at(url: str) -> Upload:
    """Resolve a remembered Audius track URL back into an Upload."""
    with _uploads_lock:
        known = _uploads.get(url)
    if known:
        return known
    match = _URL_RE.match(url or "")
    if not match:
        raise ProviderError("Not an Audius track URL")
    track_id = match.group(1)
    try:
        raw = net.fetch_steady(
            f"{_API}/v1/tracks/{track_id}?app_name={_APP_NAME}",
            timeout=10.0,
            hedge_after=2.5,
            attempts=2,
        )
        data = json.loads(raw.decode("utf-8"))
    except (URLError, HTTPError, OSError, ValueError) as exc:
        raise ProviderError(f"Could not reach Audius: {exc}") from exc
    found = _upload(data.get("data") or {})
    if not found:
        raise ProviderError("That Audius track is not streamable")
    return found


def _candidate_urls(upload: Upload) -> list[str]:
    """Primary validator stream URL, mirror validator URLs, and API redirect."""
    from urllib.parse import urlsplit, urlunsplit

    urls = [upload.stream_url]
    parsed = urlsplit(upload.stream_url)
    for mirror in upload.mirrors:
        mp = urlsplit(mirror)
        if mp.netloc and mp.netloc != parsed.netloc:
            urls.append(urlunsplit((mp.scheme or "https", mp.netloc, parsed.path, parsed.query, "")))
    fallback = f"{_API}/v1/tracks/{upload.track_id}/stream?app_name={_APP_NAME}"
    if fallback not in urls:
        urls.append(fallback)
    return urls


def _probe_length(url: str) -> tuple[bool, int]:
    """Check that `url` answers 200/206 and learn total byte size via a 1-byte
    Range request so large 320 kbps MP3s can be fetched in parallel 1 MB chunks."""
    try:
        from urllib.parse import urlsplit

        p = urlsplit(url)
        scheme = p.scheme.lower()
        host = p.hostname or ""
        port = p.port or (443 if scheme == "https" else 80)
        proxy = net.proxy_for(url)
        conn, is_fwd = net._make_connection(scheme, host, port, proxy, 8.0)
        try:
            target = url if is_fwd else (p.path or "/") + (f"?{p.query}" if p.query else "")
            conn.request(
                "GET", target, headers={"Range": "bytes=0-0", "Accept-Encoding": "identity"}
            )
            resp = conn.getresponse()
            resp.read()
            if resp.status not in (200, 206):
                return False, 0
            cr = resp.headers.get("Content-Range") or ""
            if "/" in cr:
                total_str = cr.rsplit("/", 1)[-1].strip()
                if total_str.isdigit() and int(total_str) > _CHUNK_BYTES:
                    return True, int(total_str)
            clen = resp.headers.get("Content-Length") or ""
            if clen.isdigit() and int(clen) > _CHUNK_BYTES:
                return True, int(clen)
            return True, 0
        finally:
            conn.close()
    except Exception:  # noqa: BLE001
        return False, 0


def stream_url_for(url: str) -> str:
    """First healthy progressive MP3 URL for streaming without starting a full
    background download."""
    upload = upload_at(url)
    for candidate in _candidate_urls(upload):
        ok, _ = _probe_length(candidate)
        if ok:
            return candidate
    return upload.stream_url


def open_song(upload: Upload) -> media.Song:
    """Fetch an Audius MP3 through `media.Song`, picking the first healthy
    validator mirror and fetching parallel 1 MB byte-range chunks."""

    def find() -> media.Playlist:
        chosen_url = upload.stream_url
        total = 0
        for candidate in _candidate_urls(upload):
            ok, length = _probe_length(candidate)
            if ok:
                chosen_url, total = candidate, length
                break
        if total > _CHUNK_BYTES:
            ranges = tuple(
                f"bytes={start}-{min(start + _CHUNK_BYTES - 1, total - 1)}"
                for start in range(0, total, _CHUNK_BYTES)
            )
            dur = upload.seconds / len(ranges) if upload.seconds > 0 else 10.0
            return media.Playlist(
                parts=(chosen_url,) * len(ranges),
                seconds=(dur,) * len(ranges),
                ext="mp3",
                ranges=ranges,
            )
        return media.Playlist(
            parts=(chosen_url,),
            seconds=(upload.seconds or 180.0,),
            ext="mp3",
        )

    return media.open_song(upload.url, find)
