"""Discovery only uses catalog metadata and the local library."""

import pytest
from starlette.testclient import TestClient

from app import deezer, discovery, jobs, main
from app.models import ProviderError
from tests.test_library import _wav


@pytest.fixture
def api(monkeypatch, tmp_path):
    monkeypatch.setenv("UNSTREAM_DESKTOP", "1")
    monkeypatch.setattr(jobs, "DOWNLOADS_DIR", tmp_path)
    calls = []
    pages = {}

    def get(path, **params):
        calls.append(path)
        items = pages.get(params.get("q", path), [])
        if isinstance(items, Exception):
            raise items
        return {"data": items}

    monkeypatch.setattr(deezer, "_get", get)
    return TestClient(main.app), pages, calls


def test_related_candidates_and_library_match(api, tmp_path):
    client, pages, calls = api
    _wav(tmp_path / "Related - Bloom.wav", title="Bloom", artist="Related")
    pages["Seed"] = [{"id": 70, "name": "Seed Tribute"}, {"id": 1, "name": "SEED"}]
    pages["/artist/1/related"] = [{"id": 2, "name": "Related"}, {"id": 3, "name": "Offline"}]
    pages["/genre"] = [{"id": 8, "name": "Rock"}]
    album = {"id": 20, "title": "Garden", "record_type": "album", "genre_id": 8, "release_date": "2024-03-12"}
    pages["/artist/2/albums"] = [
        album, album, album | {"title": "Single", "record_type": "single"},
        album | {"title": "Future", "release_date": "2999-12-31"},
    ]
    song = {"id": 10, "title": "Bloom", "artist": {"id": 2, "name": "Related"}, "duration": 220}
    pages["/artist/2/top"] = [song, song]
    pages["/artist/3/albums"] = ProviderError("unavailable")
    response = client.post("/api/discover", json={"artists": [" Seed ", "Seed"]})
    assert response.status_code == 200
    assert calls.count("/search/artist") == 1
    assert "/artist/70/related" not in calls
    album, = response.json()["albums"]
    assert album == {
        "id": "20", "title": "Garden", "artist": "Related", "cover_url": None,
        "genre": "Rock", "release_date": "2024-03-12",
        "url": "https://www.deezer.com/album/20", "seed": "Seed",
    }
    track, = response.json()["tracks"]
    assert track["file_id"] and track["seed"] == "Seed"
    assert track["duration_ms"] == 220000 and track["source_url"] is None
    assert track["url"] == "https://www.deezer.com/track/10"


def test_missing_relatives_and_unmatched_artist(api):
    client, pages, _ = api
    pages["A"] = [{"id": 1, "name": "Another"}]
    assert client.post("/api/discover", json={"artists": ["A"]}).json() == {"albums": [], "tracks": []}
    pages["A"] = [{"id": 1, "name": "A"}]
    pages["/artist/1/related"] = ProviderError("no data")
    pages["/artist/1/albums"] = [{"id": 2, "title": "Album", "record_type": "album"}]
    result = client.post("/api/discover", json={"artists": ["A"]}).json()
    assert result["albums"][0]["artist"] == "A" and result["albums"][0]["genre"] is None


def test_fair_and_bounded(api):
    client, pages, calls = api
    for i in range(1, 5):
        pages[str(i)] = [{"id": i, "name": str(i)}]
        pages[f"/artist/{i}/related"] = [{"id": i * 100 + j, "name": str(j)} for j in range(8)]
    client.post("/api/discover", json={"artists": ["1", "2", "3", "4"]})
    assert len(calls) == 25
    for i in range(1, 5):
        assert f"/artist/{i}01/albums" in calls
        assert f"/artist/{i}02/albums" not in calls


def test_validation_and_failures(api, monkeypatch):
    client, pages, calls = api
    for artists in [[], [" "], ["x" * 161], ["a"] * 5]:
        assert client.post("/api/discover", json={"artists": artists}).status_code == 422
    monkeypatch.delenv("UNSTREAM_DESKTOP")
    assert client.post("/api/discover", json={"artists": ["A"]}).status_code == 404
    assert not calls
    monkeypatch.setenv("UNSTREAM_DESKTOP", "1")
    pages["A"] = ProviderError("outage")
    assert client.post("/api/discover", json={"artists": ["A"]}).status_code == 502
    monkeypatch.setattr(discovery, "TIMEOUT", 0)
    assert client.post("/api/discover", json={"artists": ["A"]}).status_code == 502
    assert calls == ["/search/artist"]
