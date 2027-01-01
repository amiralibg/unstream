"""Which uploads count as the song. The titles are real search results."""

import pytest

from app import matching
from app.models import Track


def track(artist: str, title: str, seconds: float, album: str = "") -> Track:
    return Track("1", title, [artist], album, int(seconds * 1000), None)


COLDPLAY = track("Coldplay", "Christmas Lights", 242)


@pytest.mark.parametrize(
    ("song", "title", "uploader", "seconds"),
    [
        (COLDPLAY, "Coldplay - Christmas Lights", "someone", 243),
        (COLDPLAY, "Christmas Lights", "Coldplay", 242),
        (track("Mariah Carey", "All I Want for Christmas Is You", 241),
         "Mariah Carey - All I Want For Christmas Is You (Lyrics)", "Planet Lyrics", 239),
        (track("Chris Rea", "Driving Home for Christmas (2019 Remaster)", 241),
         "Chris Rea - Driving Home For Christmas", "Saber Sarlak", 241),
        (track("Ariana Grande", "Santa Tell Me", 204), "Santa Tell Me", "ArianaGrandeVevo", 204),
        # The same song, its title in the other script.
        (track("Ebi", "Setareh", 254), "ابی - ستاره", "Ebi", 254),
        (track("ابی", "ستاره", 254), "ابی - ستاره‌", "music", 255),
        (track("Googoosh", "Pol", 247), "گوگوش - پل", "موزیک ایرانی", 248),
        (track("محسن چاوشی", "سنگ صبور", 260), "Mohsen Chavoshi - Sange Saboor", "x", 261),
        # Arabic and Persian code points for the same letters.
        (track("گوگوش", "کوه", 200), "گوگوش - كوه", "x", 201),
        # Asked for the live one, offered the live one.
        (track("Nirvana", "About a Girl (Live)", 217), "Nirvana - About A Girl (Live)", "x", 217),
        # A music video runs longer than the album cut.
        (track("Wham!", "Last Christmas", 264), "Wham! - Last Christmas (Official Video)", "x", 278),
    ],
)
def test_the_song_is_recognised(song, title, uploader, seconds):
    assert matching.score(song, title, uploader, seconds) is not None


@pytest.mark.parametrize(
    ("song", "title", "uploader", "seconds"),
    [
        (COLDPLAY, "Christmas Lights | Coldplay cover (2018)", "Science Project", 245),
        (COLDPLAY, "Coldplay - Christmas Lights (Touhou Soundfont Style)", "Mike S.", 246),
        (COLDPLAY, "Christmas Lights - Coldplay (Live)", "Kevin", 248),
        (COLDPLAY, "Christmas Lights in the Style of Coldplay", "Alexandru", 247),
        (track("Ariana Grande", "Santa Tell Me", 204),
         "Santa Tell Me - (Originally By Ariana Grande)", "Adriana Vitale", 204),
        (track("Michael Bublé", "Holly Jolly Christmas", 119),
         "하디 HADI - Holly Jolly Christmas (원곡 Michael Bublé)", "ON", 119),
        (track("Michael Bublé", "Holly Jolly Christmas", 119),
         "Holly Jolly Christmas", "The Michael Buble Tribute Show", 121),
        (track("Hans Zimmer", "Time", 275), "Hans Zimmer - Time (Tinlicker Edit)", "x", 275),
        # The right name, nobody saying whose it is.
        (track("Frank Sinatra", "Let It Snow", 155), "Let It Snow", "Willow Jazz", 147),
        # The right artist, another song.
        (track("Kylie Minogue", "Santa Baby", 201), "Kylie Minogue - Vegas Baby", "x", 201),
        # A thirty-second preview and an hour-long mix.
        (COLDPLAY, "Coldplay - Christmas Lights", "x", 30),
        (COLDPLAY, "Coldplay - Christmas Lights", "x", 3600),
        # Another script and the right length, but nothing that sounds like it.
        (track("Kourosh Yaghmaei", "Gole Yakh", 306), "संगीत सामना | हवा हवा", "x", 306),
        (track("Ebi", "Setareh", 254), "ابی - خلیج فارس", "x", 254),
        (track("Bing Crosby", "White Christmas", 183), "Snow report for Tuesday", "News", 183),
        # A short artist name must not match as a substring of another person's surname.
        (track("Ebi", "Pooste Shir", 191), "01 Pooste Shir", "Soroush Tayyebi", 184),
    ],
)
def test_everything_else_is_refused(song, title, uploader, seconds):
    assert matching.score(song, title, uploader, seconds) is None


def test_bilingual_official_upload_beats_stranger_duet():
    song = track("محسن چاوشی", "Be Khoda", 247)
    official = matching.score(song, "Mohsen Chavoshi - Be khoda | محسن چاوشی - به خدا", "Mohsen Chavoshi", 247)
    duet = matching.score(song, "Hayedeh & Mohsen Chavoshi - Bekhoda هایده و محسن چاوشی", "Iranian Music", 243)
    assert official is not None
    assert duet is None or official > duet


def test_the_artists_own_page_beats_a_fan_upload():
    own = matching.score(COLDPLAY, "Christmas Lights", "Coldplay", 242)
    fan = matching.score(COLDPLAY, "Coldplay - Christmas Lights", "x", 246)
    assert own > fan
    assert own >= matching.STRONG


@pytest.mark.parametrize(
    ("wanted", "got", "whole"),
    [(242, 241, True), (242, 29.75, False), (0, 29.75, False), (0, 180, True), (200, 170, True), (18, 9, True)],
)
def test_a_preview_is_not_a_download(wanted, got, whole):
    assert matching.is_full_length(track("a", "b", wanted), got) is whole
