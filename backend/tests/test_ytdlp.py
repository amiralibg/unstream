"""Unit tests for pooled YouTube Innertube search, probe, and direct audio extraction."""

import json

import pytest

from app import downloader, net, stream, ytdlp


@pytest.fixture(autouse=True)
def _reset_visitor():
    ytdlp._visitor_cached = None
    yield
    ytdlp._visitor_cached = None


def test_video_id_of_handles_all_youtube_url_shapes():
    assert ytdlp.video_id_of("https://www.youtube.com/watch?v=fHI8X4OXluQ") == "fHI8X4OXluQ"
    assert ytdlp.video_id_of("https://music.youtube.com/watch?list=RD1&v=CCHdMIEGaaM") == "CCHdMIEGaaM"
    assert ytdlp.video_id_of("https://youtu.be/XFkzRNyygfk?si=abc") == "XFkzRNyygfk"
    assert ytdlp.video_id_of("https://www.youtube.com/shorts/abcdefghijk") == "abcdefghijk"
    assert ytdlp.video_id_of("abcdefghijk") == "abcdefghijk"
    assert ytdlp.video_id_of("https://soundcloud.com/a/b") is None


def test_visitor_data_is_cached_per_proxy_generation(monkeypatch):
    calls = []

    def fake_steady(url, **kwargs):
        calls.append(url)
        return json.dumps({"responseContext": {"visitorData": f"VIS-{len(calls)}"}}).encode()

    monkeypatch.setattr(net, "fetch_steady", fake_steady)
    assert ytdlp._visitor_data() == "VIS-1"
    assert ytdlp._visitor_data() == "VIS-1"
    assert len(calls) == 1

    monkeypatch.setattr(net, "_proxy_gen", net._proxy_gen + 1)
    assert ytdlp._visitor_data() == "VIS-2"
    assert len(calls) == 2


def test_innertube_search_parses_video_renderers(monkeypatch):
    payload = {
        "contents": {
            "twoColumnSearchResultsRenderer": {
                "primaryContents": {
                    "sectionListRenderer": {
                        "contents": [
                            {
                                "itemSectionRenderer": {
                                    "contents": [
                                        {
                                            "videoRenderer": {
                                                "videoId": "fHI8X4OXluQ",
                                                "title": {"runs": [{"text": "The Weeknd - Blinding Lights"}]},
                                                "ownerText": {"runs": [{"text": "The Weeknd"}]},
                                                "lengthText": {"simpleText": "3:24"},
                                                "thumbnail": {"thumbnails": [{"url": "https://i.ytimg.com/a.jpg", "width": 320}]},
                                            }
                                        },
                                        {
                                            # Live stream (no lengthText) is skipped
                                            "videoRenderer": {
                                                "videoId": "live1234567",
                                                "title": {"runs": [{"text": "Live Radio"}]},
                                                "ownerText": {"runs": [{"text": "Radio"}]},
                                            }
                                        },
                                    ]
                                }
                            }
                        ]
                    }
                }
            }
        }
    }
    monkeypatch.setattr(net, "fetch_steady", lambda url, **kw: json.dumps(payload).encode())
    entries = ytdlp.search_entries("The Weeknd Blinding Lights", limit=8)
    assert len(entries) == 1
    assert entries[0]["id"] == "fHI8X4OXluQ"
    assert entries[0]["duration"] == 204.0
    assert entries[0]["uploader"] == "The Weeknd"

    results = ytdlp.search_youtube("The Weeknd Blinding Lights", page=0)
    assert len(results) == 1
    assert results[0].name == "Blinding Lights"
    assert results[0].subtitle == "The Weeknd"
    assert results[0].duration_ms == 204000


def test_youtube_direct_audio_picks_highest_bitrate_m4a(monkeypatch):
    def fake_steady(url, **kw):
        if "visitor_id" in url:
            return json.dumps({"responseContext": {"visitorData": "V1"}}).encode()
        return json.dumps(
            {
                "playabilityStatus": {"status": "OK"},
                "streamingData": {
                    "adaptiveFormats": [
                        {"itag": 139, "mimeType": 'audio/mp4; codecs="mp4a.40.5"', "bitrate": 49000, "contentLength": "1000", "url": "https://cdn/139"},
                        {"itag": 140, "mimeType": 'audio/mp4; codecs="mp4a.40.2"', "bitrate": 130000, "contentLength": "3000", "approxDurationMs": "203000", "url": "https://cdn/140"},
                        {"itag": 251, "mimeType": 'audio/webm; codecs="opus"', "bitrate": 145000, "contentLength": "3200", "url": "https://cdn/251"},
                    ]
                },
            }
        ).encode()

    monkeypatch.setattr(net, "fetch_steady", fake_steady)
    got = ytdlp.youtube_direct_audio("https://www.youtube.com/watch?v=fHI8X4OXluQ")
    assert got is not None
    assert got["url"] == "https://cdn/140"
    assert got["ext"] == "m4a"
    assert got["content_length"] == 3000
    assert got["duration_s"] == 203.0


def test_youtube_direct_audio_notes_refusal_on_login_required(monkeypatch):
    def fake_steady(url, **kw):
        if "visitor_id" in url:
            return json.dumps({"responseContext": {"visitorData": "V1"}}).encode()
        return json.dumps(
            {"playabilityStatus": {"status": "LOGIN_REQUIRED", "reason": "Sign in to confirm you're not a bot"}}
        ).encode()

    monkeypatch.setattr(net, "fetch_steady", fake_steady)
    with pytest.raises(PermissionError, match="not a bot"):
        ytdlp.youtube_direct_audio("https://www.youtube.com/watch?v=fHI8X4OXluQ")
    assert ytdlp.youtube_blocked()


def test_download_ranged_assembles_chunks_and_supports_cancel(monkeypatch, tmp_path):
    payload = b"0123456789" * 100
    monkeypatch.setattr(downloader, "_RANGE_CHUNK_BYTES", 250)

    def fake_fetch(url, headers=None, **kw):
        rng = (headers or {}).get("Range", "")
        a, b = (int(x) for x in rng.removeprefix("bytes=").split("-"))
        return payload[a : b + 1]

    monkeypatch.setattr(net, "fetch_steady", fake_fetch)
    progress = []
    out = downloader._download_ranged(
        "https://cdn/audio", {"User-Agent": "ua"}, len(payload), tmp_path / "song.m4a", progress.append, None
    )
    assert out.read_bytes() == payload
    assert progress[-1] == 1.0

    with pytest.raises(downloader.Cancelled):
        downloader._download_ranged(
            "https://cdn/audio", {"User-Agent": "ua"}, len(payload), tmp_path / "c.m4a", None, lambda: True
        )


def test_stream_extract_uses_direct_audio_for_youtube(monkeypatch):
    monkeypatch.setattr(
        ytdlp,
        "youtube_direct_audio",
        lambda url: {"url": "https://rr1.googlevideo.com/videoplayback?expire=9999999999", "headers": {"User-Agent": "ua"}, "ext": "m4a", "content_length": 1000, "duration_s": 200.0},
    )
    src = stream._extract("https://www.youtube.com/watch?v=fHI8X4OXluQ")
    assert src.url.startswith("https://rr1.googlevideo.com/")
    assert src.ext == "m4a"
