"""Outbound networking every provider shares: certificates, pooled HTTP with
keep-alive + gzip, proxy routing, and a connection check the desktop settings
page can run.

Every metadata provider in this package goes through `fetch_bytes()` (or plain
`urlopen`), and yt-dlp opens its own connections. Both are routed from here, so
"use my VPN's proxy" is one setting instead of a flag threaded through each
module.

Three modes, configured by UNSTREAM_PROXY at start and by /api/desktop/config
at runtime:

  system  follow the OS proxy settings, checked live (default)
  off     connect directly, ignoring any system proxy
  <url>   http://host:port or socks5://host:port, for everything
"""

import collections
import functools
import gzip
import http.client
import os
import shutil
import socket
import ssl
import threading
import time
import urllib.request
import zlib
from concurrent.futures import FIRST_COMPLETED, Future, ThreadPoolExecutor, wait
from urllib.error import HTTPError, URLError
from urllib.parse import unquote, urljoin, urlsplit

SYSTEM = "system"
OFF = "off"

_ca_ready = False
_ca_lock = threading.Lock()
_ssl_ctx: ssl.SSLContext | None = None


def _ensure_ca_bundle() -> None:
    """Hand OpenSSL a CA bundle it can actually find (initialized lazily).

    The frozen desktop sidecar carries an OpenSSL whose default certificate
    path was baked in on the build machine. For the Intel macOS build that is
    python.org's framework directory, which does not exist on a user's Mac, so
    every HTTPS request failed certificate verification — search and download
    both, VPN or not. certifi ships the bundle inside the app instead. Set
    only when unset, so an operator's own SSL_CERT_FILE still wins; OpenSSL
    keeps loading the system store alongside it on Windows and Linux.
    """
    global _ca_ready
    if _ca_ready:
        return
    with _ca_lock:
        if _ca_ready:
            return
        if not os.environ.get("SSL_CERT_FILE"):
            try:
                import certifi

                os.environ["SSL_CERT_FILE"] = certifi.where()
            except ImportError:
                pass
        _ca_ready = True


def _get_ssl_context() -> ssl.SSLContext:
    global _ssl_ctx
    if _ssl_ctx is not None:
        return _ssl_ctx
    _ensure_ca_bundle()
    with _ca_lock:
        if _ssl_ctx is None:
            _ssl_ctx = ssl.create_default_context()
        return _ssl_ctx


def normalize(value: str) -> str:
    """Canonical form of a proxy setting: "system", "off", or a proxy URL.

    Raises ValueError for anything that is none of those.
    """
    raw = (value or "").strip()
    lowered = raw.lower()
    if lowered in ("", SYSTEM, "auto", "automatic"):
        return SYSTEM
    if lowered in (OFF, "none", "direct"):
        return OFF
    if "://" not in raw:
        raw = f"http://{raw}"
    parts = urlsplit(raw)
    scheme = parts.scheme.lower()
    # A VPN client's proxy is where names have to be resolved too. Resolving
    # locally is exactly what DNS filtering intercepts, so plain socks5:// would
    # connect to the filter's answer instead of the site.
    scheme = {"socks5": "socks5h", "socks4": "socks4a", "socks": "socks5h"}.get(scheme, scheme)
    if scheme not in ("http", "socks4a", "socks5h"):
        raise ValueError("Proxy must be http:// or socks5://")
    try:
        port = parts.port
    except ValueError:
        port = None
    if not parts.hostname or not port:
        raise ValueError("Proxy needs a host and a port, like 127.0.0.1:10809")
    auth = parts.netloc.rpartition("@")[0]
    host = f"[{parts.hostname}]" if ":" in parts.hostname else parts.hostname
    return f"{scheme}://{auth + '@' if auth else ''}{host}:{port}"


_lock = threading.Lock()
_setting = SYSTEM
_proxy_gen = 0


def configure(value: str) -> str:
    """Switch the proxy for every request from now on. Returns the setting."""
    global _setting, _proxy_gen
    cleaned = normalize(value)
    with _lock:
        if _setting != cleaned:
            _setting = cleaned
            _proxy_gen += 1
            _clear_pool()
    return cleaned


def setting() -> str:
    return _setting


def proxy_generation() -> int:
    """Changes whenever the proxy setting does: a new route out, and so a new
    address as far as any service is concerned."""
    return _proxy_gen


