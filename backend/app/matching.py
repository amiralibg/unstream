"""Is this upload the song that was asked for?

A search for a song returns the song, a live version, a sped-up edit, a dozen
covers and a thirty-second preview, in no useful order. Taking the first one is
how a download ended up as the wrong recording, and taking only the first is
how it failed when that one was locked. This scores every candidate, so the
caller can walk down the ones that fit and never has to accept one that does
not.

It leans towards refusing. A song reported as not found can be looked for
again; a stranger's cover saved under the artist's name is found out months
later, if at all.
"""

import re
import unicodedata

from .models import Track

# Words that name a different recording. An upload that uses one is out, unless
# the song that was asked for uses it too.
_VARIANTS = frozenset(
    """live remix rmx cover covers covered karaoke instrumental nightcore slowed reverb sped
    speed 8d acapella acappella acoustic bassboosted boosted demo reaction tutorial mashup
    medley teaser trailer preview snippet parody parodie tribute originally style rework flip
    bootleg soundfont piano guitar drum drums bass violin saxophone sax ukulele tyros yamaha
    midi backing tab tabs lesson lofi hardstyle techno dnb phonk trap amapiano jersey pitch
    pitched filtered rehearsal soundcheck lounge jimmy concert session sessions unplugged
    fanmade ai vocoder chipmunk chipmunks beat prod mixtape megamix nonstop interview documentary
    dance choreography major minor
    کاور ریمیکس زنده بیکلام کنسرت اجرای کارائوکه ریمکس
    커버 원곡 カバー""".split()
)
# Words an upload adds to a title without changing what it is.
_HARMLESS = frozenset(
    """official officiel video audio lyrics lyric music clip mv hd hq 4k uhd 1080p full song
    original remaster remastered version explicit clean the a an and feat ft featuring with by
    of in on to mp3 visualizer visualiser topic vevo records single album track radio
    stereo mono high quality www com new free download uploaded
    اهنگ موزیک ویدیو رسمی دانلود جدید""".split()
)
# Words a catalog adds to a title that an upload rarely repeats.
_CATALOG_NOISE = re.compile(
    r"\s*[\(\[][^)\]]*\b(?:feat|ft|with|remaster(?:ed)?|version|edit|mix|mono|stereo|from|deluxe|"
    r"bonus|explicit|original)\b[^)\]]*[\)\]]|\s+-\s+[^-]*\b(?:remaster(?:ed)?|version|edit|mono|"
    r"stereo)\b.*$|\s+(?:feat|ft)\.?\s.*$",
    re.IGNORECASE,
)
_BRACKETS = re.compile(r"[\(\[（【][^\)\]）】]*[\)\]）】]")
_FOLD = str.maketrans({"ي": "ی", "ى": "ی", "ك": "ک", "ة": "ه", "أ": "ا", "إ": "ا", "آ": "ا", "‌": " "})
_WORD = re.compile(r"\w+")
_NON_LATIN = re.compile(r"[^\W\d_a-z]")

# Anything closer than this is the same recording with different silence.
CLOSE_SECONDS = 8
# A radio edit or a music video's intro: allowed only when all names agree.
VIDEO_SECONDS = 30
# Title, artist and length all agree: as sure as metadata can make us.
STRONG = 4.0
# Below this something important disagrees.
_ENOUGH = 2.9


def words(text: str) -> list[str]:
    text = unicodedata.normalize("NFKD", text.translate(_FOLD).casefold())
    text = "".join(c for c in text if not unicodedata.combining(c))
    return _WORD.findall(text.replace("'", "").replace("’", ""))


_VARIANTS = _VARIANTS | {w for v in _VARIANTS for w in words(v)}
# A page that is about covers makes covers, whatever the title says.
_COVER_PAGES = frozenset({"tribute", "karaoke", "cover", "covers", "instrumental", "instrumentals"})


def variants(title: str) -> set[str]:
    """The words in a title that mark it as another recording."""
    return set(words(title)) & _VARIANTS


def _script_differs(a: list[str], b: list[str]) -> bool:
    """One title in Persian and the other in Latin letters can be the same
    song without sharing a word."""
    foreign = [bool(_NON_LATIN.search("".join(w))) for w in (a, b)]
    return foreign[0] != foreign[1]


# Persian and Arabic letters as the consonants people write them with in Latin.
# Vowels are left out on both sides, because no two people spell them alike:
# "گوگوش" and "Googoosh" both come down to "ggsh".
_LATIN = {
    **dict.fromkeys("تط", "t"), **dict.fromkeys("ثسص", "s"), **dict.fromkeys("ذزضظ", "z"),
    **dict.fromkeys("قغ", "gh"), **dict.fromkeys("حه", "h"), **dict.fromkeys("اوی عء", ""),
    "ب": "b", "پ": "p", "ج": "j", "چ": "ch", "خ": "kh", "د": "d", "ر": "r", "ژ": "zh", "ش": "sh",
    "ف": "f", "ک": "k", "گ": "g", "ل": "l", "م": "m", "ن": "n",
}


def _bones(parts: list[str]) -> str:
    text = "".join(_LATIN.get(c, c) for c in "".join(p + " " for p in parts))
    text = re.sub(r"[aeiouwvy\W_]", "", text.replace("q", "gh").replace("x", "ks"))
    # A final h is silent and half the time unwritten: Setare, Setareh.
    return re.sub(r"(.)\1+", r"\1", text).removesuffix("h")


