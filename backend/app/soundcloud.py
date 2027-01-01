"""SoundCloud search + resolve via its public web API — no key, no account.

The SoundCloud web player talks to api-v2.soundcloud.com using a client_id
that ships inside soundcloud.com's public JS bundles. We scrape that id once
and cache it (the same trick yt-dlp uses), which buys full search parity
with the site: tracks, people, albums and playlists — far more than the
tracks-only `scsearch` that yt-dlp exposes.

Resolve also goes through this API (not yt-dlp flat extraction) so artist
profiles and sets come back with real artwork and durations.

If the id can't be scraped (markup change, network hiccup) the caller falls
back to yt-dlp's track search / resolve, so SoundCloud never disappears entirely.
"""

import json
import re
import threading
import time
from collections import OrderedDict
from concurrent.futures import ThreadPoolExecutor
from dataclasses import dataclass
from urllib.error import HTTPError, URLError
from urllib.parse import parse_qsl, urlencode, urlsplit, urlunsplit

from . import media, net, store
from .models import Collection, ProviderError, SearchResult, Track, popularity

_API = "https://api-v2.soundcloud.com"
_USER_AGENT = (
    "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) "
    "AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0 Safari/537.36"
)

_URL_RE = re.compile(r"(?:www\.|m\.|on\.)?soundcloud\.com/")
_SCRIPT_RE = re.compile(
    r'<script[^>]+src="(https://a-v2\.sndcdn\.com/assets/[^"]+\.js)"'
)
_CLIENT_ID_RE = re.compile(r'client_id\s*:\s*"([a-zA-Z0-9]{32})"')

_client_id: str | None = None
_client_id_at = 0.0
_client_id_lock = threading.Lock()
_pool = ThreadPoolExecutor(max_workers=8, thread_name_prefix="sc")

# A 401 on an id scraped this recently is not an expired id. SoundCloud
# answers every API call from some addresses (VPN exits, mostly) with 401, and
# re-scraping ten pages of JS per call made each search pay for it four times.
_CLIENT_ID_FRESH_SECONDS = 300
_CLIENT_ID_KEEP_SECONDS = 14 * 86400


def is_soundcloud_url(url: str) -> bool:
    return _URL_RE.search(url) is not None


def _fetch(url: str) -> str:
    return net.fetch_steady(url, headers={"User-Agent": _USER_AGENT}, attempts=3).decode(
        "utf-8", errors="replace"
    )


def _scrape_client_id() -> str:
    html = _fetch("https://soundcloud.com/")
    scripts = list(reversed(_SCRIPT_RE.findall(html)))
    # The id usually sits in one of the last bundles — probe them in small
    # parallel batches instead of one sequential round-trip per JS file.
    for start in range(0, len(scripts), 4):
        batch = scripts[start : start + 4]
        futures = [_pool.submit(_fetch, src) for src in batch]
        for fut in futures:
            try:
                body = fut.result()
            except (URLError, OSError):
                continue
            match = _CLIENT_ID_RE.search(body)
            if match:
                return match.group(1)
    raise ProviderError("Could not extract a SoundCloud client id.")


def _get_client_id(force_refresh: bool = False) -> str:
    global _client_id, _client_id_at
    with _client_id_lock:
        if _client_id is None and not force_refresh:
            # Learning the id reads a dozen script files, and it changes every
            # few weeks. Yesterday's is right almost always, and the 401 path
            # below replaces it when it is not.
            saved = store.get("soundcloud", "client_id", _CLIENT_ID_KEEP_SECONDS)
            if isinstance(saved, str):
                _client_id = saved
        if _client_id is None or force_refresh:
            try:
                _client_id = _scrape_client_id()
            except (URLError, OSError, HTTPError) as exc:
                raise ProviderError(f"Could not reach SoundCloud: {exc}") from exc
            _client_id_at = time.monotonic()
            store.put("soundcloud", "client_id", _client_id)
        return _client_id


def _client_id_is_fresh() -> bool:
    return _client_id_at > 0 and time.monotonic() - _client_id_at < _CLIENT_ID_FRESH_SECONDS


def _with_client_id(url: str, client_id: str) -> str:
    parts = urlsplit(url)
    query = dict(parse_qsl(parts.query, keep_blank_values=True))
    query["client_id"] = client_id
    return urlunsplit(
        (parts.scheme, parts.netloc, parts.path, urlencode(query), parts.fragment)
    )


