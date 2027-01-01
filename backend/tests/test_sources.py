"""Which uploads get tried, in what order, and when YouTube is left alone."""

from app import matching, sources, ytdlp
from app.models import Track


def _track(**extra):
    return Track("1", "Party", ["ZEDBAZI"], "", 200_000, None, **extra)


def _sites(monkeypatch, youtube=(), soundcloud=()):
    asked = []

    def yt(track):
        asked.append("youtube")
        return [sources.Candidate(u, 4) for u in youtube]

    def rest(track):
        asked.append("soundcloud")
        return [sources.Candidate(u, 4) for u in soundcloud]

    monkeypatch.setattr(sources, "on_youtube", yt)
    monkeypatch.setattr(sources, "on_soundcloud", rest)
    return asked


YT = "https://www.youtube.com/watch?v=abcdefghijk"


def test_later_sources_are_not_asked_until_needed(monkeypatch):
    asked = _sites(monkeypatch, [YT], ["https://soundcloud.com/a/b"])
    found = sources.candidates(_track(), [])
    assert next(found).url == YT
    assert asked == ["youtube"]
    assert next(found).url == "https://soundcloud.com/a/b"


def test_a_refusal_rests_youtube_for_every_song_after_it(monkeypatch):
    asked = _sites(monkeypatch, [YT, YT + "2"], ["https://soundcloud.com/a/b"])
    found = sources.candidates(_track(), [])
    next(found)
    ytdlp.note_refusal()
    # The rest of this song's YouTube uploads would get the same answer...
    assert next(found).url == "https://soundcloud.com/a/b"
    # ...and the next song does not ask at all.
    asked.clear()
    assert [c.url for c in sources.candidates(_track(), [])] == ["https://soundcloud.com/a/b"]
    assert asked == ["soundcloud"]


def test_a_new_proxy_or_new_cookies_end_the_rest(monkeypatch):
    ytdlp.note_refusal()
    assert ytdlp.youtube_blocked()
    monkeypatch.setattr(ytdlp.net, "_proxy_gen", ytdlp.net._proxy_gen + 1)
    assert not ytdlp.youtube_blocked()

    ytdlp.note_refusal()
    monkeypatch.setattr(ytdlp, "_cookies_from_browser", None)
    ytdlp.set_cookies_from_browser("firefox")
    assert not ytdlp.youtube_blocked()


def test_a_song_found_before_is_not_searched_for_again(monkeypatch):
    asked = _sites(monkeypatch, [], [])
    sources.remember(_track(), YT)
    assert next(sources.candidates(_track(), [])).url == YT
    assert asked == []


def test_a_source_that_is_down_does_not_hide_the_next(monkeypatch):
    _sites(monkeypatch, [], ["https://soundcloud.com/a/b"])

    def down(track):
        raise OSError("timed out")

    monkeypatch.setattr(sources, "on_youtube", down)
    problems = []
    assert [c.url for c in sources.candidates(_track(), problems)] == ["https://soundcloud.com/a/b"]
    assert "timed out" in str(problems[0])


def test_soundcloud_is_asked_plainly_first(monkeypatch):
    """A remaster note in the query pushes the song itself off the page."""
    asked = []

    def uploads(query):
        asked.append(query)
        close, exact = (
            type("U", (), {"url": u, "title": "ZEDBAZI - Party", "uploader": "x", "seconds": s})()
            for u, s in (("close", 206), ("exact", 200))
        )
        return [close, exact]

    monkeypatch.setattr(sources.soundcloud, "uploads", uploads)
    song = Track("1", "Party (2019 Remaster)", ["ZEDBAZI", "Someone"], "", 200_000, None)
    found = sources.on_soundcloud(song)
    assert asked == ["ZEDBAZI Party"]
    assert [c.url for c in found] == ["exact", "close"]
    assert found[0].score >= matching.STRONG


REFUSED = "LOGIN_REQUIRED Sign in to confirm you're not a bot"


def test_youtube_is_probed_once_before_it_is_searched(monkeypatch):
    asked = _sites(monkeypatch, [YT], ["https://soundcloud.com/a/b"])
    probes = []
    monkeypatch.setattr(ytdlp, "_playability", lambda: probes.append(1) or REFUSED)
    for _ in range(3):
        assert [c.url for c in sources.candidates(_track(), [])] == ["https://soundcloud.com/a/b"]
    assert "youtube" not in asked and len(probes) == 1


