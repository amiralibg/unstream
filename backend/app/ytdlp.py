"""Resolve and search YouTube / SoundCloud through yt-dlp — no key, no account.

yt-dlp already knows how to read public YouTube and SoundCloud pages, so the
same dependency that fetches the audio can also act as a metadata provider:

  * resolve():  a video / track / playlist / set / album URL -> Collection
  * search_youtube() / search_soundcloud():  text query -> SearchResults

Tracks resolved here carry `source_url`, so the downloader grabs that exact
page instead of running a YouTube search for a match.
"""

import json
import os
import re
import shutil
import tempfile
import threading
import time
import urllib.request
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path

from . import net, store
from .models import Collection, ProviderError, SearchResult, Track


# Lazy-loaded yt_dlp symbols; kept accessible as module attributes so tests
# can reference `ytdlp.YtdlpError` or monkeypatch `ytdlp.YoutubeDL` without
# eagerly importing yt_dlp at startup.
YoutubeDL = None


def __getattr__(name: str):
    if name == "YtdlpError":
        from yt_dlp.utils import DownloadError as _YtdlpError

        globals()["YtdlpError"] = _YtdlpError
        return _YtdlpError
    raise AttributeError(f"module {__name__!r} has no attribute {name!r}")


_load_lock = threading.Lock()
_loaded = False


def _youtube_dl():
    if YoutubeDL is not None:
        return YoutubeDL
    load()
    from yt_dlp import YoutubeDL as _YDL

    return _YDL


def load() -> None:
    """Import yt-dlp and its plugins, once.

    It takes a second or two, and its plugin loader is not built for two
    threads arriving together: an album's first four songs used to register
    every plugin four times over. Called early in the background so the first
    song does not wait for it, and again from here in case it does."""
    global _loaded
    if _loaded:
        return
    with _load_lock:
        if not _loaded:
            from yt_dlp import YoutubeDL as _YDL

            with _YDL({"quiet": True, "no_warnings": True}) as ydl:
                ydl.get_info_extractor("Youtube")
            _loaded = True


def extract_cookies_from_browser(browser: str, logger=None):
    """Lazy wrapper so importing `app.ytdlp` doesn't eagerly load `yt_dlp`."""
    from yt_dlp.cookies import extract_cookies_from_browser as _extract

    return _extract(browser, logger=logger)

# YouTube bot-checks datacenter IPs ("Sign in to confirm you're not a bot")
# long before it bothers a home connection, which is why downloads can work
# locally and fail on a VPS. Three answers to that, all configured from the
# environment, so a server that starts failing needs a restart rather than a
# release.
#
# The first is the JS challenge solver. YouTube's player hands out challenges
# that have to be *executed* to turn a format into a URL, and yt-dlp needs two
# things to do it: a JavaScript runtime (deno, in the Dockerfile) and the
# solver script itself, which it declines to fetch unless asked. Without the
# script the runtime alone is useless — yt-dlp reports "Signature solving
# failed" and returns a video with no audio streams on it. It is off by
# default upstream because it downloads code at runtime; that trade is worth
# making here and nowhere near the trade the cookie below asks for.
REMOTE_COMPONENTS = os.getenv("YTDLP_REMOTE_COMPONENTS", "ejs:github")

# The second is a proof-of-origin token provider: a sidecar that mints the
# tokens YouTube wants from clients it trusts, with no account and no API key
# behind it. bgutil-ytdlp-pot-provider is installed as a yt-dlp plugin (see
# pyproject.toml) and sits inert until this names a provider to ask, which is
# what keeps a local checkout working with nothing running beside it.
POT_PROVIDER_URL = os.getenv("POT_PROVIDER_URL", "").rstrip("/")

# Where the solver script and player caches land. Worth a volume: without one
# every container restart re-downloads them on the first extraction of the
# day, which is slow and noisy rather than broken.
CACHE_DIR = os.getenv("YTDLP_CACHE_DIR", "")

# The third is a cookies.txt exported from a signed-in browser. On a VPS this
# is not the last resort it reads like: YouTube answers a flagged address with
# LOGIN_REQUIRED at the playability check, before a token is asked for and
# before a challenge exists to solve, so neither of the two above ever gets to
# help. The cost is tying every download to one account — YouTube bans
# accounts for exactly this, so it wants a throwaway, not a real one.
#
# A path that isn't there is ignored rather than passed on — a stale variable
# would otherwise fail every extraction the process ever makes. That failure
# used to be silent, which made a missing mount look exactly like a mount
# that wasn't helping; status() below is how an operator tells them apart.
COOKIEFILE = os.getenv("YTDLP_COOKIEFILE", "")
COOKIEFILE_MISSING = bool(COOKIEFILE) and not Path(COOKIEFILE).is_file()
if COOKIEFILE_MISSING:
    COOKIEFILE = ""