# Cache OS-level proxy discovery (_scproxy on macOS / registry on Windows) for
# a short window so bursts of 11+ parallel search requests don't hammer the OS
# config daemon on every call. Environment proxy vars are always read live.
_SYS_PROXY_TTL = 2.0
_sys_proxy_lock = threading.Lock()
_sys_proxy_cached: tuple[float, dict[str, str]] = (0.0, {})


def _os_proxies() -> dict[str, str]:
    global _sys_proxy_cached
    # Env vars are O(1) in-process dict reads and may be toggled live (or in tests).
    env = urllib.request.getproxies_environment()
    if env:
        return env
    now = time.monotonic()
    ts, cached = _sys_proxy_cached
    if now - ts < _SYS_PROXY_TTL:
        return cached
    with _sys_proxy_lock:
        ts, cached = _sys_proxy_cached
        if now - ts < _SYS_PROXY_TTL:
            return cached
        fresh = urllib.request.getproxies()
        _sys_proxy_cached = (time.monotonic(), fresh)
        return fresh


def _system_proxy_for(url: str) -> str | None:
    """What the OS proxy settings say to use for `url`."""
    parts = urlsplit(url)
    proxies = _os_proxies()
    if not proxies:
        return None
    if parts.hostname and urllib.request.proxy_bypass(parts.hostname):
        return None
    return proxies.get(parts.scheme) or proxies.get("all") or None


def proxy_for(url: str) -> str | None:
    current = _setting
    if current == OFF:
        return None
    if current == SYSTEM:
        return _system_proxy_for(url)
    return current


def ytdlp_proxy() -> str | None:
    """The `proxy` option for yt-dlp. None leaves it to read the system
    settings itself, which it does per YoutubeDL instance."""
    current = _setting
    if current == SYSTEM:
        return None
    if current == OFF:
        return ""
    return current


# --------------------------------------------------------------------------
# SOCKS & urllib routing


def _socks_socket(proxy: str, host: str, port: int, timeout) -> socket.socket:
    from yt_dlp.socks import ProxyType, sockssocket

    parts = urlsplit(proxy)
    scheme = parts.scheme.lower()
    kind = {
        "socks4": ProxyType.SOCKS4,
        "socks4a": ProxyType.SOCKS4A,
        "socks5": ProxyType.SOCKS5,
        "socks5h": ProxyType.SOCKS5,
    }[scheme]
    sock = sockssocket()
    sock.setproxy(
        kind,
        parts.hostname,
        parts.port or 1080,
        rdns=scheme in ("socks4a", "socks5h"),
        username=unquote(parts.username) if parts.username else None,
        password=unquote(parts.password) if parts.password else None,
    )
    if isinstance(timeout, (int, float)):
        sock.settimeout(timeout)
    try:
        sock.connect((host, port))
    except BaseException:
        sock.close()
        raise
    return sock


class _SocksHTTPConnection(http.client.HTTPConnection):
    def __init__(self, *args, proxy: str, **kwargs):
        super().__init__(*args, **kwargs)
        self._socks_proxy = proxy

    def connect(self):
        self.sock = _socks_socket(self._socks_proxy, self.host, self.port, self.timeout)


class _SocksHTTPSConnection(http.client.HTTPSConnection):
    def __init__(self, *args, proxy: str, **kwargs):
        super().__init__(*args, **kwargs)
        self._socks_proxy = proxy

    def connect(self):
        sock = _socks_socket(self._socks_proxy, self.host, self.port, self.timeout)
        self.sock = self._context.wrap_socket(sock, server_hostname=self.host)


class _Router(urllib.request.ProxyHandler):
    """Picks the proxy per request from the live setting.

    Handlers are created lazily on first outbound request so importing `net`
    doesn't load OpenSSL's CA bundle at process startup.
    """

    handler_order = 100

    def __init__(self):
        super().__init__({})
        self._http: urllib.request.HTTPHandler | None = None
        self._https: urllib.request.HTTPSHandler | None = None

    def _get_http(self) -> urllib.request.HTTPHandler:
        if self._http is None:
            self._http = urllib.request.HTTPHandler()
        return self._http

    def _get_https(self) -> urllib.request.HTTPSHandler:
        if self._https is None:
            self._https = urllib.request.HTTPSHandler(context=_get_ssl_context())
        return self._https

    def _route(self, req):
        proxy = proxy_for(req.full_url)
        if not proxy:
            return None
        scheme = urlsplit(proxy).scheme.lower()
        if scheme.startswith("socks"):
            if req.type == "https":
                conn = functools.partial(_SocksHTTPSConnection, proxy=proxy)
                return self._get_https().do_open(conn, req)
            conn = functools.partial(_SocksHTTPConnection, proxy=proxy)
            return self._get_http().do_open(conn, req)
        return self.proxy_open(req, proxy, req.type)

    def http_open(self, req):
        return self._route(req)

    def https_open(self, req):
        _ensure_ca_bundle()
        return self._route(req)


