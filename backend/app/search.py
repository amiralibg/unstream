"""One search box over every catalog, answered as each of them answers.

Deezer usually replies in half a second and SoundCloud in two; on a bad line
one of them takes fifteen. Waiting for all four made every search as slow as
the slowest, so results are handed over in rounds: each round is the full
ranked list so far, and the page shows the first one it gets.

A search made before is answered from disk at once. If that answer is getting
old the sources are asked anyway, and the fresh list follows it.
"""

import collections
import threading
import time
from collections.abc import Iterator
from concurrent.futures import FIRST_COMPLETED, Future, ThreadPoolExecutor, wait
from dataclasses import asdict, dataclass, field, replace
from difflib import SequenceMatcher

from . import deezer, itunes, matching, soundcloud, store, ytdlp
from .models import ProviderError, SearchResult

TIMEOUT_SECONDS = 20
# Once the two proper catalogs have answered, how long the others may take
# before the search is called finished without them.
_PATIENCE_SECONDS = 7
_FRESH_SECONDS = 3600
_KEEP_SECONDS = 14 * 86400

# Bumped when the shape or the ranking of a stored page changes.
_SPACE = "search-6"

_pool = ThreadPoolExecutor(max_workers=24, thread_name_prefix="search")
_page_lock = threading.Lock()
_page_cache_path = None
_page_cache: collections.OrderedDict[str, tuple[float, "Page"]] = collections.OrderedDict()
_PAGE_CACHE_MAX = 128


@dataclass
class Page:
    results: list[SearchResult] = field(default_factory=list)
    has_more: bool = False
    done: bool = False


def dedup_key(result: SearchResult) -> str:
    """Identity of a result across providers: kind + name + lead artist.

    Sent to the client too, so it can drop cross-page duplicates that no
    single page could have caught on its own. Built from letters of any
    script: an ASCII-only version of this once made every Persian title by one
    artist the same song.
    """
    name = "".join(matching.words(result.name))
    artist = "".join(matching.words(result.subtitle.split("·")[0]))
    return f"{result.kind}:{name}:{artist}"


# Catalog APIs carry cleaner metadata than raw user uploads, so an otherwise
# equal match from Deezer outranks the same song ripped to YouTube.
_SOURCE_WEIGHT = {"deezer": 1.0, "itunes": 0.97, "soundcloud": 0.82, "youtube": 0.8}


def relevance(result: SearchResult, query: str) -> float:
    """How well a result answers the query, about 0 to 1.3.

    Compared against the name alone *and* against "name + artist", because
    people search both ways ("bohemian rhapsody" and "queen bohemian").
    """
    asked = matching.words(query)
    q = " ".join(asked)
    name = " ".join(matching.words(result.name))
    by = " ".join(matching.words(result.subtitle.split("·")[0]))
    both = f"{name} {by}".strip()

    score = max(SequenceMatcher(None, q, name).ratio(), SequenceMatcher(None, q, both).ratio())
    if name == q:
        score = 1.0
    elif name.startswith(q):
        score = max(score, 0.93)
    elif q in name:
        score = max(score, 0.86)
    if asked and set(asked) <= set(both.split()):
        score = max(score, 0.9 if name and name in q else 0.8)

    # The query is exactly who it is by: a song of theirs, whatever it's called.
    if by == q and result.kind in ("track", "album"):
        score = max(score, 0.95)

    # Folding makes "ابی" the singer and "آبی" the colour the same word, which
    # is right for finding them and wrong for deciding between them.
    if query.strip().casefold() not in f"{result.name} {result.subtitle}".casefold():
        score *= 0.93

    # Nobody typing a song's name wants the nightcore edit unless they say so.
    if result.kind in ("track", "album") and matching.variants(result.name) - set(asked):
        score *= 0.75
    # Anyone can name a playlist after the song being searched for.
    if result.kind == "playlist":
        score *= 0.8
    # Every search matches a dozen empty profiles that took the name.
    if result.kind == "artist":
        score *= 0.45 + 0.55 * min(1.0, result.popularity / 0.35)
    return score * _SOURCE_WEIGHT.get(result.source, 0.85) + 0.3 * result.popularity


def rank(results: list[SearchResult], query: str) -> list[SearchResult]:
    """Best first, each with its `score`.

    When the query is simply a well-known artist's name, their songs come
    before other people's songs *called* that: "daft punk" is a request for
    Daft Punk, not for Pentatonix's medley of the same title.
    """
    q = matching.words(query)
    famous = any(
        r.kind == "artist" and matching.words(r.name) == q and r.popularity >= 0.6 for r in results
    )
    scored = []
    for result in results:
        score = relevance(result, query)
        if famous and result.kind in ("track", "album"):
            theirs = matching.words(result.subtitle.split("·")[0])[: len(q)] == q
            score = max(score, 0.95 + 0.3 * result.popularity) if theirs else score * 0.7
        elif famous and result.kind == "artist" and matching.words(result.name) == q:
            score += 0.2
        scored.append(replace(result, score=round(score, 4)))
    scored.sort(key=lambda r: r.score, reverse=True)
    return scored