def _sounds_like(wanted: list[str], got: list[str]) -> bool:
    """Whether a name appears in a title written in the other script."""
    a, b = _bones(wanted), _bones(got)
    return len(a) >= 2 and a in b


def _share(wanted: list[str], have: set[str]) -> float:
    return sum(w in have for w in wanted) / len(wanted) if wanted else 1.0


def _artist_in_glued(artist_words: list[str], glued: str) -> bool:
    """Match concatenated uploader/title handles like 'ArianaGrandeVevo' without
    letting short single-word names like 'Ebi' match inside 'Tayyebi'."""
    joined = "".join(artist_words)
    return (len(artist_words) > 1 or len(joined) >= 5) and joined in glued


def _is_bilingual_echo(word: str, target_words: list[list[str]], target_bones: list[str]) -> bool:
    """Whether `word` is simply the song's own title or artist written in the
    other script (e.g. 'Mohsen' / 'خدا' in a bilingual Persian+Latin title)."""
    wb = _bones([word])
    if len(wb) < 2:
        return False
    for orig, bones in zip(target_words, target_bones):
        if len(bones) >= 2 and _script_differs([word], orig) and (wb in bones or bones in wb):
            return True
    return False


def score(track: Track, title: str, uploader: str, seconds: float) -> float | None:
    """How well an upload fits, higher is better. None: this is not the song."""
    wanted = words(_CATALOG_NOISE.sub("", track.title)) or words(track.title)
    got, by = words(title), words(uploader)
    if not got:
        return None
    crossed = _script_differs(wanted, got)
    name = _share(wanted, set(got))
    if name == 1:
        crossed = False  # it says the title in the catalog's own script too
    if crossed and _sounds_like(wanted, got):
        name = max(name, 0.95)
    # "The Christmas Song (Merry Christmas to You)" is mostly posted without
    # its second half. A one-word title is too little to go on.
    short = words(_BRACKETS.sub(" ", track.title))
    if len(short) > 1:
        name = max(name, 0.9 * _share(short, set(got)))
    if name < (0.75 if len(wanted) > 2 else 0.9):
        return None

    # Any one of a song's artists is enough: uploads name the lead or the guest.
    everything = set(got) | set(by)
    glued = "".join(by) + "".join(got)
    by_set = set(by)
    by_glued = "".join(by)
    artists = [w for a in track.artists for part in re.split(r"[,&]| x ", a) if (w := words(part))]
    who = max(
        (1.0 if _artist_in_glued(a, glued) else _share(a, everything) for a in artists),
        default=1.0,
    )
    if who < 1 and any(_script_differs(a, got + by) or crossed for a in artists):
        who = max(who, max(0.95 * _sounds_like(a, got + by) for a in artists))
    own_page = any(_artist_in_glued(a, by_glued) or _share(a, by_set) == 1.0 for a in artists)
    if who < 0.6:
        return None

    known = set(words(track.title)) | set(words(track.album)) | {w for a in artists for w in a}
    if (set(got) & _VARIANTS) - known or (set(by) & _COVER_PAGES) - known:
        return None
    # A radio edit is the song. Anybody else's edit is a remix.
    if {"edit", "edits"} & (set(got) - known) and not {"radio", "single"} & set(got):
        return None
    total = 2 * name + who
    # Asked for the remix, offered the original: the reverse mistake.
    total -= 1.2 * len((set(words(track.title)) & _VARIANTS) - set(got))
    echo_targets = [wanted, *artists]
    echo_bones = [_bones(part) for part in echo_targets]
    strangers = {
        w
        for w in got
        if w not in known
        and w not in _HARMLESS
        and not w.isdigit()
        and not _is_bilingual_echo(w, echo_targets, echo_bones)
    }
    if not crossed:
        total -= min(1.6, 0.4 * len(strangers))
    if own_page:
        total += 0.6
    elif artists and not crossed:
        # "Song (Artist)" on someone else's page is how covers are labelled by
        # people too polite to write "cover".
        bare_words = words(_BRACKETS.sub(" ", title))
        bare = "".join(bare_words)
        bare_set = set(bare_words)
        if not any(
            _artist_in_glued(a, bare)
            or _share(a, bare_set) == 1.0
            or (_script_differs(a, bare_words) and _sounds_like(a, bare_words))
            for a in artists
        ):
            total -= 0.9

    want = track.duration_ms / 1000
    if want > 0 and not seconds:
        total -= 0.5
    elif want > 0:
        drift = abs(seconds - want)
        if drift <= CLOSE_SECONDS:
            total += 1.5 - max(0.0, drift - 1) * 0.2
        elif drift <= VIDEO_SECONDS and not crossed and name >= 0.9 and who == 1 and not strangers:
            total += 0.6 - drift / VIDEO_SECONDS
        else:
            return None
    return total if total >= _ENOUGH else None


def is_full_length(track: Track, seconds: float) -> bool:
    """Whether a file that came down is the whole song and not its preview.

    The last check before a download is called done. Services hand out a
    thirty-second clip under the song's own title, and the only thing that
    gives it away is how short the audio itself is.
    """
    want = track.duration_ms / 1000
    if want <= 0:
        return seconds > 31
    return seconds >= min(want * 0.75, want - 5) or want < 20