def _writable_cookiefile(source: str) -> str:
    """Return a copy of `source` that yt-dlp is allowed to write back to.

    YouTube rotates these cookies as they are spent, and yt-dlp saves the new
    ones when it closes — into the same file it read them from. That makes a
    read-only cookie file worse than no cookie at all: extraction succeeds,
    close() raises PermissionError afterwards, and since that is not a
    ProviderError it leaves as a 500 with the real cause buried in a traceback.

    Which is exactly what a mounted file is. Dokploy writes its File Mounts as
    root while the container runs as appuser, and chown would only hold until
    the next deploy rewrote it. So the mount is treated as a seed rather than
    as the session: it is copied onto the cache volume and the rotation happens
    there, where it also survives a restart. Editing the file in Dokploy takes
    effect on the next boot, because the copy is refreshed whenever the mount
    is the newer of the two.
    """
    if os.access(source, os.W_OK):
        return source  # a local checkout owns its own cookies.txt
    live = Path(CACHE_DIR or tempfile.gettempdir()) / "cookies.live.txt"
    try:
        seed = Path(source)
        if not live.exists() or seed.stat().st_mtime > live.stat().st_mtime:
            live.parent.mkdir(parents=True, exist_ok=True)
            shutil.copyfile(seed, live)
            live.chmod(0o600)
        return str(live)
    except OSError:
        # Nowhere writable to put it. Handing back the read-only original
        # would trade this for a 500 on every extraction, so the cookie is
        # dropped instead and status() reports the difference.
        return ""


COOKIEFILE_LIVE = _writable_cookiefile(COOKIEFILE) if COOKIEFILE else ""


# Browsers yt-dlp can read cookies out of (`--cookies-from-browser`). On a
# server this would tie every download to one account; on a desktop it is the
# person's own browser and their own account, which makes it the highest-hit
# fix for a bot check that survives the solver and the token provider below.
# A name outside the allowlist is ignored — the value travels from a settings
# dropdown, but the endpoint takes a string and yt-dlp would hand an unknown
# one to an OS-specific reader.
BROWSER_ALLOWLIST = (
    "chrome",
    "chromium",
    "brave",
    "edge",
    "firefox",
    "safari",
    "opera",
    "vivaldi",
)


def _env_browser() -> str:
    name = os.getenv("YTDLP_COOKIES_FROM_BROWSER", "").strip().lower()
    return name if name in BROWSER_ALLOWLIST else ""


# Runtime override from /api/desktop/config; None means "follow the env".
_cookies_from_browser: str | None = None


def set_cookies_from_browser(name: str) -> str:
    """Live-switch the browser cookies are read from. Empty clears it."""
    cleaned = (name or "").strip().lower()
    if cleaned and cleaned not in BROWSER_ALLOWLIST:
        raise ValueError(f"Unsupported browser: {name!r}")
    global _cookies_from_browser
    _cookies_from_browser = cleaned
    with _cookie_lock:
        _cookie_checks.pop(cleaned, None)
    note_success()  # new cookies deserve a fresh try, not the old verdict
    return cleaned


def cookies_from_browser() -> str:
    if _cookies_from_browser is not None:
        return _cookies_from_browser
    return _env_browser()


class _CookieLog:
    """Collects what yt-dlp's cookie reader says instead of printing it."""

    def __init__(self) -> None:
        self.problems: list[str] = []

    def debug(self, message, *args, **kwargs) -> None:
        pass

    info = debug

    def warning(self, message, *args, **kwargs) -> None:
        if message not in self.problems:
            self.problems.append(str(message))

    error = warning


# Session cookies YouTube only sets for a signed-in account.
_SIGNED_IN_COOKIES = {"SAPISID", "__Secure-3PAPISID", "__Secure-1PSID", "LOGIN_INFO"}

_cookie_lock = threading.Lock()
_cookie_checks: dict[str, tuple[float, dict]] = {}
_COOKIE_CHECK_TTL = 600


def _read_browser_cookies(browser: str) -> dict:
    log = _CookieLog()
    try:
        jar = extract_cookies_from_browser(browser, logger=log)
    except Exception as exc:  # noqa: BLE001 — every reader fails differently
        return {
            "browser": browser,
            "ok": False,
            "youtube_cookies": 0,
            "signed_in": False,
            "error": str(exc)[:300] or type(exc).__name__,
        }
    youtube = [c for c in jar if c.domain.endswith("youtube.com")]
    return {
        "browser": browser,
        "ok": True,
        "youtube_cookies": len(youtube),
        "signed_in": any(c.name in _SIGNED_IN_COOKIES for c in youtube),
        # Decryption failures are warnings, not exceptions: the store opens,
        # and every cookie in it is skipped. Chrome's app-bound encryption on
        # Windows ends up here.
        "error": "; ".join(log.problems[:2]) or None,
    }