urllib.request.install_opener(urllib.request.build_opener(_Router()))


# --------------------------------------------------------------------------
# Pooled HTTP/1.1 keep-alive + gzip client

_POOL_MAX_PER_HOST = 16
_POOL_IDLE_TTL = 45.0
_pool_lock = threading.Lock()
# (scheme, host, port, proxy) -> deque[(conn, last_used_monotonic, gen)]
_pool: dict[tuple[str, str, int, str | None], collections.deque] = {}


def _clear_pool() -> None:
    with _pool_lock:
        conns = [entry[0] for q in _pool.values() for entry in q]
        _pool.clear()
    for conn in conns:
        try:
            conn.close()
        except Exception:
            pass


def _make_connection(
    scheme: str, host: str, port: int, proxy: str | None, timeout: float
) -> tuple[http.client.HTTPConnection, bool]:
    """Create a fresh HTTPConnection. Returns (conn, is_http_forward_proxy)."""
    if proxy:
        p = urlsplit(proxy)
        pscheme = p.scheme.lower()
        if pscheme.startswith("socks"):
            if scheme == "https":
                return (
                    _SocksHTTPSConnection(
                        host, port, proxy=proxy, timeout=timeout, context=_get_ssl_context()
                    ),
                    False,
                )
            return _SocksHTTPConnection(host, port, proxy=proxy, timeout=timeout), False
        # HTTP proxy
        phost = p.hostname or ""
        pport = p.port or 80
        proxy_headers: dict[str, str] = {}
        if p.username is not None:
            import base64

            creds = f"{unquote(p.username)}:{unquote(p.password or '')}".encode("utf-8")
            proxy_headers["Proxy-Authorization"] = "Basic " + base64.b64encode(creds).decode("ascii")
        if scheme == "https":
            conn = http.client.HTTPSConnection(
                phost, pport, timeout=timeout, context=_get_ssl_context()
            )
            conn.set_tunnel(host, port, headers=proxy_headers or None)
            return conn, False
        conn = http.client.HTTPConnection(phost, pport, timeout=timeout)
        conn._unstream_proxy_headers = proxy_headers  # type: ignore[attr-defined]
        return conn, True

    if scheme == "https":
        return (
            http.client.HTTPSConnection(
                host, port, timeout=timeout, context=_get_ssl_context()
            ),
            False,
        )
    return http.client.HTTPConnection(host, port, timeout=timeout), False


def _acquire_conn(
    key: tuple[str, str, int, str | None], timeout: float
) -> tuple[http.client.HTTPConnection, bool, bool]:
    """Pop an idle connection or open a new one. Returns (conn, reused, is_fwd_proxy)."""
    scheme, host, port, proxy = key
    now = time.monotonic()
    gen = _proxy_gen
    with _pool_lock:
        q = _pool.get(key)
        while q:
            conn, used_at, conn_gen, is_fwd = q.pop()
            if conn_gen == gen and (now - used_at) < _POOL_IDLE_TTL and conn.sock is not None:
                try:
                    conn.sock.settimeout(timeout)
                    conn.timeout = timeout
                    return conn, True, is_fwd
                except OSError:
                    pass
            try:
                conn.close()
            except Exception:
                pass
    conn, is_fwd = _make_connection(scheme, host, port, proxy, timeout)
    return conn, False, is_fwd


def _release_conn(
    key: tuple[str, str, int, str | None],
    conn: http.client.HTTPConnection,
    is_fwd: bool,
    gen: int,
) -> None:
    if gen != _proxy_gen or conn.sock is None:
        try:
            conn.close()
        except Exception:
            pass
        return
    with _pool_lock:
        q = _pool.setdefault(key, collections.deque())
        while len(q) >= _POOL_MAX_PER_HOST:
            old = q.popleft()[0]
            try:
                old.close()
            except Exception:
                pass
        q.append((conn, time.monotonic(), gen, is_fwd))


def _decompress(data: bytes, encoding: str) -> bytes:
    enc = (encoding or "").strip().lower()
    if not enc or enc == "identity":
        return data
    if enc == "gzip":
        return gzip.decompress(data)
    if enc == "deflate":
        try:
            return zlib.decompress(data)
        except zlib.error:
            return zlib.decompress(data, -zlib.MAX_WBITS)
    return data


