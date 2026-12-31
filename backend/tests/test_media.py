"""Songs that arrive in pieces."""

import threading

import pytest

from app import media, net

TEXT = """#EXTM3U
#EXT-X-TARGETDURATION:10
#EXT-X-MAP:URI="init.mp4?sig=1"
#EXTINF:10.0,
1.m4s
#EXTINF:4.5,
https://other.example/2.m4s
#EXT-X-ENDLIST
"""
BASE = "https://cdn.example/song/list.m3u8"


def playlist():
    return media.parse_playlist(TEXT, BASE, "m4a")


def test_a_playlist_is_read_with_its_init_segment():
    got = playlist()
    assert got.parts == (
        "https://cdn.example/song/init.mp4?sig=1",
        "https://cdn.example/song/1.m4s",
        "https://other.example/2.m4s",
    )
    assert got.seconds == (0.0, 10.0, 4.5)


def test_an_encrypted_playlist_is_refused():
    locked = TEXT.replace("#EXTINF:10.0,", '#EXT-X-KEY:METHOD=SAMPLE-AES,URI="skd://x"\n#EXTINF:10.0,')
    with pytest.raises(media.MediaError, match="DRM"):
        media.parse_playlist(locked, BASE, "m4a")


def test_a_piece_is_playable_before_the_rest_arrives(monkeypatch, tmp_path):
    rest = threading.Event()

    def fetch(url, *args, **kwargs):
        if "2.m4s" in url:
            rest.wait(5)
        return url.rsplit("/", 1)[1].encode()

    monkeypatch.setattr(net, "fetch_steady", fetch)
    song = media.open_song("page", playlist)
    assert song.part(1, timeout=2) == b"1.m4s"
    assert not song.done
    rest.set()

    seen = []
    out = song.write_to(tmp_path / "song.bin", seen.append)
    assert out.read_bytes() == b"init.mp4?sig=11.m4s2.m4s"
    assert seen[-1] == 1


def test_a_finished_song_survives_a_restart(monkeypatch, tmp_path):
    monkeypatch.setattr(net, "fetch_steady", lambda url, *a, **k: url[-5:].encode())
    first = media.open_song("page", playlist)
    first.write_to(tmp_path / "a")
    for _ in range(100):
        if first._file:
            break
        threading.Event().wait(0.02)

    media._songs.clear()
    monkeypatch.setattr(net, "fetch_steady", lambda *a, **k: pytest.fail("asked the network"))
    again = media.by_id(media.song_id("page"))
    assert again.part(2) == b"2.m4s"
    assert media.open_song("page", lambda: pytest.fail("looked it up again")) is again


def test_a_failed_song_is_not_kept(monkeypatch):
    def broken(*args, **kwargs):
        raise OSError("connection reset")

    monkeypatch.setattr(net, "fetch_steady", broken)
    song = media.open_song("page", playlist)
    with pytest.raises(media.MediaError, match="Could not reach"):
        song.part(1)
    monkeypatch.setattr(net, "fetch_steady", lambda *a, **k: b"x")
    assert media.open_song("page", playlist).part(1) == b"x"