def _get_json(url: str) -> dict | list:
    for attempt in (0, 1):
        client_id = _get_client_id(force_refresh=attempt > 0)
        try:
            return json.loads(_fetch(_with_client_id(url, client_id)))
        except HTTPError as exc:
            # An expired client id answers 401/403 — re-scrape once.
            if exc.code in (401, 403) and attempt == 0 and not _client_id_is_fresh():
                continue
            raise ProviderError(f"SoundCloud API returned HTTP {exc.code}") from exc
        except (URLError, json.JSONDecodeError) as exc:
            raise ProviderError(f"Could not reach SoundCloud: {exc}") from exc
    raise ProviderError("SoundCloud rejected the request.")


def _api(path: str, **params) -> dict:
    return _get_json(f"{_API}{path}?{urlencode(params)}")  # type: ignore[return-value]


def _paginate(path: str, **params) -> list[dict]:
    """Follow SoundCloud's linked_partitioning pages until exhausted.

    SoundCloud often leaves a stale next_href after the last real page —
    stop as soon as a page comes back empty so we don't hang on it.
    """
    params = {**params, "limit": params.get("limit", 200), "linked_partitioning": 1}
    data = _api(path, **params)
    items = list(data.get("collection") or [])
    next_href = data.get("next_href")
    while next_href:
        page = _get_json(next_href)
        if isinstance(page, list):
            items.extend(page)
            break
        batch = page.get("collection") or []
        if not batch:
            break
        items.extend(batch)
        next_href = page.get("next_href")
    return items


def _artwork(item: dict) -> str | None:
    url = item.get("artwork_url") or (item.get("user") or {}).get("avatar_url")
    # Default artwork is 100x100 ("-large"); the site swaps the suffix.
    return url.replace("-large.", "-t300x300.") if url else None


def _avatar(user: dict) -> str | None:
    url = user.get("avatar_url")
    return url.replace("-large.", "-t300x300.") if url else None


def _count(n: int | None, noun: str) -> str:
    return f"{n} {noun}{'s' if n != 1 else ''}" if n else ""


def _track_from_api(
    item: dict, album: str = "", position: int = 0
) -> Track | None:
    # SNIP/BLOCK tracks are Go-only (DRM) — a download would fail anyway.
    if item.get("policy") in ("SNIP", "BLOCK"):
        return None
    # Large playlists return stub rows with only an id — skip until hydrated.
    if not item.get("title") and not item.get("permalink_url"):
        return None
    permalink = item.get("permalink_url")
    if not permalink:
        return None
    user = item.get("user") or {}
    # SoundCloud durations are already milliseconds.
    return Track(
        id=str(item.get("id", "")),
        title=item.get("title") or "Unknown",
        artists=[user.get("username") or "Unknown"],
        album=album,
        duration_ms=int(item.get("duration") or 0),
        cover_url=_artwork(item),
        track_number=position,
        release_date=str(item.get("created_at") or "")[:4],
        source_url=permalink,
    )


def _tracks_from_items(
    items: list[dict], album: str = ""
) -> list[Track]:
    tracks: list[Track] = []
    for i, item in enumerate(items, start=1):
        if track := _track_from_api(item, album=album, position=i):
            tracks.append(track)
    return tracks


def _hydrate_playlist_tracks(stubs: list[dict]) -> list[dict]:
    """Fill in stub track rows that playlists return without metadata.

    Playlists only inline full data for the first handful of tracks; the rest
    are `{id, policy, ...}` stubs. Batch-fetch those through /tracks?ids=
    (the same call the web player and yt-dlp make) and keep playlist order.
    """
    stub_ids = [
        item["id"]
        for item in stubs
        if item.get("id") and not (item.get("title") or item.get("permalink_url"))
    ]
    if not stub_ids:
        return stubs
    hydrated: dict[int, dict] = {}
    batches = [
        ",".join(str(track_id) for track_id in stub_ids[i : i + 50])
        for i in range(0, len(stub_ids), 50)
    ]
    if len(batches) == 1:
        page = _api("/tracks", ids=batches[0])
        for item in page if isinstance(page, list) else []:
            hydrated[item["id"]] = item
    else:
        with ThreadPoolExecutor(max_workers=min(4, len(batches))) as pool:
            pages = list(pool.map(lambda b: _api("/tracks", ids=b), batches))
        for page in pages:
            for item in page if isinstance(page, list) else []:
                hydrated[item["id"]] = item
    return [hydrated.get(item.get("id"), item) for item in stubs]