def browser_cookie_status(browser: str | None = None, *, fresh: bool = False) -> dict | None:
    """Whether the chosen browser's cookie store can be read, and what's in it.

    The answer decides whether yt-dlp is handed the browser at all. yt-dlp
    reads the store before it makes any request, and a store it cannot open
    (Chrome's locked database on Windows, Safari without Full Disk Access)
    fails the whole extraction — SoundCloud and search included, since they
    share these options. A setting meant to rescue YouTube downloads was
    breaking everything else, so an unreadable store is skipped and reported
    here instead.
    """
    browser = browser if browser is not None else cookies_from_browser()
    if not browser:
        return None
    with _cookie_lock:
        cached = _cookie_checks.get(browser)
        if cached and not fresh and time.monotonic() - cached[0] < _COOKIE_CHECK_TTL:
            return cached[1]
        status = _read_browser_cookies(browser)
        _cookie_checks[browser] = (time.monotonic(), status)
        return status


# Which YouTube player clients to try, in order (`tv,web`). The default is
# "whatever yt-dlp tries" — pinning this is how a desktop that starts failing
# gets un-broken without a release, and the launcher sets a desktop default.
# Operator-controlled like every other env here: a typo surfaces in yt-dlp's
# own client error, so values pass through and only empties are dropped.
def player_clients() -> list[str]:
    clients = [
        c.strip().lower()
        for c in os.getenv("YTDLP_PLAYER_CLIENTS", "").split(",")
    ]
    return [c for c in clients if c]


def without_pinned_clients(opts: dict) -> dict | None:
    """`opts` with the player-client pin taken out, or None if nothing was
    pinned — what a retry falls back to: yt-dlp's own choice of clients."""
    args = dict(opts.get("extractor_args") or {})
    youtube = dict(args.get("youtube") or {})
    if "player_client" not in youtube:
        return None
    youtube.pop("player_client")
    if youtube:
        args["youtube"] = youtube
    else:
        args.pop("youtube")
    out = dict(opts)
    if args:
        out["extractor_args"] = args
    else:
        out.pop("extractor_args", None)
    return out


# Set once the default clients have worked where the pinned ones were refused.
_pin_refused = False


def run(opts: dict, action):
    """`action(ydl)` on a YoutubeDL built from `opts`, retried once without
    the player-client pin when YouTube refuses the pinned clients.

    The pin (YTDLP_PLAYER_CLIENTS, which the desktop launcher sets to tv,web)
    exists because those clients once survived bot checks the default did
    not. YouTube moves; by autumn 2026 tv answers "The page needs to be
    reloaded" and web has no audio formats, while yt-dlp's default — which
    its maintainers re-tune every release — works. Keeping the pin as the
    first try and the default as the second means neither going stale can
    break playback or downloads on its own. A cancel is not an error and is
    never retried.
    """
    global _pin_refused
    from yt_dlp.utils import DownloadError as YtdlpError

    ydl_cls = _youtube_dl()
    fallback = without_pinned_clients(opts)
    if _pin_refused and fallback is not None:
        # YouTube already refused the pin in this process; trying it again
        # costs ~20s of retries per song before the default gets its turn.
        with ydl_cls(fallback) as ydl:
            return action(ydl)
    try:
        with ydl_cls(opts) as ydl:
            return action(ydl)
    except YtdlpError as exc:
        if fallback is None or "[youtube]" not in str(exc):
            raise
    with ydl_cls(fallback) as ydl:
        result = action(ydl)
    _pin_refused = True
    return result


# YouTube's answer to an address it doesn't trust. It arrives at the playability
# check, before a PO token is asked for and before a challenge exists to solve,
# so neither the provider nor the solver above ever gets a turn.
_REFUSAL_RE = re.compile(
    r"Sign in to confirm you.{0,3}re not a bot|LOGIN_REQUIRED|The page needs to be reloaded",
    re.IGNORECASE,
)

# It is the address that is refused, not the video, and it stays refused for a
# while. Asking again for every song of an album costs ten seconds a song and
# makes the address look worse, so one refusal rests YouTube for this long.
_REST_SECONDS = 15 * 60
_rest_until = 0.0
_rest_proxy_gen = -1


def is_refusal(exc: BaseException | str) -> bool:
    return _REFUSAL_RE.search(str(exc)) is not None


def note_refusal() -> None:
    global _rest_until, _rest_proxy_gen
    _rest_until = time.monotonic() + _REST_SECONDS
    _rest_proxy_gen = net.proxy_generation()


def note_success() -> None:
    global _rest_until
    _rest_until = 0.0


def youtube_blocked() -> bool:
    """Whether YouTube refused this machine recently enough to skip it.

    A different proxy is a different address, so changing it ends the rest."""
    return time.monotonic() < _rest_until and _rest_proxy_gen == net.proxy_generation()


