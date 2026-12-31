"""Which cause a failed track reports.

A track that fails has usually failed several times, on several sites, for
several reasons. Reporting the last one verbatim tells the person to go fix a
song that was never the problem.
"""

import time

import pytest

from app import downloader, net, sources, ytdlp
from app.models import Track


def _track() -> Track:
    return Track(
        id="1",
        title="Harder, Better, Faster, Stronger",
        artists=["Daft Punk"],
        album="Discovery",
        duration_ms=226000,
        cover_url=None,
    )


def _fail_with(monkeypatch, errors: list[str]) -> list[str]:
    """Offer one upload per message, and fail each with its message."""
    tried: list[str] = []
    monkeypatch.setattr(downloader.shutil, "which", lambda _: "/usr/bin/ffmpeg")
    monkeypatch.setattr(downloader, "_ROUND_PAUSES", (0, 0, 0))
    monkeypatch.setattr(downloader, "_find_lyrics", lambda track: None)
    monkeypatch.setattr(
        downloader.sources,
        "candidates",
        lambda track, problems: iter(
            [sources.Candidate(f"https://example/{i}") for i in range(len(errors))]
        ),
    )

    def fake_download(url, *args, **kwargs):
        tried.append(url)
        raise RuntimeError(errors[int(url.rsplit("/", 1)[1])])

    monkeypatch.setattr(downloader, "download_audio", fake_download)
    return tried


def _failure(tmp_path) -> str:
    with pytest.raises(downloader.DownloadError) as exc:
        downloader.download_track(_track(), tmp_path, on_progress=lambda *_: None)
    return str(exc.value)


@pytest.mark.parametrize(
    "refusal",
    ["Sign in to confirm you’re not a bot. Use --cookies", "The page needs to be reloaded."],
)
def test_a_refusal_wins_over_what_other_sites_said(monkeypatch, tmp_path, refusal):
    _fail_with(
        monkeypatch,
        [f"ERROR: [youtube] x: {refusal}", "ERROR: [soundcloud] 1: This video is DRM protected"],
    )
    message = _failure(tmp_path)
    assert "not a bot" in message
    assert "YTDLP_COOKIEFILE" in message
    assert "DRM" not in message
    assert ytdlp.youtube_blocked()


def test_a_song_that_is_nowhere_says_so(monkeypatch, tmp_path):
    tried = _fail_with(monkeypatch, ["ERROR: [youtube] x: Video unavailable"] * 3)
    message = _failure(tmp_path)
    assert message.startswith("No full-length match")
    assert net.error_kind(message) == "not_found"
    assert len(tried) == 3  # one round: it will still be nowhere in ten seconds


def test_a_broken_connection_is_tried_again_and_reported_as_one(monkeypatch, tmp_path):
    tried = _fail_with(monkeypatch, ["<urlopen error timed out>", "Video unavailable"])
    message = _failure(tmp_path)
    assert net.error_kind(message) == "network"
    assert len(tried) == 6


def test_a_clip_is_thrown_away_and_the_next_upload_tried(monkeypatch, tmp_path):
    _fail_with(monkeypatch, ["", ""])
    lengths = {"https://example/0": 29.75, "https://example/1": 225.0}
    current = {}

    def fake_download(url, dest, *args, **kwargs):
        current["length"] = lengths[url]
        path = dest.with_name(dest.name + ".m4a")
        path.write_bytes(b"audio")
        return path

    monkeypatch.setattr(downloader, "download_audio", fake_download)
    monkeypatch.setattr(downloader, "_audio_seconds", lambda path: current["length"])
    used = []
    path = downloader.download_track(
        _track(), tmp_path, on_progress=lambda *_: None, on_source=lambda url, n: used.append(url)
    )
    assert path.exists()
    assert used == ["https://example/0", "https://example/1"]


def test_slow_lyrics_do_not_hold_up_a_finished_song(monkeypatch, tmp_path):
    _fail_with(monkeypatch, [""])
    monkeypatch.setattr(downloader, "_LYRICS_PATIENCE", 0.05)
    monkeypatch.setattr(downloader, "_find_lyrics", lambda track: time.sleep(1))

    def fake_download(url, dest, *args, **kwargs):
        path = dest.with_name(dest.name + ".m4a")
        path.write_bytes(b"audio")
        return path

    monkeypatch.setattr(downloader, "download_audio", fake_download)
    started = time.monotonic()
    downloader.download_track(_track(), tmp_path, on_progress=lambda *_: None)
    assert time.monotonic() - started < 0.8