def resolve(url: str) -> Collection:
    """Resolve a SoundCloud track / set / profile URL into a Collection."""
    resource = _api("/resolve", url=url)
    kind = resource.get("kind")

    if kind == "track":
        track = _track_from_api(resource)
        if not track:
            raise ProviderError("That SoundCloud track can't be downloaded.")
        return Collection(
            kind="track",
            name=track.title,
            owner=", ".join(track.artists),
            cover_url=track.cover_url,
            tracks=[track],
        )

    if kind == "playlist":
        name = resource.get("title") or "Playlist"
        owner = (resource.get("user") or {}).get("username", "")
        cover = _artwork(resource)
        stubs = list(resource.get("tracks") or [])
        items = _hydrate_playlist_tracks(stubs)
        tracks = _tracks_from_items(items, album=name)
        if not tracks:
            raise ProviderError("That playlist appears to be empty or private.")
        if not cover:
            cover = next((t.cover_url for t in tracks if t.cover_url), None)
        return Collection(
            kind="album" if resource.get("is_album") else "playlist",
            name=name,
            owner=owner,
            cover_url=cover,
            tracks=tracks,
        )

    if kind == "user":
        name = resource.get("username") or "Artist"
        cover = _avatar(resource)
        items = _paginate(f"/users/{resource['id']}/tracks")
        tracks = _tracks_from_items(items, album=name)
        if not tracks:
            raise ProviderError("That artist has no public tracks.")
        if not cover:
            cover = next((t.cover_url for t in tracks if t.cover_url), None)
        return Collection(
            kind="playlist",
            name=name,
            owner=name,
            cover_url=cover,
            tracks=tracks,
        )

    raise ProviderError(f"Unsupported SoundCloud page ({kind or 'unknown'}).")


def _track_result(item: dict) -> SearchResult | None:
    # SNIP/BLOCK tracks are Go-only (DRM) — a download would fail anyway.
    if item.get("policy") in ("SNIP", "BLOCK"):
        return None
    if not item.get("permalink_url"):
        return None
    return SearchResult(
        kind="track",
        id=str(item.get("id", "")),
        name=item.get("title", ""),
        subtitle=(item.get("user") or {}).get("username", ""),
        cover_url=_artwork(item),
        url=item["permalink_url"],
        source="soundcloud",
        # A fifth of the range: a fan upload with ten million plays is still
        # not a better answer than the catalog's own entry.
        popularity=0.2 * popularity(item.get("playback_count"), 10_000_000),
        duration_ms=int(item.get("full_duration") or item.get("duration") or 0),
    )


def _user_result(item: dict) -> SearchResult | None:
    if not item.get("permalink_url"):
        return None
    followers = _count(item.get("followers_count"), "follower")
    return SearchResult(
        kind="artist",
        id=str(item.get("id", "")),
        name=item.get("username", ""),
        subtitle=followers or "On SoundCloud",
        cover_url=(item.get("avatar_url") or "").replace("-large.", "-t300x300.")
        or None,
        url=item["permalink_url"],
        source="soundcloud",
        popularity=0.5 * popularity(item.get("followers_count"), 5_000_000),
    )


def _set_result(item: dict, kind: str) -> SearchResult | None:
    if not item.get("permalink_url"):
        return None
    owner = (item.get("user") or {}).get("username", "")
    tracks = _count(item.get("track_count"), "track")
    return SearchResult(
        kind=kind,
        id=str(item.get("id", "")),
        name=item.get("title", ""),
        subtitle=" · ".join(p for p in (owner, tracks) if p),
        cover_url=_artwork(item),
        url=item["permalink_url"],
        source="soundcloud",
    )


# Per-page quota for each of the four sub-searches. api-v2 takes a real
# `offset`, so page N simply asks for offset = N * quota.
PAGE_QUOTA = {"track": 30, "artist": 10, "album": 10, "playlist": 10}