# An ordinary music video. Not a famous one: YouTube lets a few of those
# through to addresses it refuses everything else, and the answer has to stand
# for the songs people actually ask for.
_PROBE_VIDEO = "CCHdMIEGaaM"
_VISIONOS_UA = (
    "Mozilla/5.0 (Macintosh; Intel Mac OS X 15_7_3) AppleWebKit/605.1.15 "
    "(KHTML, like Gecko) Version/26.0 Safari/605.1.15"
)
_VISIONOS_CLIENT = {
    "clientName": "VISIONOS",
    "clientVersion": "1.02",
    "deviceMake": "Apple",
    "deviceModel": "RealityDevice17,1",
    "osName": "visionOS",
    "osVersion": "26.5.23O471",
    "hl": "en",
}
_WEB_SEARCH_CLIENT = {
    "clientName": "WEB",
    "clientVersion": "2.20260708.00.00",
    "hl": "en",
}
_INNERTUBE_PLAYER = "https://www.youtube.com/youtubei/v1/player?prettyPrint=false"
_INNERTUBE_SEARCH = "https://www.youtube.com/youtubei/v1/search?prettyPrint=false"
_INNERTUBE_VISITOR = "https://www.youtube.com/youtubei/v1/visitor_id?prettyPrint=false"

_PROBE_SECONDS = 30 * 60
_VISITOR_SECONDS = 30 * 60
_probe_lock = threading.Lock()
_probed: tuple[float, int] | None = None
_visitor_lock = threading.Lock()
_visitor_cached: tuple[str, float, int] | None = None


def _visionos_context() -> tuple[dict, str]:
    """Current VISIONOS Innertube client dict and User-Agent.

    Reads from yt_dlp if it is already imported so engine.py self-updates
    stay in sync automatically, without forcing a 1.5s yt_dlp import on cold
    paths."""
    import sys

    base_mod = sys.modules.get("yt_dlp.extractor.youtube._base")
    if base_mod is not None:
        clients = getattr(base_mod, "INNERTUBE_CLIENTS", None) or {}
        entry = (clients.get("visionos") or {}).get("INNERTUBE_CONTEXT", {}).get("client")
        if isinstance(entry, dict) and entry.get("clientName"):
            client = dict(entry)
            ua = client.pop("userAgent", _VISIONOS_UA)
            return client, ua
    return dict(_VISIONOS_CLIENT), _VISIONOS_UA


def _visitor_data(*, force: bool = False) -> str:
    """Anonymous YouTube visitorData, cached in memory and on disk per proxy.

    Without visitorData YouTube answers LOGIN_REQUIRED to bare Innertube
    player calls even on addresses where yt-dlp downloads cleanly. Persisting
    it avoids minting a fresh visitor id on every process start."""
    global _visitor_cached
    now, gen = time.monotonic(), net.proxy_generation()
    cached = _visitor_cached
    if not force and cached and now - cached[1] < _VISITOR_SECONDS and cached[2] == gen:
        return cached[0]
    with _visitor_lock:
        now, gen = time.monotonic(), net.proxy_generation()
        cached = _visitor_cached
        if not force and cached and now - cached[1] < _VISITOR_SECONDS and cached[2] == gen:
            return cached[0]
        disk_key = f"visitor|{net.setting()}"
        if not force and cached is None:
            saved = store.get("youtube", disk_key, _VISITOR_SECONDS)
            if isinstance(saved, str) and saved:
                _visitor_cached = (saved, now, gen)
                return saved
        client, ua = _visionos_context()
        raw = net.fetch_steady(
            _INNERTUBE_VISITOR,
            headers={"Content-Type": "application/json", "User-Agent": ua},
            timeout=8.0,
            hedge_after=2.5,
            attempts=2,
            method="POST",
            body=json.dumps({"context": {"client": client}}).encode(),
        )
        data = json.loads(raw)
        vid = (data.get("responseContext") or {}).get("visitorData") or ""
        if vid:
            _visitor_cached = (vid, time.monotonic(), gen)
            store.put("youtube", disk_key, vid)
        return vid


def _innertube_player(video_id: str) -> tuple[dict, str]:
    """Call YouTube's public VISIONOS player endpoint over the pooled client."""
    client, ua = _visionos_context()
    vid = _visitor_data()
    if vid:
        client["visitorData"] = vid
    headers = {"Content-Type": "application/json", "User-Agent": ua}
    if vid:
        headers["X-Goog-Visitor-Id"] = vid
    raw = net.fetch_steady(
        _INNERTUBE_PLAYER,
        headers=headers,
        timeout=10.0,
        hedge_after=2.5,
        attempts=3,
        method="POST",
        body=json.dumps({"context": {"client": client}, "videoId": video_id}).encode(),
    )
    return json.loads(raw), ua


def _playability() -> str:
    """What YouTube says about playing one song from here: "OK", or why not."""
    data, _ = _innertube_player(_PROBE_VIDEO)
    status = data.get("playabilityStatus") or {}
    return f"{status.get('status', '')} {status.get('reason', '')}".strip()


_VIDEO_ID_RE = re.compile(
    r"(?:(?:youtube\.com/(?:watch\?.*?\bv=|shorts/|embed/)|youtu\.be/)([\w-]{11})|^([\w-]{11})$)"
)