def merge(batches: list[list[SearchResult]], query: str) -> list[SearchResult]:
    """One ranked list out of several, keeping the best copy of each result."""
    best: dict[str, SearchResult] = {}
    for result in rank([r for batch in batches for r in batch], query):
        best.setdefault(dedup_key(result), result)
    return list(best.values())


def _soundcloud(query: str, page: int) -> list[SearchResult]:
    try:
        return soundcloud.search(query, page)  # full parity: tracks/people/albums/sets
    except Exception:  # noqa: BLE001
        return ytdlp.search_soundcloud(query, page)  # fallback: tracks only


def _key(query: str, page: int) -> str:
    return f"{' '.join(query.lower().split())}|{page}|{int(ytdlp.youtube_disabled())}"


def _stored(key: str, max_age: float) -> Page | None:
    global _page_cache_path
    now = time.time()
    with _page_lock:
        if _page_cache_path != store.PATH:
            _page_cache.clear()
            _page_cache_path = store.PATH
        hit = _page_cache.get(key)
        if hit is not None:
            if now - hit[0] <= max_age:
                _page_cache.move_to_end(key)
                p = hit[1]
                return Page(list(p.results), p.has_more)
            return None
    raw = store.get(_SPACE, key, max_age)
    try:
        page = Page([SearchResult(**r) for r in raw["results"]], raw["has_more"]) if raw else None
    except (TypeError, KeyError):
        return None  # written by another version
    if page is not None:
        with _page_lock:
            if _page_cache_path != store.PATH:
                _page_cache.clear()
                _page_cache_path = store.PATH
            _page_cache[key] = (now, page)
            _page_cache.move_to_end(key)
            while len(_page_cache) > _PAGE_CACHE_MAX:
                _page_cache.popitem(last=False)
    return page


def stream(query: str, page: int = 0) -> Iterator[Page]:
    """The page as it fills up. The last one has `done` set.

    Raises ProviderError when no source could be reached at all.
    """
    key = _key(query, page)
    if fresh := _stored(key, _FRESH_SECONDS):
        fresh.done = True
        yield fresh
        return
    old = _stored(key, _KEEP_SECONDS)
    if old:
        yield old

    # Looked up here, not at import, so each can be replaced in a test.
    lookups: dict[Future, str] = {
        _pool.submit(deezer.search, query, page): "deezer",
        _pool.submit(itunes.search, query, page): "itunes",
        _pool.submit(_soundcloud, query, page): "soundcloud",
    }
    if not ytdlp.youtube_disabled():
        lookups[_pool.submit(ytdlp.search_youtube, query, page)] = "youtube"

    waiting = set(lookups)
    batches: list[list[SearchResult]] = []
    errors: list[Exception] = []
    deadline = time.monotonic() + TIMEOUT_SECONDS
    while waiting:
        finished, waiting = wait(
            waiting, timeout=max(0.0, deadline - time.monotonic()), return_when=FIRST_COMPLETED
        )
        if not finished:
            break
        # Two that land together make one update, not two.
        if waiting:
            also, waiting = wait(waiting, timeout=0.05)
            finished |= also
        for future in finished:
            if future.exception():
                errors.append(future.exception())
            elif future.result():
                batches.append(future.result())
        if batches and not {"deezer", "itunes"} & {lookups[f] for f in waiting}:
            deadline = min(deadline, time.monotonic() + _PATIENCE_SECONDS)
        # Over a stored page, wait for all: half a fresh list is a step back.
        if waiting and batches and not old:
            yield Page(merge(batches, query), True)
    for future in waiting:
        future.cancel()
        errors.append(TimeoutError("timed out"))

    if not batches:
        if old:
            old.done = True
            yield old
            return
        if errors:
            raise ProviderError(f"Search failed: {errors[0]}")
    results = merge(batches, query)
    final = Page(results, bool(results), done=True)
    # A list with a source missing is worth showing and not worth keeping.
    if results and not errors:
        store.put(
            _SPACE, key, {"results": [asdict(r) for r in results], "has_more": final.has_more}
        )
        with _page_lock:
            global _page_cache_path
            if _page_cache_path != store.PATH:
                _page_cache.clear()
                _page_cache_path = store.PATH
            _page_cache[key] = (time.time(), Page(list(results), final.has_more))
            _page_cache.move_to_end(key)
            while len(_page_cache) > _PAGE_CACHE_MAX:
                _page_cache.popitem(last=False)
    yield final


def search(query: str, page: int = 0) -> tuple[list[SearchResult], bool]:
    """The finished page, for callers that want it in one piece."""
    last = Page()
    for last in stream(query, page):
        pass
    return last.results, last.has_more


def warm() -> None:
    """Do the slow first-time work before anyone asks: open connections, learn
    SoundCloud's client id, load yt-dlp. Every part may fail quietly."""

    def quietly(task):
        def run() -> None:
            try:
                task()
            except Exception:  # noqa: BLE001
                pass

        return run

    for task in (
        lambda: deezer._get("/genre/0"),
        lambda: itunes._get("/search", term="music", media="music", entity="song", limit=1),
        lambda: soundcloud._api("/search/tracks", q="music", limit=1),
        ytdlp._visitor_data,
        ytdlp.load,
        ytdlp.probe,
    ):
        threading.Thread(target=quietly(task), name="warm-up", daemon=True).start()