def search(query: str, page: int = 0) -> list[SearchResult]:
    """Tracks, people, albums and playlists — the four calls run in parallel."""
    offset = lambda kind: page * PAGE_QUOTA[kind]  # noqa: E731
    tracks = _pool.submit(
        _api, "/search/tracks", q=query,
        limit=PAGE_QUOTA["track"], offset=offset("track"),
    )
    users = _pool.submit(
        _api, "/search/users", q=query,
        limit=PAGE_QUOTA["artist"], offset=offset("artist"),
    )
    albums = _pool.submit(
        _api, "/search/albums", q=query,
        limit=PAGE_QUOTA["album"], offset=offset("album"),
    )
    playlists = _pool.submit(
        _api, "/search/playlists_without_albums", q=query,
        limit=PAGE_QUOTA["playlist"], offset=offset("playlist"),
    )
    for fut in (tracks, users, albums, playlists):
        fut.exception()  # wait for all four without raising

    # One of the four failing costs its own section, not the whole search.
    if errors := [e for f in (tracks, users, albums, playlists) if (e := f.exception())]:
        if len(errors) == 4:
            raise errors[0]

    def rows(future) -> list[dict]:
        return [] if future.exception() else future.result().get("collection") or []

    found = [
        *(_track_result(item) for item in rows(tracks)),
        *(_user_result(item) for item in rows(users)),
        *(_set_result(item, "album") for item in rows(albums)),
        *(_set_result(item, "playlist") for item in rows(playlists)),
    ]
    return [r for r in found if r]


# --------------------------------------------------------------------------
# Audio


@dataclass(frozen=True)
class Upload:
    """One SoundCloud track that can be played in full."""

    url: str
    title: str
    uploader: str
    seconds: float
    streams: tuple[tuple[str, str], ...]  # (preset, API url), best first
    auth: str


# AAC at 160 is the best SoundCloud gives anyone without a subscription, and
# every player on every platform reads it.
_PRESETS = ("aac_160", "mp3", "aac_96", "opus", "aac")
_EXT = {"aac": "m4a", "mp3": "mp3", "opu": "opus"}

_uploads: OrderedDict[str, Upload] = OrderedDict()
_uploads_lock = threading.Lock()


def _upload(item: dict) -> Upload | None:
    """The track as something to fetch, or None if only a preview, a locked
    stream or nothing at all is on offer."""
    if item.get("policy") in ("SNIP", "BLOCK") or not item.get("permalink_url"):
        return None
    streams = []
    for entry in (item.get("media") or {}).get("transcodings") or []:
        preset = entry.get("preset") or ""
        protocol = (entry.get("format") or {}).get("protocol") or ""
        if entry.get("snipped") or protocol != "hls" or not entry.get("url"):
            continue
        rank = next((i for i, p in enumerate(_PRESETS) if preset.startswith(p)), None)
        if rank is not None:
            streams.append((rank, preset, entry["url"]))
    if not streams:
        return None
    upload = Upload(
        url=item["permalink_url"],
        title=item.get("title") or "",
        uploader=(item.get("user") or {}).get("username") or "",
        seconds=(item.get("full_duration") or item.get("duration") or 0) / 1000,
        streams=tuple((preset, url) for _, preset, url in sorted(streams)),
        auth=item.get("track_authorization") or "",
    )
    with _uploads_lock:
        _uploads[upload.url] = upload
        while len(_uploads) > 500:
            _uploads.popitem(last=False)
    return upload


def uploads(query: str, limit: int = 20) -> list[Upload]:
    """Every full-length upload a search turns up, in SoundCloud's order."""
    page = _api("/search/tracks", q=query, limit=limit)
    return [u for item in page.get("collection") or [] if (u := _upload(item))]


def upload_at(url: str) -> Upload:
    """The track on one page. Raises when it cannot be played in full."""
    with _uploads_lock:
        known = _uploads.get(url)
    if known:
        return known
    item = _api("/resolve", url=url)
    found = _upload(item) if item.get("kind") == "track" else None
    if not found:
        raise ProviderError("SoundCloud only offers a preview of that track.")
    return found


def open_song(upload: Upload) -> media.Song:
    """Start fetching an upload's audio. Shared with anyone else who wants it."""

    def find() -> media.Playlist:
        last: Exception | None = None
        for preset, api_url in upload.streams:
            try:
                separator = "&" if "?" in api_url else "?"
                signed = f"{api_url}{separator}{urlencode({'track_authorization': upload.auth})}"
                playlist_url = _get_json(signed)["url"]
                return media.parse_playlist(
                    _fetch(playlist_url), playlist_url, _EXT.get(preset[:3], "m4a")
                )
            except (ProviderError, media.MediaError, OSError, KeyError, TypeError) as exc:
                last = exc
        with _uploads_lock:
            _uploads.pop(upload.url, None)  # its authorization may have expired
        raise media.MediaError(f"SoundCloud would not serve that track: {last}")

    return media.open_song(upload.url, find)