def video_id_of(url_or_id: str) -> str | None:
    match = _VIDEO_ID_RE.search(url_or_id or "")
    if not match:
        return None
    return match.group(1) or match.group(2)


def youtube_direct_audio(url_or_id: str) -> dict | None:
    """Resolve a direct progressive audio stream via VISIONOS Innertube.

    Returns {url, headers, ext, content_length, duration_s} or None to fall
    back to yt-dlp. Raises PermissionError when YouTube refuses the address
    and no cookies/POT provider are configured."""
    video_id = video_id_of(url_or_id)
    if not video_id:
        return None
    try:
        data, ua = _innertube_player(video_id)
    except (OSError, ValueError):
        return None
    ps = data.get("playabilityStatus") or {}
    status = ps.get("status") or ""
    reason = ps.get("reason") or ""
    if status != "OK":
        verdict = f"{status} {reason}".strip()
        if is_refusal(verdict) and not (POT_PROVIDER_URL or has_cookies()):
            note_refusal()
            raise PermissionError(bot_check_message())
        return None
    adaptive = (data.get("streamingData") or {}).get("adaptiveFormats") or []
    m4a: list[dict] = []
    webm: list[dict] = []
    for fmt in adaptive:
        url = fmt.get("url")
        if not url:
            continue
        mime = (fmt.get("mimeType") or "").lower()
        if mime.startswith("audio/mp4"):
            m4a.append(fmt)
        elif mime.startswith("audio/webm"):
            webm.append(fmt)
    chosen = None
    ext = "m4a"
    if m4a:
        chosen = max(m4a, key=lambda f: int(f.get("bitrate") or 0))
        ext = "m4a"
    elif webm:
        chosen = max(webm, key=lambda f: int(f.get("bitrate") or 0))
        ext = "webm"
    if not chosen:
        return None
    try:
        clen = int(chosen.get("contentLength") or 0)
    except (TypeError, ValueError):
        clen = 0
    try:
        dur_s = float(chosen.get("approxDurationMs") or 0) / 1000.0
    except (TypeError, ValueError):
        dur_s = 0.0
    return {
        "url": chosen["url"],
        "headers": {"User-Agent": ua},
        "ext": ext,
        "content_length": clen,
        "duration_s": dur_s,
    }


def has_cookies() -> bool:
    if COOKIEFILE_LIVE:
        return True
    status = browser_cookie_status()
    return bool(status and status["ok"] and status["signed_in"])


def probe() -> bool:
    """Ask YouTube whether it serves this address, and rest it if it doesn't.

    One request, under a second. Finding out by downloading takes yt-dlp a
    search, several clients and their retries: fifteen seconds, paid by the
    first song of the day. Signed-in cookies get past the refusal, so with
    those in place there is nothing to ask, and a PO-token provider earns
    answers this bare request would not get. Returns whether YouTube is usable.
    """
    global _probed
    if POT_PROVIDER_URL or has_cookies():
        return not youtube_blocked()
    with _probe_lock:
        if youtube_blocked():
            return False
        now, gen = time.monotonic(), net.proxy_generation()
        if _probed and now - _probed[0] < _PROBE_SECONDS and _probed[1] == gen:
            return True
        try:
            answer = _playability()
        except (OSError, ValueError):
            return True  # no answer is not a refusal; let the real thing decide
        if is_refusal(answer):
            note_refusal()
            return False
        _probed = (now, gen)
        return True


def check_access() -> None:
    """For the settings page's connection test. Raises when YouTube can be
    reached and still would not play a song, which a plain ping cannot see."""
    answer = _playability()
    if is_refusal(answer):
        if has_cookies():
            return
        note_refusal()
        raise PermissionError(bot_check_message())
    note_success()


def youtube_disabled() -> bool:
    return os.getenv("UNSTREAM_YOUTUBE_DISABLED", "").lower() in ("1", "true", "yes")


def is_desktop() -> bool:
    return os.getenv("UNSTREAM_DESKTOP", "").lower() in ("1", "true", "yes")


