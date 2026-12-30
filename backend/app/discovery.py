"""Metadata candidates for the desktop's daily picks and fortnightly mix.

Only seed artist names leave the device. Keep the order independent of
request completion so the client can rotate a pool by calendar date.
"""

from concurrent.futures import ThreadPoolExecutor, wait
from datetime import date
from itertools import zip_longest
from time import monotonic

from . import deezer, playlists, recommend
from .models import ProviderError

# Across concurrent requests, including stragglers from a timed-out batch.
_pool = ThreadPoolExecutor(max_workers=6)
TIMEOUT = 15
MAX_ARTISTS = 8


def _artist(row: dict) -> bool:
    return str(row.get("id", "")).isdigit() and bool(row.get("name"))


def discover(seeds: list[str]) -> dict:
    deadline = monotonic() + TIMEOUT
    failed = False

    def batch(requests: list[tuple[str, dict]]) -> list[list[dict]]:
        """Preserve good pages when another artist is missing or offline."""
        nonlocal failed
        remaining = deadline - monotonic()
        if remaining <= 0:
            failed = True
            return [[] for _ in requests]
        futures = [_pool.submit(recommend._data, path, **params) for path, params in requests]
        done, pending = wait(futures, timeout=remaining)
        for future in pending:
            future.cancel()
        pages = []
        for future in futures:
            if future not in done or future.exception():
                failed = True
                pages.append([])
            else:
                pages.append(future.result())
        return pages

    matches = batch([("/search/artist", {"q": seed, "limit": 5}) for seed in seeds])
    resolved = {}
    for seed, hits in zip(seeds, matches):
        # An unrelated first hit would contaminate the entire pool.
        for hit in hits:
            if _artist(hit) and hit["name"].strip().casefold() == seed.casefold():
                resolved.setdefault(hit["id"], seed)
                break

    if not resolved:
        if failed:
            raise ProviderError("Could not reach the discovery catalog")
        return {"albums": [], "tracks": []}

    related = batch([(f"/artist/{key}/related", {"limit": MAX_ARTISTS}) for key in resolved])
    # Small catalogs sometimes have no related artists. Include the seed's
    # own discography in that case, even if other seeds have plenty of hits.
    for i, (key, seed) in enumerate(resolved.items()):
        if not related[i]:
            related[i] = [{"id": key, "name": seed}]
    # Give every seed a turn before taking a second artist from any one.
    artists = {}
    for group in zip_longest(*related):
        for seed, row in zip(resolved.values(), group):
            if row and _artist(row):
                artists.setdefault(row["id"], (row["name"], seed))
    chosen = list(artists.items())[:MAX_ARTISTS]
    *pages, labels = batch([
        (f"/artist/{key}/{kind}", {"limit": limit})
        for key, _ in chosen
        for kind, limit in (("albums", 50), ("top", 8))
    ] + [("/genre", {})])
    genres = {str(row["id"]): row["name"] for row in labels if row.get("id") and row.get("name")}

    albums, tracks = {}, {}
    today = date.today().isoformat()
    for (_, (artist, seed)), releases, songs in zip(chosen, pages[::2], pages[1::2]):
        for row in releases:
            if row.get("record_type") != "album" or not row.get("title") or not row.get("id"):
                continue
            released = row.get("release_date") or ""
            if released > today:
                continue
            albums.setdefault((artist.casefold(), row["title"].casefold()), {
                "id": str(row["id"]),
                "title": row["title"],
                "artist": artist,
                "cover_url": row.get("cover_big") or row.get("cover_medium"),
                "release_date": released,
                "genre": genres.get(str(row.get("genre_id"))),
                "url": f"https://www.deezer.com/album/{row['id']}",
                "seed": seed,
            })
        for row in songs:
            if not row.get("id") or not row.get("title") or not _artist(row.get("artist") or {}):
                continue
            track = deezer._track_from_api(row)
            tracks.setdefault((track.artists[0].casefold(), track.title.casefold()), {
                "id": track.id,
                "title": track.title,
                "artists": track.artists,
                "album": track.album,
                "duration_ms": track.duration_ms,
                "cover_url": track.cover_url,
                "url": f"https://www.deezer.com/track/{track.id}",
                "source_url": None,
                "seed": seed,
            })
    if failed and not albums and not tracks:
        raise ProviderError("Could not reach the discovery catalog")
    if tracks:
        for track, file_id in zip(tracks.values(), playlists.on_disk(list(tracks.values()))):
            track["file_id"] = file_id
    return {"albums": list(albums.values()), "tracks": list(tracks.values())}
