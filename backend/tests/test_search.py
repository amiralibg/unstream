"""Search: ranking, scripts, and answering before everyone has."""

import json
import threading
import time

import pytest
from starlette.testclient import TestClient

from app import main, search
from app.models import ProviderError, SearchResult


def result(kind, name, subtitle="", source="deezer", popularity=0.0):
    return SearchResult(
        kind, name, name, subtitle, None, f"https://x/{name}", source, popularity=popularity
    )


@pytest.fixture
def sites(monkeypatch):
    """Stand-ins for the four sources: a list, an exception, or a function."""

    def install(**answers):
        def fake(name):
            def ask(query, page=0):
                answer = answers.get(name, [])
                if callable(answer):
                    answer = answer()
                if isinstance(answer, Exception):
                    raise answer
                return answer

            return ask

        monkeypatch.setattr(search.deezer, "search", fake("deezer"))
        monkeypatch.setattr(search.itunes, "search", fake("itunes"))
        monkeypatch.setattr(search.soundcloud, "search", fake("soundcloud"))
        monkeypatch.setattr(search.ytdlp, "search_soundcloud", fake("soundcloud"))
        monkeypatch.setattr(search.ytdlp, "search_youtube", fake("youtube"))

    return install


def test_persian_songs_by_one_artist_stay_separate():
    songs = [result("track", n, "گوگوش") for n in ("کوه", "پل", "من آمده‌ام", "کوه")]
    assert [r.name for r in search.merge([songs], "گوگوش")].count("کوه") == 1
    assert len(search.merge([songs], "گوگوش")) == 3


def test_a_persian_query_is_ranked():
    ranked = search.merge(
        [[result("track", "چیز دیگر", "کسی"), result("track", "پل", "گوگوش")]], "گوگوش پل"
    )
    assert ranked[0].name == "پل"


def test_a_letter_that_only_looks_the_same_comes_second():
    songs = [result("track", "آبی", "مهران"), result("track", "شب", "ابی")]
    assert search.merge([songs], "ابی")[0].subtitle == "ابی"


def test_an_artists_name_finds_the_artist_and_their_songs():
    ranked = search.merge(
        [
            [
                result("track", "Daft Punk", "Pentatonix", popularity=0.6),
                result("track", "One More Time", "Daft Punk", popularity=0.9),
                result("artist", "Daft Punk", "38 releases", popularity=1.0),
            ],
            [result("track", "Daft Punk - Get Lucky #nightcore", "999333", "soundcloud")],
        ],
        "daft punk",
    )
    assert [r.name for r in ranked[:2]] == ["Daft Punk", "One More Time"]
    assert ranked[0].kind == "artist"
    assert "nightcore" in ranked[-1].name


def test_a_song_title_still_finds_the_song():
    ranked = search.merge(
        [
            [
                result("track", "Hello", "Adele", popularity=0.9),
                result("track", "Hello (Remix)", "DJ", popularity=0.3),
                result("artist", "Hello", "2 releases", popularity=0.2),
            ]
        ],
        "hello",
    )
    assert (ranked[0].name, ranked[0].subtitle) == ("Hello", "Adele")


def test_the_first_answer_does_not_wait_for_the_slowest(sites):
    slow = threading.Event()
    sites(
        deezer=[result("track", "Party", "ZEDBAZI")],
        soundcloud=lambda: slow.wait(5) and [result("track", "Party 2", "ZEDBAZI", "soundcloud")],
    )
    pages = search.stream("party")
    started = time.monotonic()
    first = next(pages)
    assert time.monotonic() - started < 1
    assert [r.name for r in first.results] == ["Party"] and not first.done
    slow.set()
    last = list(pages)[-1]
    assert last.done and {r.name for r in last.results} == {"Party", "Party 2"}


def test_a_repeated_search_is_answered_from_disk(sites):
    sites(deezer=[result("track", "Party", "ZEDBAZI")])
    list(search.stream("party"))
    sites(deezer=RuntimeError("must not be asked"), itunes=RuntimeError(), youtube=RuntimeError())
    [page] = search.stream("  PARTY ")
    assert page.done and page.results[0].name == "Party"


def test_a_page_with_a_source_missing_is_not_kept(sites):
    sites(deezer=[result("track", "Party", "ZEDBAZI")], itunes=OSError("reset"))
    list(search.stream("party"))
    sites(deezer=[result("track", "Party", "ZEDBAZI"), result("track", "Party Time", "X")])
    assert len(list(search.stream("party"))[-1].results) == 2


def test_one_source_failing_is_not_an_error_and_all_failing_is(sites):
    sites(deezer=[result("track", "Party", "ZEDBAZI")], itunes=OSError("reset"))
    assert search.search("party")[0]
    sites(**{s: OSError("timed out") for s in ("deezer", "itunes", "soundcloud", "youtube")})
    with pytest.raises(ProviderError, match="^Search failed"):
        search.search("something else")


def test_the_endpoint_sends_one_page_per_line(sites):
    sites(deezer=[result("track", "پل", "گوگوش")])
    res = TestClient(main.app).get("/api/search/stream", params={"q": "پل"})
    lines = [json.loads(line) for line in res.text.splitlines()]
    assert lines[-1]["done"] and lines[-1]["results"][0]["dedup_key"] == "track:پل:گوگوش"

    sites(**{s: OSError("timed out") for s in ("deezer", "itunes", "soundcloud", "youtube")})
    res = TestClient(main.app).get("/api/search/stream", params={"q": "nothing"})
    assert json.loads(res.text)["error"].startswith("Search failed")


def test_store_memory_lru_respects_drop_and_expiry():
    from app import store

    store.put("lru-test", "k1", {"a": 1})
    assert store.get("lru-test", "k1", 60) == {"a": 1}
    assert store.get("lru-test", "k1", -1) is None
    store.drop("lru-test", "k1")
    assert store.get("lru-test", "k1", 60) is None