def base_opts(*, include_cookies: bool = True, **extra) -> dict:
    """Options every yt-dlp call in the project shares."""
    opts = {"quiet": True, "no_warnings": True, "noprogress": True, **extra}
    if REMOTE_COMPONENTS:
        opts["remote_components"] = REMOTE_COMPONENTS.split(",")
    # yt-dlp only auto-enables deno as its JS runtime; bun and node exist but
    # are ignored unless named. A machine with bun and no deno (a laptop, say)
    # would otherwise solve no challenges and get videos with missing formats.
    runtime = _js_runtime()
    if runtime and runtime != "deno":
        opts["js_runtimes"] = {runtime: {}}
    if CACHE_DIR:
        opts["cachedir"] = CACHE_DIR
    proxy = net.ytdlp_proxy()
    if proxy is not None:
        opts["proxy"] = proxy
    if include_cookies:
        if COOKIEFILE_LIVE:
            opts["cookiefile"] = COOKIEFILE_LIVE
        browser = cookies_from_browser()
        if browser and browser_cookie_status(browser)["ok"]:
            # yt-dlp reads the live store at extraction time, so switching
            # browsers takes effect on the next download with no restart.
            opts["cookiesfrombrowser"] = (browser,)
    # Copied rather than mutated: `extra` belongs to the caller, and the
    # dict inside it would outlive this call.
    args = dict(opts.get("extractor_args") or {})
    if POT_PROVIDER_URL:
        args["youtubepot-bgutilhttp"] = {"base_url": [POT_PROVIDER_URL]}
    clients = player_clients()
    if clients:
        args["youtube"] = {**dict(args.get("youtube") or {}), "player_client": clients}
    if args:
        opts["extractor_args"] = args
    return opts


def bot_check_message() -> str:
    """What a bot-check failure tells the person who can act on it.

    The server copy names the env var because its operator is the reader. The
    desktop copy names the Settings toggle because the reader is the person
    whose browser holds the fix.
    """
    if is_desktop():
        return (
            "YouTube asked for a sign-in to confirm this download is not a bot, "
            "so the audio could not be fetched. Open Settings → Browser cookies "
            "and pick the browser you are signed into YouTube in (Firefox reads "
            "most reliably), or switch your VPN to another location, then try again."
        )
    return (
        "YouTube asked this server to sign in to confirm it is not a bot, so the "
        "audio could not be fetched. Datacenter and VPN addresses get this long "
        "before a home connection does. Point YTDLP_COOKIEFILE at a cookies.txt "
        "exported from a signed-in throwaway account to get past it."
    )


def status() -> dict:
    """What the anti-bot configuration actually resolved to, for /api/admin."""
    return {
        "remote_components": REMOTE_COMPONENTS or None,
        "js_runtime": _js_runtime(),
        "pot_provider_url": POT_PROVIDER_URL or None,
        "cache_dir": CACHE_DIR or None,
        "cookies_from_browser": cookies_from_browser() or None,
        "proxy": net.setting(),
        "player_clients": player_clients() or None,
        "cookiefile": COOKIEFILE or None,
        # True means YTDLP_COOKIEFILE was set and pointed at nothing: almost
        # always a mount that didn't happen.
        "cookiefile_missing": COOKIEFILE_MISSING,
        # The copy yt-dlp is actually handed. Equal to the above when the file
        # was already writable; null beside a set `cookiefile` means there was
        # nowhere to put a writable copy, and the cookie is being ignored
        # rather than crashing every extraction on the way out.
        "cookiefile_live": COOKIEFILE_LIVE or None,
        "youtube_disabled": youtube_disabled(),
        "youtube_resting": youtube_blocked(),
    }


# (runtime key, binary name). The two differ for QuickJS: yt-dlp's option
# takes "quickjs", but the interpreter ships as `qjs` and that is the name
# yt-dlp's own discovery looks for. Probing for "quickjs" finds nothing on a
# machine that has it.
_JS_RUNTIMES = (
    ("deno", "deno"),
    ("bun", "bun"),
    ("node", "node"),
    ("quickjs", "qjs"),
)


_js_runtime_cache: tuple[str, str | None] | None = None


def _js_runtime() -> str | None:
    """Which JS runtime is on PATH, if any — cached per PATH value."""
    global _js_runtime_cache
    path_env = os.environ.get("PATH", "")
    cached = _js_runtime_cache
    if cached is not None and cached[0] == path_env:
        return cached[1]
    found: str | None = None
    for runtime, binary in _JS_RUNTIMES:
        if shutil.which(binary):
            found = runtime
            break
    _js_runtime_cache = (path_env, found)
    return found


_YOUTUBE_RE = re.compile(
    r"(?:music\.|www\.|m\.)?(?:youtube\.com/(?:watch\?|playlist\?|shorts/)|youtu\.be/)"
)
_SOUNDCLOUD_RE = re.compile(r"(?:www\.|m\.|on\.)?soundcloud\.com/")

# Noise commonly appended to YouTube titles that has no place in an ID3 tag.
_TITLE_NOISE_RE = re.compile(
    r"""[\(\[\|]?\s*
        (official\s+(music\s+)?(video|audio|visualizer|lyric\s+video)
        |lyrics?\s*(video)?
        |audio|visuali[sz]er|videoclip|clip\s+officiel
        |h[dq]|4k|full\s+album)
        \s*[\)\]\|]?\s*$""",
    re.IGNORECASE | re.VERBOSE,
)


def is_youtube_url(url: str) -> bool:
    return _YOUTUBE_RE.search(url) is not None


def is_soundcloud_url(url: str) -> bool:
    return _SOUNDCLOUD_RE.search(url) is not None