def test_a_probe_that_gets_no_answer_does_not_count_as_a_refusal(monkeypatch):
    asked = _sites(monkeypatch, [YT])

    def offline():
        raise OSError("timed out")

    monkeypatch.setattr(ytdlp, "_playability", offline)
    list(sources.candidates(_track(), []))
    assert "youtube" in asked


def test_the_connection_test_is_red_when_youtube_answers_but_will_not_play(monkeypatch):
    from app import net

    monkeypatch.setattr(ytdlp, "_playability", lambda: REFUSED)
    row = net._check_one("youtube", net._youtube_plays)
    assert not row["ok"] and row["error"] == "bot_check"


def test_a_token_provider_is_not_judged_by_a_bare_request(monkeypatch):
    asked = _sites(monkeypatch, [YT])
    monkeypatch.setattr(ytdlp, "POT_PROVIDER_URL", "http://provider:4416")
    monkeypatch.setattr(ytdlp, "_playability", lambda: REFUSED)
    list(sources.candidates(_track(), []))
    assert "youtube" in asked


def test_audius_fallback_only_runs_when_youtube_and_soundcloud_find_nothing(monkeypatch):
    asked = _sites(monkeypatch, [], ["https://soundcloud.com/a/b"])
    audius_calls = []

    def fake_audius(track):
        audius_calls.append(track.title)
        return [sources.Candidate("https://api.audius.co/v1/tracks/abc/stream", 4.2)]

    monkeypatch.setattr(sources, "on_audius", fake_audius)
    ytdlp.note_refusal()
    # SoundCloud found a match -> Audius is never asked.
    assert [c.url for c in sources.candidates(_track(), [])] == ["https://soundcloud.com/a/b"]
    assert audius_calls == []

    # SoundCloud found nothing -> Audius rescues the song.
    _sites(monkeypatch, [], [])
    monkeypatch.setattr(sources, "on_audius", fake_audius)
    assert [c.url for c in sources.candidates(_track(), [])] == ["https://api.audius.co/v1/tracks/abc/stream"]
    assert audius_calls == ["Party"]


def test_audius_upload_parsing_skips_gated_tracks(monkeypatch):
    import json
    from app import audius, net

    payload = {
        "data": [
            {"id": "gated1", "title": "Song", "user": {"name": "A"}, "duration": 200, "is_streamable": True, "is_stream_gated": True},
            {"id": "ok1", "title": "ZEDBAZI - Party", "user": {"name": "Fan"}, "duration": 200, "is_streamable": True, "stream": {"url": "https://node.example/stream"}},
        ]
    }
    monkeypatch.setattr(net, "fetch_steady", lambda url, **kw: json.dumps(payload).encode())
    ups = audius.uploads("ZEDBAZI Party")
    assert len(ups) == 1
    assert ups[0].url == "https://api.audius.co/v1/tracks/ok1/stream"
    assert ups[0].stream_url == "https://node.example/stream"


def test_sources_at_reuses_media_cache_without_network(monkeypatch):
    from app import media, soundcloud

    url = "https://soundcloud.com/a/cached-song"
    song = media.Song(url, media.Playlist(("p0", "p1"), (0.0, 10.0), "m4a"), start=False)
    song._data = {0: b"a", 1: b"b"}
    song._sizes = {0: 1, 1: 1}
    media._songs[song.id] = song
    monkeypatch.setattr(soundcloud, "upload_at", lambda u: (_ for _ in ()).throw(AssertionError("hit network")))
    cand = sources.at(url)
    assert cand.open() is song


def test_audius_candidate_urls_include_mirrors_and_fallback():
    from app import audius

    up = audius.Upload(
        url="https://api.audius.co/v1/tracks/abc/stream",
        track_id="abc",
        title="Song",
        uploader="Artist",
        seconds=200.0,
        stream_url="https://bad.node/tracks/cidstream/xyz?sig=1",
        mirrors=("https://good.node", "https://bad.node"),
    )
    urls = audius._candidate_urls(up)
    assert urls == [
        "https://bad.node/tracks/cidstream/xyz?sig=1",
        "https://good.node/tracks/cidstream/xyz?sig=1",
        "https://api.audius.co/v1/tracks/abc/stream?app_name=unstream",
    ]