def fetch_bytes(
    url: str,
    headers: dict[str, str] | None = None,
    timeout: float = 15.0,
    max_redirects: int = 5,
    *,
    fresh: bool = False,
    method: str = "GET",
    body: bytes | None = None,
) -> bytes:
    """Pooled HTTP/1.1 request with keep-alive, gzip decompression, redirects and
    live proxy routing. Raises HTTPError / URLError like urllib.request.urlopen.

    `fresh` skips the idle pool: a retry after a stall must not be handed
    another socket that went quiet for the same reason."""
    current_url = url
    req_method = method.upper()
    req_body = body
    for _ in range(max_redirects + 1):
        parts = urlsplit(current_url)
        scheme = parts.scheme.lower()
        if scheme not in ("http", "https"):
            raise URLError(f"Unsupported scheme: {scheme}")
        host = parts.hostname or ""
        port = parts.port or (443 if scheme == "https" else 80)
        proxy = proxy_for(current_url)
        key = (scheme, host, port, proxy)

        req_headers = {
            "Accept-Encoding": "gzip, deflate",
            "Connection": "keep-alive",
        }
        if headers:
            req_headers.update(headers)
        if req_body is not None and not any(k.lower() == "content-length" for k in req_headers):
            req_headers["Content-Length"] = str(len(req_body))

        # Retry once transparently if a reused keep-alive socket went stale.
        for attempt in (0, 1):
            gen = _proxy_gen
            if fresh:
                conn, is_fwd = _make_connection(scheme, host, port, proxy, timeout)
                reused = False
            else:
                conn, reused, is_fwd = _acquire_conn(key, timeout)
            try:
                target = (
                    current_url
                    if is_fwd
                    else (parts.path or "/") + (f"?{parts.query}" if parts.query else "")
                )
                send_headers = req_headers
                extra_proxy_hdrs = getattr(conn, "_unstream_proxy_headers", None)
                if is_fwd and extra_proxy_hdrs:
                    send_headers = {**req_headers, **extra_proxy_hdrs}
                conn.request(req_method, target, body=req_body, headers=send_headers)
                resp = conn.getresponse()
                resp_body = resp.read()
                status = resp.status
                reason = resp.reason
                resp_headers = resp.headers
                will_close = resp.will_close
            except (
                http.client.RemoteDisconnected,
                http.client.BadStatusLine,
                http.client.CannotSendRequest,
                BrokenPipeError,
                ConnectionResetError,
            ) as exc:
                try:
                    conn.close()
                except Exception:
                    pass
                if reused and attempt == 0:
                    continue
                raise URLError(exc) from exc
            except OSError as exc:
                try:
                    conn.close()
                except Exception:
                    pass
                raise URLError(exc) from exc

            if will_close:
                try:
                    conn.close()
                except Exception:
                    pass
            else:
                _release_conn(key, conn, is_fwd, gen)

            if status in (301, 302, 303, 307, 308):
                loc = resp_headers.get("Location")
                if loc:
                    current_url = urljoin(current_url, loc)
                    if status in (301, 302, 303) and req_method != "GET":
                        req_method = "GET"
                        req_body = None
                    break
            if status >= 400:
                raise HTTPError(current_url, status, reason, resp_headers, None)
            return _decompress(resp_body, resp_headers.get("Content-Encoding", ""))
        else:
            raise URLError("Connection failed")
    raise URLError("Too many redirects")


# --------------------------------------------------------------------------
# Fetching over a connection that stalls

# Enough for every download worker to have its segments in flight, with room
# for the duplicates a stall starts.
_race_pool = ThreadPoolExecutor(max_workers=64, thread_name_prefix="net-race")

# Answers worth asking for again. Any other 4xx is the server's final word.
_RETRY_STATUS = {408, 425, 429, 500, 502, 503, 504}