def is_supported_url(url: str) -> bool:
    return is_youtube_url(url) or is_soundcloud_url(url)


def _extract(url_or_query: str, *, flat: bool = True, include_cookies: bool = True) -> dict:
    from yt_dlp.utils import DownloadError as YtdlpError

    opts = base_opts(
        include_cookies=include_cookies,
        extract_flat="in_playlist" if flat else False,
        skip_download=True,
        retries=2,
        socket_timeout=15,
    )
    try:
        with _youtube_dl()(opts) as ydl:
            info = ydl.extract_info(url_or_query, download=False)
    except YtdlpError as exc:
        raise ProviderError(f"Could not read that page: {exc}") from exc
    if not info:
        raise ProviderError("That page had no readable media on it.")
    return info


def _clean_title(title: str) -> str:
    cleaned = title
    for _ in range(3):  # titles stack suffixes: "... (Lyrics) [HD]"
        stripped = _TITLE_NOISE_RE.sub("", cleaned).strip(" -–—")
        if stripped == cleaned or not stripped:
            break
        cleaned = stripped
    return cleaned or title


def _clean_uploader(name: str) -> str:
    name = re.sub(r"\s*-\s*Topic$", "", name)  # YouTube Music auto-channels
    name = re.sub(r"VEVO$", "", name)
    return name.strip()


def _entry_artist_title(entry: dict) -> tuple[str, str]:
    """Best-effort (artist, title) from a video/track entry."""
    title = _clean_title(entry.get("title") or "Unknown")
    artist = (
        entry.get("artist")
        or entry.get("creator")
        or _clean_uploader(entry.get("uploader") or entry.get("channel") or "")
    )
    # "Artist - Title" uploads are the norm on YouTube; prefer the split
    # whenever the title itself names the artist.
    if " - " in title:
        left, right = title.split(" - ", 1)
        if left.strip() and right.strip():
            return left.strip(), right.strip()
    return artist or "Unknown", title


def _thumbnail(entry: dict) -> str | None:
    if entry.get("thumbnail"):
        return entry["thumbnail"]
    thumbs = entry.get("thumbnails") or []
    if thumbs:
        return max(thumbs, key=lambda t: (t.get("width") or 0)).get("url")
    return None


def _entry_url(entry: dict) -> str:
    return entry.get("webpage_url") or entry.get("url") or ""


def _track_from_entry(entry: dict, album: str = "", position: int = 0) -> Track:
    artist, title = _entry_artist_title(entry)
    return Track(
        id=str(entry.get("id") or _entry_url(entry) or position),
        title=title,
        artists=[artist],
        album=album,
        duration_ms=int(float(entry.get("duration") or 0) * 1000),
        cover_url=_thumbnail(entry),
        track_number=position,
        release_date=str(entry.get("upload_date") or "")[:4],
        source_url=_entry_url(entry),
    )


def resolve(url: str) -> Collection:
    info = _extract(url)

    if info.get("_type") == "playlist" or "entries" in info:
        entries = [e for e in (info.get("entries") or []) if e]
        if not entries:
            raise ProviderError("That playlist appears to be empty or private.")
        # Profile pages resolve as "Username (All)" / "(Tracks)" — drop the tab.
        name = re.sub(
            r"\s*\((?:All|Tracks|Popular tracks)\)$",
            "",
            info.get("title") or "Playlist",
        )
        owner = _clean_uploader(info.get("uploader") or info.get("channel") or "")
        if not owner:
            owner = next(
                (
                    _clean_uploader(e.get("uploader") or e.get("channel") or "")
                    for e in entries
                    if e.get("uploader") or e.get("channel")
                ),
                name,  # a profile page's tracks belong to the profile itself
            )
        # SoundCloud albums are "sets" too; treat sets/playlists alike.
        tracks = [
            _track_from_entry(entry, album=name, position=i)
            for i, entry in enumerate(entries, start=1)
        ]
        for track in tracks:
            # Flat entries don't always name their uploader — inherit it.
            if track.artists in ([], ["Unknown"]) and owner:
                track.artists = [owner]
        cover = _thumbnail(info) or next(
            (t.cover_url for t in tracks if t.cover_url), None
        )
        return Collection(
            kind="playlist",
            name=name,
            owner=owner,
            cover_url=cover,
            tracks=tracks,
        )

    track = _track_from_entry(info)
    return Collection(
        kind="track",
        name=track.title,
        owner=", ".join(track.artists),
        cover_url=track.cover_url,
        tracks=[track],
    )


def _parse_clock_seconds(text: str) -> float:
    parts = [p for p in (text or "").strip().split(":") if p.isdigit()]
    if len(parts) == 2:
        return float(int(parts[0]) * 60 + int(parts[1]))
    if len(parts) == 3:
        return float(int(parts[0]) * 3600 + int(parts[1]) * 60 + int(parts[2]))
    return 0.0


