"""Every test starts with empty caches of its own, never the developer's."""

import pytest

from app import media, sources, store, ytdlp


@pytest.fixture(autouse=True)
def _isolated_caches(monkeypatch, tmp_path_factory):
    root = tmp_path_factory.mktemp("caches")
    monkeypatch.setattr(store, "PATH", root / "cache.db")
    monkeypatch.setattr(store, "_db", None)
    monkeypatch.setattr(store, "_failed", False)
    monkeypatch.setattr(media, "CACHE_DIR", root / "songs")
    media._songs.clear()
    media._opening.clear()
    ytdlp.note_success()
    monkeypatch.setattr(ytdlp, "_probed", None)
    monkeypatch.setattr(ytdlp, "_playability", lambda: "OK")
    monkeypatch.setattr(sources, "on_audius", lambda track: [])
    yield
    ytdlp.note_success()