def fetch_steady(
    url: str,
    headers: dict[str, str] | None = None,
    *,
    timeout: float = 12.0,
    hedge_after: float = 2.5,
    attempts: int = 4,
    method: str = "GET",
    body: bytes | None = None,
) -> bytes:
    """`fetch_bytes` for a network that drops and stalls.

    A connection through a VPN or a filtered network does not usually fail; it
    goes quiet, and waiting out the full timeout is what made one lost packet
    cost fifteen seconds. So when an answer has not arrived after
    `hedge_after` seconds a second request starts on a new connection, and
    whichever finishes first wins. An attempt that fails outright is replaced
    at once, after a short pause that lets a DNS or VPN blip pass.

    Only for idempotent requests that are safe to repeat, which is every
    read-only GET or JSON query POST made here.
    """
    started = 0
    running: set[Future] = set()
    last: Exception | None = None
    pause = 0.0
    deadline = time.monotonic() + timeout * 2.5

    def attempt(delay: float, fresh: bool) -> bytes:
        if delay:
            time.sleep(delay)
        return fetch_bytes(url, headers, timeout, fresh=fresh, method=method, body=body)

    while True:
        if started < attempts and time.monotonic() < deadline:
            running.add(_race_pool.submit(attempt, pause, started > 0))
            started += 1
            pause = 0.0
        if not running:
            raise last or URLError("Connection failed")
        more_to_start = started < attempts
        # Each further duplicate waits longer: slow is not the same as stuck,
        # and doubling the load on a slow line makes it slower.
        done, _ = wait(
            running,
            timeout=hedge_after * started if more_to_start else timeout,
            return_when=FIRST_COMPLETED,
        )
        for future in done:
            running.discard(future)
            try:
                return future.result()
            except HTTPError as exc:
                if exc.code not in _RETRY_STATUS:
                    raise
                last, pause = exc, 0.4 * started
            except OSError as exc:
                last, pause = exc, 0.3 * started
        if not done and not more_to_start:
            raise last or URLError(TimeoutError("timed out"))


# --------------------------------------------------------------------------
# Finding the VPN's proxy


# Local ports the common desktop VPN clients listen on out of the box:
# v2rayN, Clash / Clash Verge, NekoRay, Hiddify, V2RayU, v2rayA, Surge, Privoxy.
COMMON_PORTS = (
    10809, 10808, 7890, 7897, 7891, 2080, 2081, 12334, 1087, 1086,
    20171, 20170, 6152, 6153, 8118, 1080, 8889,
)


def _speaks_http_proxy(port: int) -> bool:
    # CONNECT rather than GET: an ordinary local web server answers any GET,
    # and only a proxy answers CONNECT with a 200.
    try:
        with socket.create_connection(("127.0.0.1", port), timeout=0.5) as sock:
            sock.settimeout(4)
            sock.sendall(b"CONNECT www.gstatic.com:443 HTTP/1.1\r\nHost: www.gstatic.com:443\r\n\r\n")
            head = sock.recv(64)
    except OSError:
        return False
    return head.startswith(b"HTTP/") and head[9:12] == b"200"


def _speaks_socks5(port: int) -> bool:
    try:
        with socket.create_connection(("127.0.0.1", port), timeout=0.5) as sock:
            sock.settimeout(2)
            sock.sendall(b"\x05\x01\x00")
            return sock.recv(2) == b"\x05\x00"
    except OSError:
        return False


def _probe_port(port: int) -> str | None:
    try:
        socket.create_connection(("127.0.0.1", port), timeout=0.3).close()
    except OSError:
        return None
    if _speaks_http_proxy(port):
        return f"http://127.0.0.1:{port}"
    if _speaks_socks5(port):
        return f"socks5h://127.0.0.1:{port}"
    return None


def detect_system() -> str | None:
    """The proxy the OS settings name for HTTPS right now, if any."""
    return _system_proxy_for("https://www.youtube.com/")


def detect() -> dict:
    """Proxies a VPN client is serving on this machine, plus what the OS says."""
    with ThreadPoolExecutor(max_workers=len(COMMON_PORTS)) as pool:
        found = [url for url in pool.map(_probe_port, COMMON_PORTS) if url]
    return {"found": found, "system": detect_system()}


# --------------------------------------------------------------------------
# Connection check

_USER_AGENT = (
    "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) "
    "AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0 Safari/537.36"
)


def _soundcloud_api() -> None:
    # The site itself loads fine from addresses whose API calls come back 401
    # (VPN exits, mostly), so a check of soundcloud.com would pass while every
    # SoundCloud search and link failed. The API is what the app uses.
    from . import soundcloud

    soundcloud._api("/search/tracks", q="music", limit=1)


def _youtube_plays() -> None:
    # YouTube's own "am I online" address answers everybody, including the VPN
    # exits it will not play a single song to. Green here has to mean songs.
    from . import ytdlp

    ytdlp.check_access()


SERVICES = (
    ("deezer", "https://api.deezer.com/genre/0"),
    ("itunes", "https://itunes.apple.com/search?term=music&limit=1"),
    ("soundcloud", _soundcloud_api),
    ("youtube", _youtube_plays),
)