def _innertube_search(query: str, limit: int) -> list[dict]:
    """Direct pooled POST to YouTube's public search endpoint.

    Skips spawning a cold YoutubeDL instance and fetching www.youtube.com's
    web client config on every query, cutting YouTube search from ~2.5s to
    ~0.5-0.8s."""
    raw = net.fetch_steady(
        _INNERTUBE_SEARCH,
        headers={"Content-Type": "application/json", "User-Agent": "Mozilla/5.0"},
        timeout=10.0,
        hedge_after=2.5,
        attempts=3,
        method="POST",
        body=json.dumps({"context": {"client": _WEB_SEARCH_CLIENT}, "query": query}).encode(),
    )
    data = json.loads(raw)
    entries: list[dict] = []

    def walk(node) -> None:
        if len(entries) >= limit:
            return
        if isinstance(node, dict):
            vr = node.get("videoRenderer")
            if isinstance(vr, dict):
                vid = vr.get("videoId")
                title = "".join(r.get("text", "") for r in (vr.get("title") or {}).get("runs") or [])
                owner = "".join(
                    r.get("text", "")
                    for r in (
                        (vr.get("ownerText") or {}).get("runs")
                        or (vr.get("longBylineText") or {}).get("runs")
                        or []
                    )
                )
                dur = _parse_clock_seconds((vr.get("lengthText") or {}).get("simpleText", ""))
                thumbs = (vr.get("thumbnail") or {}).get("thumbnails") or []
                if vid and title and dur > 0:
                    url = f"https://www.youtube.com/watch?v={vid}"
                    entries.append(
                        {
                            "id": vid,
                            "title": title,
                            "uploader": owner,
                            "channel": owner,
                            "duration": dur,
                            "url": url,
                            "webpage_url": url,
                            "thumbnails": thumbs,
                        }
                    )
                return
            for val in node.values():
                walk(val)
        elif isinstance(node, list):
            for val in node:
                walk(val)

    walk(data)
    return entries


def search_entries(query: str, limit: int = 8) -> list[dict]:
    """Raw YouTube hits for a song: title, channel, duration, url."""
    if YoutubeDL is None:
        try:
            hits = _innertube_search(query, limit)
            if hits:
                return hits
        except (OSError, ValueError):
            pass
    info = _extract(f"ytsearch{limit}:{query}", include_cookies=False)
    return [e for e in (info.get("entries") or []) if e]


def _results_from_entries(entries: list[dict], source: str) -> list[SearchResult]:
    results = []
    for entry in entries:
        if not entry:
            continue
        # Skip obvious non-songs (mixes, full concerts) and unplayable rows.
        duration = entry.get("duration")
        if duration and duration > 25 * 60:
            continue
        artist, title = _entry_artist_title(entry)
        results.append(
            SearchResult(
                kind="track",
                id=str(entry.get("id") or _entry_url(entry)),
                name=title,
                subtitle=artist,
                cover_url=_thumbnail(entry),
                url=_entry_url(entry),
                source=source,
                duration_ms=int(float(duration or 0) * 1000),
            )
        )
    return results


def _search(
    prefix: str, source: str, query: str, limit: int, offset: int = 0
) -> list[SearchResult]:
    # `ytsearchN:` / `scsearchN:` only take a count, never a start position —
    # paging means asking for everything through the end of the page and
    # dropping the head. Flat extraction keeps that cheap.
    try:
        # Flat searches don't need browser cookie DB decryption.
        info = _extract(f"{prefix}{offset + limit}:{query}", include_cookies=False)
    except ProviderError:
        return []  # search is aggregated; one silent source is fine
    return _results_from_entries((info.get("entries") or [])[offset:], source)


# Per-page quota. Every page re-extracts from the top (see _search), so the
# cost grows linearly with depth — past this point yt-dlp would eat the whole
# search budget and starve the catalog APIs, so it bows out and they page on.
PAGE_QUOTA = 12
MAX_DEPTH = 36


def search_youtube(query: str, page: int = 0) -> list[SearchResult]:
    offset = page * PAGE_QUOTA
    if offset >= MAX_DEPTH:
        return []
    if YoutubeDL is None:
        try:
            entries = _innertube_search(query, offset + PAGE_QUOTA)
            if entries:
                return _results_from_entries(entries[offset:], "youtube")
        except (OSError, ValueError):
            pass
    return _search("ytsearch", "youtube", query, PAGE_QUOTA, offset)


def search_soundcloud(query: str, page: int = 0) -> list[SearchResult]:
    offset = page * PAGE_QUOTA
    if offset >= MAX_DEPTH:
        return []
    return _search("scsearch", "soundcloud", query, PAGE_QUOTA, offset)


def search(query: str, page: int = 0) -> list[SearchResult]:
    """YouTube and SoundCloud searched concurrently."""
    with ThreadPoolExecutor(max_workers=2) as pool:
        yt = pool.submit(search_youtube, query, page)
        sc = pool.submit(search_soundcloud, query, page)
    return yt.result() + sc.result()
