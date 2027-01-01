"""Where a song's audio can come from, best first.

Both ways of using a song, playing it and downloading it, need the same thing:
a list of uploads that really are that song, walked until one works. This is
that list. It is built lazily, so a song found on the first try costs one
lookup, and it knows three things a single search does not:

  * which uploads are locked or previews, and which are another recording
    (`matching.py`), so neither is ever offered;
  * whether YouTube is currently refusing this machine. It refuses an address,
    not a song, so after one refusal the rest of an album skips straight past
    it instead of paying for the same answer again on every track;
  * where a song was found last time.
"""

import re
from collections.abc import Callable, Iterator
from dataclasses import dataclass
from functools import partial

from . import audius, matching, media, soundcloud, store, ytdlp
from .models import Track

YOUTUBE_TRIES = 3
SOUNDCLOUD_TRIES = 6
AUDIUS_TRIES = 3
_REMEMBER_SECONDS = 60 * 86400


@dataclass(frozen=True)
class Candidate:
    url: str
    score: float = 0.0
    # How to start fetching the audio, for a site whose streams this process
    # reads itself. None means the page has to go through yt-dlp.
    open: Callable[[], media.Song] | None = None


def _key(track: Track) -> str:
    lead = " ".join(matching.words(track.artists[0])) if track.artists else ""
    return f"{lead}|{' '.join(matching.words(track.title))}|{track.duration_ms // 1000}"


def remember(track: Track, url: str) -> None:
    if url != track.source_url:
        store.put("source", _key(track), url)


def forget(track: Track) -> None:
    store.drop("source", _key(track))


def remembered(track: Track) -> str | None:
    url = store.get("source", _key(track), _REMEMBER_SECONDS)
    return url if isinstance(url, str) else None


def at(url: str) -> Candidate:
    """A page that is already known to hold the song."""
    if song := media.cached(url):
        return Candidate(url, matching.STRONG, lambda s=song: s)
    if soundcloud.is_soundcloud_url(url):
        return Candidate(url, matching.STRONG, partial(soundcloud.open_song, soundcloud.upload_at(url)))
    if audius.is_audius_url(url):
        return Candidate(url, matching.STRONG, partial(audius.open_song, audius.upload_at(url)))
    return Candidate(url, matching.STRONG)


def _plain_query(track: Track) -> str:
    """Lead artist and bare title. "(2019 Remaster)" and three guests' names
    push the song itself off the first page of any site's search."""
    title = re.sub(r"\s*[\(\[][^)\]]*[\)\]]|\s+-\s+[^-]*(?:remaster|version|edit|mono).*$", "", track.title, flags=re.I)
    return f"{track.artists[0] if track.artists else ''} {title.strip() or track.title}".strip()


def on_soundcloud(track: Track) -> list[Candidate]:
    """Full-length SoundCloud uploads of this song, best match first."""
    found: list[Candidate] = []
    for query in dict.fromkeys((_plain_query(track), track.query)):
        found = [
            Candidate(u.url, s - rank * 0.01, partial(soundcloud.open_song, u))
            for rank, u in enumerate(soundcloud.uploads(query))
            if (s := matching.score(track, u.title, u.uploader, u.seconds)) is not None
        ]
        if found:
            break
    found.sort(key=lambda c: c.score, reverse=True)
    return found[:SOUNDCLOUD_TRIES]


def on_audius(track: Track) -> list[Candidate]:
    """Full-length streamable Audius uploads, best match first."""
    found: list[Candidate] = []
    for query in dict.fromkeys((_plain_query(track), track.query)):
        found = [
            Candidate(u.url, s - rank * 0.01, partial(audius.open_song, u))
            for rank, u in enumerate(audius.uploads(query))
            if (s := matching.score(track, u.title, u.uploader, u.seconds)) is not None
        ]
        if found:
            break
    found.sort(key=lambda c: c.score, reverse=True)
    return found[:AUDIUS_TRIES]


def on_youtube(track: Track) -> list[Candidate]:
    """YouTube uploads of this song, best match first."""
    scored = []
    for rank, entry in enumerate(ytdlp.search_entries(_plain_query(track) or track.query, 8)):
        url = entry.get("url")
        s = matching.score(
            track,
            entry.get("title") or "",
            entry.get("uploader") or entry.get("channel") or "",
            float(entry.get("duration") or 0),
        )
        if url and s is not None:
            scored.append((s - rank * 0.05, url))
    scored.sort(reverse=True)
    return [Candidate(url, s) for s, url in scored[:YOUTUBE_TRIES]]


def candidates(track: Track, problems: list[Exception]) -> Iterator[Candidate]:
    """Every upload worth trying for a download, best first.

    A lookup that fails is appended to `problems` and the next source gets its
    turn: which one was down matters only if none of them works.
    """
    offered: set[str] = set()

    def fresh(items: list[Candidate]) -> Iterator[Candidate]:
        for item in items:
            if item.url not in offered:
                offered.add(item.url)
                yield item

    def attempt(find) -> list[Candidate]:
        try:
            return find()
        except Exception as exc:  # noqa: BLE001 — any failure means "ask the next one"
            problems.append(exc)
            return []

    if track.source_url:
        yield from fresh(attempt(lambda: [at(track.source_url)]))

    known = remembered(track)
    # A page elsewhere is where the song was found while YouTube was refusing.
    # Once it stops, YouTube's official upload goes first again.
    if known and ytdlp.is_youtube_url(known) != ytdlp.youtube_blocked():
        yield from fresh(attempt(lambda: [at(known)]))

    if not ytdlp.youtube_disabled() and ytdlp.probe():
        for item in fresh(attempt(lambda: on_youtube(track))):
            if ytdlp.youtube_blocked():
                break  # refused while trying the one before
            yield item

    yield from fresh(attempt(lambda: on_soundcloud(track)))

    # Public keyless Audius fallback: only consulted when neither YouTube nor
    # SoundCloud had any verified full-length upload (e.g. YouTube refused
    # this IP and SoundCloud only carries a Go+ locked stream).
    if not offered:
        yield from fresh(attempt(lambda: on_audius(track)))