def failure_kind(exc: BaseException, url: str) -> str:
    """Bucket a connection failure into something a person can act on."""
    from yt_dlp.socks import ProxyError as SocksError

    reason = exc.reason if isinstance(exc, URLError) else exc
    if isinstance(reason, str):
        kind = error_kind(reason)
        return kind if kind not in (None, "other") else "network"
    if isinstance(reason, ssl.SSLCertVerificationError):
        return "tls"
    if isinstance(reason, SocksError):
        return "proxy"
    if isinstance(reason, socket.gaierror):
        return "dns"
    if isinstance(reason, (TimeoutError, socket.timeout)):
        return "timeout"
    if isinstance(reason, ConnectionRefusedError):
        # With a proxy in the path, the refusal is the proxy's: the VPN app
        # is closed, or listening on another port.
        return "proxy" if proxy_for(url) else "refused"
    # A reset in the middle of the TLS handshake is what SNI filtering looks
    # like from this side, so it reads as "blocked", not as a flaky network.
    if isinstance(reason, (ConnectionResetError, ssl.SSLError, http.client.RemoteDisconnected)):
        return "blocked"
    return "network"


def _check_one(name: str, target) -> dict:
    started = time.monotonic()
    result = {"id": name, "ok": False, "ms": None, "error": None, "status": None}
    url = target if isinstance(target, str) else f"https://{name}.invalid/"
    try:
        if callable(target):
            target()
        else:
            req = urllib.request.Request(url, headers={"User-Agent": _USER_AGENT})
            with urllib.request.urlopen(req, timeout=10) as resp:
                resp.read(1024)
                result["status"] = resp.status
        result["ok"] = True
    except Exception as exc:  # noqa: BLE001 — every failure is a finding here
        # Providers wrap what urllib raised; the cause is the useful part.
        cause = exc if isinstance(exc, URLError) else (exc.__cause__ or exc)
        if isinstance(cause, PermissionError) and error_kind(str(cause)) == "bot_check":
            result["error"] = "bot_check"
            result["ms"] = int((time.monotonic() - started) * 1000)
            return result
        if isinstance(cause, HTTPError):
            # Reached the service, which then said no — a region or VPN
            # address block, usually.
            result["status"] = cause.code
            result["error"] = "refused_by_service"
        else:
            result["error"] = failure_kind(cause, url)
    result["ms"] = int((time.monotonic() - started) * 1000)
    return result


def check_services() -> list[dict]:
    with ThreadPoolExecutor(max_workers=len(SERVICES)) as pool:
        return list(pool.map(lambda pair: _check_one(*pair), SERVICES))


def tools() -> dict:
    from . import ytdlp

    return {
        "ffmpeg": shutil.which("ffmpeg") is not None,
        "js_runtime": ytdlp._js_runtime(),
    }


# --------------------------------------------------------------------------
# Reading a failure message

_NETWORK_NEEDLES = (
    "timed out",
    "timeout",
    "connection refused",
    "connection reset",
    "connection aborted",
    "network is unreachable",
    "no route to host",
    "getaddrinfo failed",
    "name or service not known",
    "nodename nor servname",
    "temporary failure in name resolution",
    "unable to download webpage",
    "unable to download api page",
    "remote end closed",
    "tunnel connection failed",
    "eof occurred in violation of protocol",
    "unexpected_eof",
    "could not reach",
    "proxyerror",
    "socks",
)


def error_kind(message: str | None) -> str | None:
    """What kind of failure a download or search error message describes.

    The UI turns this into a sentence, and into a pointer at the setting that
    fixes it; the raw message stays in `error` for anyone who needs it.
    """
    if not message:
        return None
    text = message.lower()
    if "not a bot" in text or "sign in to confirm" in text or "login_required" in text:
        return "bot_check"
    if "certificate verify failed" in text or "certificate_verify_failed" in text:
        return "tls"
    if "cookie" in text:
        return "cookies"
    if any(needle in text for needle in _NETWORK_NEEDLES):
        return "network"
    if "ffmpeg" in text:
        return "encoding"
    if "no full-length match" in text or "no results found" in text or "no audio file" in text or "no video formats" in text:
        return "not_found"
    return "other"


# Applied once the rest of the module exists: configure() swaps the connection
# pool, whose state and _clear_pool() are defined further down this file.
try:
    configure(os.getenv("UNSTREAM_PROXY", ""))
except ValueError:
    pass  # a malformed saved value must not keep the sidecar from starting
