# How Unstream is built, and why

The decisions in here are load-bearing: things that look like mistakes until you know the reason, and things that will quietly break if changed without one. The [README](../README.md) covers what the project does and how to run it.

- [The shape of it](#the-shape-of-it)
- [Farsi first, with a language layer](#farsi-only)
- [Colour: two palettes, two modes](#colour)
- [One self-hosted typeface per script](#typeface)
- [Which digits a number gets](#digits)
- [Analytics, recorded server-side](#analytics)
- [Run it yourself](#self-hosting)

## The shape of it

```
frontend (Vite + React + Tailwind)  ──proxy /api──▶  backend (FastAPI)
                                                      ├─ embed.py       Spotify URL → metadata
                                                      ├─ deezer.py      search, artists, Deezer URLs
                                                      ├─ itunes.py      search, Apple Music URLs
                                                      ├─ soundcloud.py  search + SoundCloud URLs
                                                      ├─ ytdlp.py       YouTube/SoundCloud URLs + search
                                                      ├─ lyrics.py      lyrics, 3 sources, cached in SQLite
                                                      ├─ downloader.py  find audio → encode → tags
                                                      ├─ jobs.py        thread pool + progress + sweeper
                                                      ├─ limits.py      per-caller budgets
                                                      └─ analytics.py   SQLite counters + /admin
```

nginx in the frontend container serves the built app **and** proxies `/api` to the backend over the internal network. Same origin, so there is no CORS layer and no second domain.

Every metadata provider is public and keyless — no account, no API key, nothing that can be revoked or start charging per call. That constraint is why there is no Spotify Web API integration: since 2025 it requires the app owner to hold an active Premium subscription. Spotify links are read from the public embed pages instead.

Lyrics follow the same rule. They come from **LRCLIB** (lrclib.net) first — a keyless catalog with plain text plus time-synced LRC — falling back to **Genius** when LRCLIB misses. The two-source split exists because LRCLIB keys Persian songs by romanized titles, so a catalog that hands the app Persian script can never match them; Genius's internal search API answers Persian queries and its song pages carry the lyrics. LRCLIB answers almost all English songs and Genius never hears about them. Genius is page-scraping, so it is the fragile member: if it starts answering 403s or changing its markup, the feature degrades to LRCLIB coverage — which is the same "a keyless source can rot" trade the rest of the app already makes with YouTube. Synced lyrics are fetched and cached but _not rendered_ in v1 — the UI shows plain text. They are stored now so a karaoke-style view later is a frontend change only.

**Genius is currently answering 403 to everything** — internal API, public search and song pages alike, on every header shape tried. That is the predicted rot above, arrived. While it lasts, a Persian-script title has no source that can read it, and the coverage work below exists to route around that rather than wait.

It is kept rather than deleted because the block is very likely per-address: this project ships to be self-hosted, and `docs/DESIGN.md` already documents the same asymmetry for YouTube. Genius may answer fine from someone else's machine, and it is the only source that can read Persian script at all — so the fix is to stop _paying_ for a blocked source, not to remove it.

### Resting a source that is refusing us

A source that has failed `BREAKER_THRESHOLD` times in a row is skipped for `BREAKER_COOLDOWN`, then allowed one request through to see whether it is back. No restart, no configuration, no flag to remember to unset.

This is worth real money. Measured on a Persian album, per track:

|                      | before | after                          |
| -------------------- | ------ | ------------------------------ |
| first few tracks     | ~9.0 s | ~9.0 s (tripping the breakers) |
| every track after    | ~9.0 s | **~1.9 s**                     |
| downloading it again | ~9.0 s | **~0 s** (cached)              |

Two sources are being rested there, not one. Genius's 403 takes ~1.7 s to come back — a Cloudflare block page is not a fast refusal — and **lyrics.ovh does not answer Persian queries at all, it times out at the full `REQUEST_TIMEOUT`**, which made it the more expensive of the two. `lyrics.ovh` is now skipped outright when artist or title contains Arabic/Persian script (and pure Arabic/Persian-script titles skip LRCLIB too, since LRCLIB only indexes romanized titles), so Persian tracks stop stalling downloads or tripping `lyrics.ovh`'s breaker for English tracks. What is left is LRCLIB, which is the source doing real work.

Skipping a rested source still yields `unavailable`, never `absent`: a source we declined to ask might have had the song.

The outage cache is what makes the re-download free, and it is the reason `fetch` takes `force`. An outage is remembered for `UNAVAILABLE_TTL_MINUTES` so an album pays one lookup rather than one per track — but a person who has just been told "couldn't reach the sources" and presses retry is exactly the caller that cache must not apply to, or the button is a decoration. `refresh=1` on the endpoint sets it, and it also clears the breakers. It bypasses **only** a cached outage: a hit and a real miss are both real answers and are served from cache regardless.

A third source, **lyrics.ovh**, sits behind both. It is keyless like the others but is the only one whose answer cannot be _checked_: no duration, no album, no synced text — an artist/title pair in, a blob out. So it is last, it is refused below `MIN_PLAUSIBLE_CHARS` (its short answers are near-always truncated junk), and the sheet names its source in the footer. A wrong lyric from it is embedded permanently in a file, which is why it is ordered behind the two that can be verified rather than merged in with them.

### Telling "no lyrics" apart from "couldn't ask"

`fetch` returns `None` when the sources answered and none has the song; it raises `LyricsUnavailable` when they did not answer. The API turns that into `status: found | absent | unavailable`, and the UI gives `unavailable` its own copy and a retry.

These were one value until it was measured. With Genius blocked, every Persian lookup reported "this song has no lyrics" — in the sheet _and_ in the `lyrics_view` analytics event. The numbers that should have revealed the outage were the numbers concealing it, so a total source failure was indistinguishable from a catalog gap. **Do not collapse these two again.** `lyrics_embed` records the same three outcomes from the download path, which is where most lookups actually happen — an album asks once per track, while the sheet is opened one song at a time.

### Matching, and what does not work

LRCLIB is asked up to `MAX_VARIANTS` ways, because our own providers hand back several shapes of the same song: decorations to strip (`Levitating (feat. DaBaby)`), a joined artist list to reduce to its first credit, and mixed-script fields — iTunes returns `"Gole Yakh  گل یخ"` as one string. Where the artist is Persian script and the title is Latin (Deezer does this), the artist is dropped and the title searched alone — the only variant that can return a different artist's song of the same name, which is why it requires a duration to verify against and is skipped without one.

**Transliteration was tried and rejected.** It looks like the obvious fix for Persian coverage and it does not work: LRCLIB's search is exact, not fuzzy. Its own `Gole Yakh` returns zero results for `Gol Yakh`, and `Kourosh Yaghmaei` returns zero for `Kurosh Yaghmai`. A transliterator would have to reproduce one particular informal romanization letter for letter. Don't rebuild this.

An exact title match is **not** exempt from the duration check. It used to be, and a 355-second request for `Bohemian Rhapsody - Live Aid` came back with a 514-character fragment of a different recording at full confidence — which then got embedded in the file. `MAX_EXACT_DRIFT` is wider than `MAX_DURATION_DRIFT`, not absent.

Lyrics are **nice-to-have, like cover art**: the lookup is wrapped so a failed fetch can never fail a download, and the SQLite cache (next to `analytics.db`) caches misses too so a track that has no lyrics doesn't get re-asked every download. Misses are cached; `unavailable` never is. Embedding into files is a user preference (the «متن آهنگ» toggle, in the header on a wide screen and in the settings sheet on a narrow one) and is off-by-nothing — on by default, per job, captured at job start like quality.

Jobs live in memory, not a database. A restart loses in-flight progress and that is an accepted trade: the files on disk are the durable artifact, and a queue would be a second stateful service for a project whose premise is that it needs none.

### Stopping a download, and "stopping" a search

The two cancels in the UI are not the same mechanism, because only one of them has anything to cancel.

A **download** is ours: `jobs.py` owns the threads, so `POST /api/jobs/{id}/cancel` sets a flag the workers actually read — between retry attempts, and from inside yt-dlp's progress hook, which is the only place a transfer can be interrupted while bytes are moving. Three details are load-bearing. The cancellation travels as its own exception type, or the retry loop in `downloader.py` reads being called off as a broken upload and goes looking for three more; the status is written by `cancel()` rather than left to the workers, because a track stuck in a provider search can take seconds to notice and a button with no visible effect for that long reads as broken; and anything a worker is still holding when it does notice is deleted, files included, so the counts the job reported stay true. Tracks that had already finished keep their files — cancelling an album halfway is "stop here", not "undo".

A **search** is not ours. It fans out to four providers inside one synchronous request, and there is no handle to call that off — so cancelling drops our end of it and gives the person their page back, which is the whole of what they were asking for. The work finishes into a response nobody reads. Both wear the same word in the UI («لغو», "stop") because the difference is ours, not theirs: what someone means by cancelling is that they want the screen back.

### Finding the right recording

A search for a song returns the song, a live take, a sped-up edit, a dozen covers and a thirty-second preview. The downloader used to trust the first YouTube hit of roughly the right length and, when that failed, the first SoundCloud hit of any kind. In one month of a real install that produced 29 failures and 5 previews out of 50 songs, and the previews were reported as finished downloads.

`sources.py` lists every upload that could be the song and `matching.py` scores each on title, artist and length. Three rules in there look strict and are meant to be:

- **It refuses rather than guesses.** An upload that says cover, remix, live or karaoke is out unless the song asked for says so too, and so is one that names no artist. SoundCloud is full of covers posted under nothing but the song's name. "Not found" can be tried again tomorrow; a stranger's cover saved under the artist's name is noticed months later.
- **Length alone proves nothing.** It was enough in the first version of this matcher, which happily accepted a karaoke track one second off.
- **Persian and Latin spellings are compared by their consonants.** "گوگوش" and "Googoosh" share no letters, and nobody agrees on the vowels, but both come down to _ggsh_. This is the transliteration that [does not work for LRCLIB](#matching-and-what-does-not-work), and it works here because we compare two strings we already have instead of guessing one a server will accept. Bilingual uploads that repeat the song's own title or artist in both scripts are not penalized as strangers, and short single-word artist names (<5 letters, like "Ebi") require a whole-word match rather than matching as substrings of unrelated uploaders.

After a download, `_require_whole_song` measures the file. That check is what makes "done" mean done, so it stays even though the matcher should have caught everything first.

**YouTube refuses addresses, not songs.** A VPN exit it distrusts gets "confirm you're not a bot" for nearly every video, and stays refused for hours. So one refusal rests YouTube for fifteen minutes instead of being rediscovered on every track of an album, and `ytdlp.probe()` asks with one small request before spending fifteen seconds finding out the long way. The probe uses an ordinary music video on purpose: a handful of very famous ones are served to addresses that are refused everything else. Both the probe and fast direct extraction use YouTube's public `VISIONOS` Innertube client alongside a persisted anonymous `visitorData` (matching `yt-dlp`'s own default client, and falling back to full `yt-dlp` whenever direct audio is unavailable); YouTube search also queries `youtubei/v1/search` directly over the pooled keep-alive client instead of spawning a cold `YoutubeDL` instance per query. The connection test in Settings asks the same playability question, because YouTube's connectivity endpoint answers everybody and a green row that cannot play a song is worse than a red one.

When neither YouTube nor SoundCloud yields a verified full-length upload — typically when YouTube refuses the address and SoundCloud only offers a Go+ preview or DRM-encrypted stream — `sources.py` falls back to **Audius** (`app/audius.py`), an open-protocol catalog with a public, keyless REST API serving direct 320 kbps MP3 streams under the same strict `matching.score` rules.

### Fetching over a connection that stalls

Behind a VPN or a filter a connection rarely fails; it goes quiet. `net.fetch_steady` starts a second request on a new connection when the first has said nothing for a couple of seconds, and takes whichever finishes. Every metadata call (GET and idempotent JSON POST) and every audio segment or byte-range chunk goes through it.

SoundCloud's audio is HLS, and direct progressive audio from YouTube or Audius is fetched in parallel 1 MB byte-range chunks. `media.py` fetches pieces side by side and hands each out as it lands, so the player gets a local playlist (`/api/stream?…&hls=1`) that starts on the first ten seconds while the rest arrives, and a download of a song that is playing copies the cached remuxed file (`whole.<ext>`) instead of re-fetching or re-running `ffmpeg`. Two other ways were measured and rejected: joining the segments into a fragmented mp4 (WebKit and Chrome both read all of it before playing any of it), and streaming raw AAC (starts at once, but seeks land seconds away, which puts synced lyrics out of step). A webview without HLS gets the joined file instead.

### Search answers as it hears

`search.py` yields the whole ranked page again each time a source answers, and `/api/search/stream` sends each as a line of JSON. The page shows the first one and replaces it with every later one **until the person touches the list**; after that, new results only join the end, because a row must not move from under a pointer. Finished pages are kept on disk for an hour, and shown for two weeks while a fresh one loads.

### yt-dlp updates itself, on the desktop

YouTube changes faster than anyone reinstalls an app. `engine.py` checks PyPI once a day, verifies the wheel against PyPI's own SHA-256, and has a separate process import it and load its YouTube extractor before it is trusted. It is used from the next start, and only while it is newer than the bundled copy. A server never does this: a container is replaced, not modified. Deleting the `engine` folder in the app's data directory undoes everything.

### The desktop's connection, and why it is one setting

On the desktop the egress is the person's own, and for many of them the services are filtered and a VPN is how they reach anything. The app used to follow that VPN only by accident: `urlopen` read the system proxy once, on the first request, so a VPN switched on after launch was never used; it could not read a PAC file or speak SOCKS, which is how many VPN clients offer their proxy; and the Intel macOS sidecar could not verify HTTPS at all, because its OpenSSL looked for certificates where the build machine kept them. Every one of those failures looked the same from the window — search found nothing, and downloads failed.

`app/net.py` is now the only way out. It installs the opener every provider's `urlopen` goes through and hands yt-dlp the same proxy, so there is one setting: **Automatic** (the system proxy, re-read per request), **Proxy** (a URL, HTTP or SOCKS), or **Direct**. SOCKS is always resolved on the far side (`socks5h`), because resolving names locally is exactly what DNS filtering intercepts. The settings page can look for a proxy on the ports common VPN clients use, and its connection test runs through the same routing the real requests do. That second point is what makes a green row mean something. It checks SoundCloud's *API* rather than its homepage, because some VPN addresses load the site and get a 401 from every API call.

Browser cookies are read once and checked before yt-dlp is handed the browser. yt-dlp reads the store before its first request, so a store it cannot open (Chrome on Windows, Safari without Full Disk Access) used to fail every extraction, SoundCloud and search included. Now an unreadable store is skipped and reported instead.

Failures carry an `error_kind` (`net.error_kind()`), so the UI can say which of these went wrong in the person's language and point at the setting that fixes it. The raw message stays in `error` for anyone debugging.

### Playlists, streaming and the queue

The desktop player started as a way to hear the library. It is now a music player in its own right: songs that are not on disk play in full online, the queue can be read and rearranged, and people keep playlists of their own that travel between machines. Three decisions hold that together.

**A playlist entry is a song, not a file.** Each row stores catalog metadata — title, artists, album, length, the upload it came from — and, when there is one, the file's path relative to the music folder. It never stores a library id: those are hashes of a path on _this_ machine, and a playlist made of them would mean nothing anywhere else. Which rows are on disk is worked out on every read, by matching against the library scan (path first, then title + lead artist, then title + length), so a song downloaded, renamed or copied in from elsewhere becomes "on disk" without the playlist being told. The same metadata is what "Download all" hands the downloader: a playlist's job fetches exactly the rows that matched nothing, and its track ids are the rows' own ids, so progress lands on the right row.

**Playlists live in a file, not in the webview.** `localStorage` is partitioned by origin, and the desktop's origin includes a port that is re-rolled whenever something else holds it — the bug that once made the app forget its language. That is a click to restore; an evening spent on a playlist is not. `PLAYLISTS_PATH` puts them beside `lyrics.db`, written atomically, and a file that cannot be parsed is left alone rather than overwritten. Exports go into the music folder's `Playlists/` — the app's own folder, so no path ever comes in from a request — as `.unstream.json` (lossless, what import reads) or `.m3u8` (for every other player). Import reads the file in the webview and posts its text, for the same reason. Catalog preview URLs are not kept: they are signed with an expiry and would be dead in a playlist by the next day.

**A stream is relayed, in bounded chunks.** `/api/stream` takes a song's metadata, picks an upload the same way the downloader does, and relays the audio through the backend. Handing the webview the media URL would skip the connection setting above — the webview does not follow it — and YouTube's URLs only work with the headers they were issued with. Upstream ranges are capped at a few megabytes, because googlevideo throttles or cuts an open-ended request; the browser takes a short 206 and asks for the next piece. Formats are restricted to progressive m4a/mp3 first, since Opus-in-WebM is unreliable on WebKit; SoundCloud's segments take [the other path](#fetching-over-a-connection-that-stalls). Resolution costs seconds, so it is cached per song until shortly before the URL's own `expire`, and the player sends a `HEAD` for the next streamed song while the current one plays.

Both are **desktop-only**. Playlists can be switched on elsewhere with `UNSTREAM_PLAYLISTS`; streaming and autoplay cannot. One playlists file per process would be shared by every visitor of a hosted instance, and a stream relayed by a server costs its bandwidth for every listener — on an address YouTube refuses anyway.

**Autoplay** keeps going when the queue runs out, the way a streaming app does. When one song is left, the player asks `/api/recommend` for songs like the one playing and appends ten it hasn't queued or played this session, marked `auto`. They are seeded by whatever is current, so a long session drifts like a radio instead of circling one artist. The source is Deezer, the only keyless catalog with a notion of "similar": the artist's public radio, topped up from related artists, then the artist's own top tracks. Many Persian artists have none of those — Deezer often files them twice, and the Persian-script entry is empty — so below a handful of songs the fallback is YouTube's own Mix for the song (`list=RD<id>`), the radio YouTube autoplays. Only its first entries are read: a mix is effectively endless, and paging through one took over a minute. Suggestions already in the library play from the file. Songs the person queues go ahead of autoplay's, and switching autoplay off removes what it queued at once rather than after ten more songs. Repeat means the queue never ends, so autoplay never asks then.

The queue keeps the listed order and a separate play order, as before; "play next", "add to queue", removing and dragging all go through one `commit` so the refs the audio callbacks read and the state the panel renders never disagree. The session — queue, song and position — is saved as it changes and restored **paused**: reopening the app is not a request for sound.

<a id="farsi-only"></a>

## Farsi first, with a language layer

The frontend targets Persian speakers, and Farsi is still the default — `UNSTREAM_DEFAULT_LOCALE` decides what a first-time visitor gets, and unset means `fa`. What changed is that the copy is no longer welded into the components: each language is one dictionary under `frontend/src/lib/locales/`, and a picker switches between them at run time, direction included.

That picker lives beside the other two preferences — in the header when there is room for them, and behind one button in a settings sheet when there is not. Three labelled chip strips do not fit next to the wordmark on a phone, and a flex row will not shrink below its content, so leaving them there gave the whole document a horizontal scrollbar.

This reverses an earlier decision ("no i18n framework, no strings file, no language switcher", on the grounds that a toggle doubles the copy surface for a single-audience app). The doubling is real; what bought it back is that the _dictionary is the type_. `Messages` is derived from `locales/en.ts`, so a language that omits a key — or gets a counting function's arity wrong — fails `tsc`, not the page. There is no framework and no dependency: a context, a plain object, and functions where a string needs a number.

- **Adding a language** is two edits: copy `locales/en.ts`, translate it, and add a line to `LOCALES` in `lib/i18n.tsx`. Nothing else in the app enumerates locales.
- **Direction comes from the locale; digits do not.** `dir` drives `<html dir>` and everything logical (`ps-`/`pe-`/`ms-`/`start-`/`end-`) follows it. Digits are decided per string instead — see [the digit rule](#digits) — because content and chrome mix inside one list.
- **Plural rules live in the locale.** Persian does not agree a noun after a numeral and English does, so counted phrases are functions (`trackCount(n)`) rather than one shared pluraliser that has to know about every language.
- **Copy that wraps an element** is split into `…Before` / `…After` halves. Word order around a `<kbd>` or a highlighted query is the translator's problem, not the component's.
- The register for Farsi is informal-but-clean spoken Persian (محاوره‌ی مرتب): spoken-register verbs, English loanwords in Persian script where they are the natural word («دانلود»، «پلی‌لیست»), no slang. Error and destructive-action copy is one notch calmer than the rest.
- **The hero `h1` and all `<head>` metadata** (title, meta description, OG/Twitter, JSON-LD, manifest) use neutral _written_ Persian instead, because those surfaces target organic search and Persian search queries are written-register («دانلود موزیک», not «موزیک دانلود کن»). Everything rendered in-app below the h1 stays محاوره. The head is re-applied from the active dictionary on every switch (`applyDocumentLocale`), so a shared link carries the language its sharer was reading; a crawler that does not run JavaScript still sees `index.html`'s static copy, which is the default language's.
- The brand is **«آنستریم»** in Farsi copy and **"Unstream"** in English — both live in `app.name`, so no component spells either.
- **Backend `detail` strings are rewritten client-side**, per locale, in `apiError` (`frontend/src/lib/api.ts`). The wire stays terse English; each dictionary supplies the sentence. **A new error string in the backend needs an entry there**, or callers fall through to the generic per-status message.
- Backend-composed result _subtitles_ ("5 releases", "by X · 40 tracks") go through each locale's `subtitle(part)` at **render** time, not when the response lands — that is what lets a language switch re-translate results already on screen without refetching. **New subtitle phrases added in the backend must be added to those maps**, or they reach the UI in English.
- The `/admin` dashboard is English and LTR regardless of the picker. It governs the product, and that page is not the product: it is owner-facing and its screenshots are meant to travel.

`CONTEXT.md` fixes the canonical Farsi rendering of each domain term. Copy changes should agree with it.

<a id="colour"></a>

## Colour: two palettes, two modes

The interface has one chromatic colour, the accent, and everything else is a neutral ramp. That rule is unchanged; what is new is that the colours are a choice. There are two palettes — the **original** lime on green-tinted blacks, which stays the default, and **blue**, an azure accent on navy — and each comes in **dark** and **light**, with "match the system" as a third option for the mode.

**A theme is a set of token values, not a set of classes.** Every colour a component uses is a token in `index.css` (`ink-*`, `lime-*`, `danger`, and four that used to be spelled as hex or as raw white and black in components: `shell`, `panel`, `fg`, `well`). The `@theme` block holds the original dark palette; `data-palette` and `data-theme` on `<html>` select blocks that redefine the same tokens. No component knows which theme it is drawn in, a switch re-renders nothing, and `src/lib/theme.ts` sets both attributes before the first render so a light-mode user never sees a dark frame.

- **The accent keeps its `lime-*` name in every palette.** Renaming it would touch every component for no change in behaviour; the name records where the token came from, and the comment beside it says so.
- **Overlays are mixed from `fg`, not white.** `bg-white/[0.06]` is a hover wash on a dark page and nothing at all on a white one, so translucent washes and hairlines mix from `fg`, which is white in dark modes and the page's own ink in light ones. Recessed areas (input wells) mix from `well` for the same reason. A solid `text-white` on a danger button stays white: it is on red, not on the page.
- **The light accents are deeper than the dark ones.** Both accents are also text — the playing row's title, the active tab — and lime or sky blue on white fail contrast. Light mode deepens lime to olive and azure to royal blue, and flips the text on accent buttons to white.
- **The splash screen and the manifest keep the original palette.** The splash is its own window and shows before any preference can be read, and the manifest is read by the OS at install time — neither can follow a setting, so they show the default.

## One frame, one of each control

The desktop's tabs had drifted: titles at four sizes in four places, two of them on a different background, six hand-drawn versions of the same segmented control, and about fifteen corner radii against the three `index.css` allows. What holds it together now:

- **`DesktopPage`** is the frame of every tab: title, one quiet fact beside it, actions, content. Discover keeps its own markup and matches the same measurements. A new tab uses the frame.
- **`Segmented`** is the only pick-one-of-a-few control, and `buttonStyle` in `DesktopPage.tsx` has the three buttons there are. One primary per view.
- **Settings are rows on the page**, separated by a line. They were cards inside cards.
- **Corners** are `rounded-ctl`, `rounded-btn`, `rounded-panel` or full. An arbitrary `rounded-[…]` is a mistake.
- **There is one search box on the desktop**, in the title bar. It opens the palette, and shows the current search.

**Motion says something or isn't there.** The cover of a song someone clicks flies to the player (`lib/flight.ts`), because it shows where the song went; a queue moving on by itself animates nothing. The ring around the download arrow is the download. Tabs change instantly.

On the website the record in the hero carries the character, and it has one rule: whatever happens on the page happens to it. It changes from 33 to 45 while a search runs, it can be scratched by hand, and it has a B-side. The easter eggs are found, never advertised: tap the line above the headline to a beat for its tempo, type `cassette`, or press the emblem five times.

<a id="typeface"></a>

## One self-hosted typeface per script

One typeface per script, self-hosted, serving both `--font-display` and `--font-sans`; heading contrast comes from weight, not family. Self-hosting — preload, `font-display: swap`, a metric-tuned fallback — exists to make font loading effectively instant, so reintroducing any third-party font request defeats the point.

This was "one typeface" full stop until the interface got an English version. Vazirmatn's Latin is competent and was never the problem; what changed is that English stopped being incidental text inside a Persian interface and became an interface of its own, at 11–15px, where a Latin face designed for that job is visibly better. **The rule that did not change is one per script.** A second Latin face, or a display face layered on top, is still out.

Both cuts of Vazirmatn ship. Which one an element gets is decided by [the digit rule](#digits), not by the document's language.

### Which face, and when

`<html lang>` decides, and `applyDocumentLocale` already rewrites it when the language changes — so the typeface follows the picker with no class to keep in sync.

- **`lang="fa"`** — Vazirmatn throughout, exactly as before.
- **`lang="en"`** — `Inter, Vazirmatn, …`.

Vazirmatn stays behind Inter in the English stack, and it is load-bearing rather than defensive. **This app mixes scripts on every screen**: an English interface listing Persian track titles is the normal case, not the edge. Inter has no Persian glyphs, so those titles fall through per character, automatically, with no markup deciding anything. Vazirmatn is also what renders English in the moment before Inter arrives — a real, already-preloaded font instead of whatever the OS would have chosen.

**Inter** ([SIL OFL 1.1](https://github.com/rsms/inter), by Rasmus Andersson) was picked for the mixing, not in spite of it. It shares Vazirmatn's neo-grotesque proportions and near enough its x-height, so a Persian title sitting next to English chrome reads as one page rather than two. It is also engineered for exactly the sizes this UI is made of, and has the tabular numerals `QualityPicker` already asks for. A face with more personality would have been a face fighting Vazirmatn on every row.

- Inter ships as **one variable file per subset, 400–700**. Unlike Vazirmatn, a new weight class in the Latin face costs nothing and needs no second download.
- Two subsets, latin and latin-ext, split by `unicode-range` — a page of English never fetches the Latin-Extended cut, and a title with a Turkish or Polish letter pulls the one file that has it. **Those ranges are Google's own and must not be hand-edited**, or the CSS promises glyphs the file does not contain.
- **Inter is not preloaded and not in the service worker's `SHELL`.** Farsi is the default language, so preloading Inter would cost every default visitor a font they will not use, to spare a swap for a visitor who has chosen otherwise. It is fetched on demand and cached like any other asset under `/fonts/`. The swap it does cost lands on Vazirmatn's Latin rather than a system font, which is a narrower jump than the usual one.
- **`--font-fa` is not touched by any of this.** It is the Farsi-digit cut for Persian _content_, which is Persian whatever language the interface is in.
- The English fallback pair is **not** metric-tuned the way the Persian one is; `size-adjust` for Inter against Vazirmatn's Latin has not been measured. English is not the default language, so the shift is bounded to visitors who have switched, on their first load only — but it is a real gap, and the numbers are the same fontTools measurement the Persian fallback already documents.

Each font's licence travels with it, as the OFL requires: `OFL-Vazirmatn.txt` and `OFL-Inter.txt`.

### The Persian face

The font is **Vazirmatn** ([SIL OFL 1.1](https://github.com/rastikerdar/vazirmatn), by Saber Rastikerdar), in its plain and FD cuts. It replaced Peyda FaNum, which is a commercial font from fontiran.com — survivable while the repo was private, a licensing problem the moment open-sourcing came up, since publishing would have handed a paid font to everyone who cloned it. Estedad was the other candidate and lost on mechanics: its releases ship no FD build, only a generator script.

- Two families, `Vazirmatn` (plain, the document default) and `Vazirmatn FD` (Farsi digits, opt-in via the `font-fa` utility). Same design and same metrics — digits are the only difference — so this is one typeface in two cuts, and the single-family rule above still holds.
- Four weights each (400/500/600/700), which is everything the UI uses. **A new weight class needs adding to both families** and preloading, or it silently falls back for one of them.
- Five files are preloaded: the plain cut's four weights, which render almost everything, plus **`Vazirmatn-FD-Regular`**. The FD regular earns its place because Farsi is the default language — leaving it on demand meant every Persian title swapped digit shapes after first paint. The metrics match so nothing moves, but the shapes visibly change, and paying one font beats letting the default language flash. The remaining FD weights stay on demand. `sw.template.js` precaches the same five.
- **Preload `href`s must match the CSS `url()`s exactly**, or browsers download every font twice. `sw.template.js` is stricter still: `cache.addAll` rejects atomically, so one stale filename in its `SHELL` means the service worker never installs at all and nothing is cached.
- The fallback's `size-adjust` / `ascent-override` / `descent-override` are measured, not guessed: mean Persian-glyph advance against Tahoma for the size-adjust, then the font's hhea metrics (2100/1100 at upm 2048) divided by it. **Changing the typeface means re-measuring them**, or the no-layout-shift guarantee quietly stops holding.

<a id="digits"></a>

## Which digits a number gets

The rule: **a quantity the UI states gets the reader's digits; a name keeps its own.**

`۱۲ آهنگ` is Farsi speaking, so it is Persian. `24K Magic` is a title, `MP3` and `m4a` are names of things, and none of them become `۲۴K Magic` or `MP۳` just because the surrounding chrome is Farsi. Bitrates are quantities (`۳۲۰` in Farsi, `320` in English); file extensions are names and never converted.

Three mechanisms, in order of how much they know:

1. **Numbers the UI composes** — counts, indices, durations, percentages, ETAs — go through `app.num` in the dictionary. Farsi maps ASCII digits to Persian there; English is the identity. Numbers rendered inline in a component use `m.app.num(...)` for the same reason.
2. **Provider content** — track titles, artist and album names, a pasted query — gets `faNumerals(text)`, which returns the `font-fa` class when the _text itself_ is Persian script. A Persian title's digits should be Persian and an English one's should not, and the two sit in the same list, so the string decides. This is the same reasoning as the `dir="auto"` on those nodes, and it belongs on exactly those nodes.
3. **Everything else** inherits the plain cut and is left alone.

This replaces an earlier arrangement where the FD cut was the document default and rewrote every digit on the page. That was one mechanism doing all three jobs, and it could not tell a count from a title: it is why "24K Magic" rendered as "۲۴K Magic". Note what it means for a _new_ surface — a number you interpolate straight into JSX will come out in Latin digits in both languages. That is a bug in Farsi; route it through `m.app.num`.

<a id="analytics"></a>

## Analytics, recorded server-side

Unstream counts its own usage into a SQLite file on the `analytics` volume, read back through a token-gated `/admin` page in the existing React app. Plausible, Umami and GA were all rejected: a hosted one costs money or an account, a self-hosted one is a second container and a second database for a project whose premise is that it needs neither.

Almost every event is recorded **server-side**, inside endpoints that already run. Only page views and a couple of browser-only moments come from a `sendBeacon`. So the numbers are not something an ad blocker can subtract, and the page pays nothing to collect them.

- **No cookie, no raw IP, no consent banner.** A caller is `sha256(salt + ip + user-agent + day)`, truncated, with a random per-install salt in the database. The rotation is the point: it gives daily uniques and makes "returning visitor" **impossible to measure**. That metric is not missing by accident — do not add a durable id to get it back.
- **Search queries are stored as text**, deliberately: a top-searched leaderboard is the most shareable number the project has. Queries are only ever joined to that day's hash. If it stops feeling proportionate, drop the `label` on `search` events and the leaderboard goes with it.
- Writes go through a bounded queue drained by one thread and are **dropped when it is full**. Analytics can lose events; it can never slow down or fail a download. Every `record()` swallows its own errors, and an unwritable volume disables the subsystem rather than breaking startup.
- **`ADMIN_TOKEN` is the project's only secret.** Unset, `/api/admin/*` returns 503 and the dashboard does not exist — it cannot accidentally end up public. Failed token attempts are rate-limited and that guard is not configurable.
- Rows are kept `ANALYTICS_RETENTION_DAYS` (90), swept hourly by the same writer thread. Counters live in one process, exactly like `limits.py` — fine for the single container, a rethink if the API is ever scaled out.
- The **`analytics` volume is the only copy of the history**. Unlike `downloads` it is not disposable; losing it loses every number the project has had. The README has the SQLite-safe backup command. `lyrics.db` shares the volume and _is_ disposable — it is a cache, and throwing it away costs one slow afternoon, not any history.

<a id="self-hosting"></a>

## Run it yourself

YouTube treats a datacenter address differently from a home one. From a VPS it answers `LOGIN_REQUIRED` at the playability check — before a proof-of-origin token is asked for and before a JS challenge exists to solve — so the defences the image carries cannot reach the point where they would help. Signing in with cookies moves yt-dlp onto the web clients where those defences _do_ matter, which is why all three are needed together on a server and none are needed on a laptop.

That asymmetry is not a bug to fix here. It is why the same code works instantly at home and fails on a rented box, and it makes "run it yourself" the configuration where the project is at its best: no bot checks, no shared account carrying everyone's downloads, no operator in between. The legal shape agrees — distributing the software puts each person in charge of what they download, which is the position yt-dlp, spotDL and MeTube occupy.

Keeping a public instance working needs egress from a non-datacenter address: a residential or ISP proxy, which costs money. That is planned, not ruled out. It changes no code — `compose.dokploy.yml` already keeps the per-caller limits hardcoded on, and those limits stop being decorative the moment a public instance can actually serve people. The keyless rule is about _metadata providers_; renting an IP does not touch it.

Rejected along the way: a **split architecture** with the frontend on a VPS and a download worker at home — it gets a residential IP free and is strictly worse, since every stranger's download then traces to one home ISP account. And a **SoundCloud-only public demo**, which would work forever but advertises a downloader that mostly cannot download.

Consequences that outlive the decision:

- `docker-compose.yml` must work on a fresh clone with no `.env`, no external network and no file mounts. `compose.dokploy.yml` is the deployment. A change to one is not automatically right for the other.
- Defaults differ by audience on purpose: the **code's** defaults are public-safe (downloads expire, disk capped, limits tight) and the self-hosting compose file overrides them toward "this is my machine". Anything new with a limit attached needs a decision on both sides.
- The bot-check apparatus — deno, the challenge solver, the PO token provider — stays in the image even though most self-hosters never need it. It costs nothing idle, and the day YouTube starts asking a home address for a token is not a day to spend reading documentation.
