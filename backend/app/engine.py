"""Keep yt-dlp current without waiting for a new version of the app.

YouTube changes and yt-dlp answers within days; an app somebody installed in
August is still running August's answer in December. So the desktop app checks
once a day for a newer yt-dlp, and uses it from the next start.

yt-dlp is plain Python, published on PyPI as a zip. A new one is downloaded
into the app's data folder, checked against the SHA-256 PyPI lists for it, and
only trusted after a separate process has imported it and loaded its YouTube
extractor. Anything short of that and the bundled copy stays in use. Deleting
the folder is always a safe way back.
"""

import hashlib
import io
import json
import os
import re
import shutil
import subprocess
import sys
import threading
import time
import zipfile
from pathlib import Path

from . import net

_PYPI = "https://pypi.org/pypi/yt-dlp/json"
_CHECK_SECONDS = 24 * 3600
_MAX_BYTES = 30 * 1024 * 1024


def folder() -> Path | None:
    """Where updates live. Unset means this deployment does not update itself:
    a container is replaced, not modified."""
    path = os.getenv("UNSTREAM_ENGINE_DIR", "")
    return Path(path) if path else None


def _version(text: str) -> tuple[int, ...]:
    return tuple(int(n) for n in re.findall(r"\d+", text))


def _state(root: Path) -> dict:
    try:
        state = json.loads((root / "engine.json").read_text())
        return state if isinstance(state, dict) else {}
    except (OSError, ValueError):
        return {}


def _write_state(root: Path, state: dict) -> None:
    temp = root / "engine.json.tmp"
    temp.write_text(json.dumps(state))
    os.replace(temp, root / "engine.json")


def bundled_version() -> str:
    from importlib import metadata

    try:
        return metadata.version("yt-dlp")
    except metadata.PackageNotFoundError:
        return os.getenv("UNSTREAM_BUNDLED_YTDLP", "0")


def activate() -> str | None:
    """Put the downloaded yt-dlp ahead of the bundled one. Call before anything
    imports yt_dlp. Returns the version in use, or None for the bundled one."""
    root = folder()
    if root is None:
        return None
    version = _state(root).get("version")
    if not isinstance(version, str) or not re.fullmatch(r"[\d.]+", version):
        return None
    path = root / version
    if not (path / "yt_dlp" / "__init__.py").is_file():
        return None
    if _version(version) <= _version(bundled_version()):
        shutil.rmtree(path, ignore_errors=True)  # the app itself has caught up
        return None
    sys.path.insert(0, str(path))
    return version


def check(path: str) -> None:
    """Runs in a process of its own: can this copy do the job? Raises if not."""
    sys.path.insert(0, path)
    import yt_dlp

    if not Path(yt_dlp.__file__).resolve().is_relative_to(Path(path).resolve()):
        raise RuntimeError("imported the bundled copy instead")
    with yt_dlp.YoutubeDL({"quiet": True}) as ydl:
        for name in ("Youtube", "YoutubeSearch", "Soundcloud"):
            ydl.get_info_extractor(name).ie_key()


def _passes(path: Path) -> bool:
    # Frozen, the executable is the launcher itself; from source it is Python.
    command = (
        [sys.executable, "--check-engine", str(path)]
        if getattr(sys, "frozen", False)
        else [sys.executable, "-c", "import sys; from app import engine; engine.check(sys.argv[1])", str(path)]
    )
    flags = {"creationflags": 0x08000000} if sys.platform == "win32" else {}
    try:
        done = subprocess.run(command, capture_output=True, timeout=120, check=False, **flags)
    except (OSError, subprocess.TimeoutExpired):
        return False
    return done.returncode == 0


def update(current: str) -> str | None:
    """Fetch a newer yt-dlp if there is one. Returns the version that will be
    used from the next start, or None if nothing changed."""
    root = folder()
    if root is None:
        return None
    root.mkdir(parents=True, exist_ok=True)
    state = _state(root)
    if time.time() - state.get("checked_at", 0) < _CHECK_SECONDS:
        return None

    info = json.loads(net.fetch_steady(_PYPI))
    latest = info["info"]["version"]
    state["checked_at"] = time.time()
    if _version(latest) <= max(_version(current), _version(state.get("version") or "0")) or (
        latest == state.get("rejected")
    ):
        _write_state(root, state)
        return None

    wheel = next(
        u for u in info["urls"] if u["packagetype"] == "bdist_wheel" and u["filename"].endswith("-none-any.whl")
    )
    if wheel["size"] > _MAX_BYTES or not wheel["url"].startswith("https://files.pythonhosted.org/"):
        raise ValueError("Unexpected yt-dlp package")
    data = net.fetch_steady(wheel["url"], timeout=90, hedge_after=60)
    if hashlib.sha256(data).hexdigest() != wheel["digests"]["sha256"]:
        raise ValueError("The yt-dlp download does not match its checksum")

    target = root / latest
    temp = root / f"{latest}.new"
    shutil.rmtree(temp, ignore_errors=True)
    with zipfile.ZipFile(io.BytesIO(data)) as archive:
        for name in archive.namelist():
            if not (temp / name).resolve().is_relative_to(temp.resolve()):
                raise ValueError("Unsafe path in the yt-dlp package")
        archive.extractall(temp)
    if not _passes(temp):
        shutil.rmtree(temp, ignore_errors=True)
        _write_state(root, state | {"rejected": latest})
        return None
    shutil.rmtree(target, ignore_errors=True)
    os.replace(temp, target)
    previous = state.get("version")
    _write_state(root, state | {"version": latest})
    for old in root.iterdir():
        # The one running now stays until the next update replaces it too.
        if old.is_dir() and old.name not in (latest, previous):
            shutil.rmtree(old, ignore_errors=True)
    return latest


def update_in_background(delay: float = 45.0) -> None:
    """Look for a newer yt-dlp once a day, well after launch, and never let a
    failure to do so matter."""
    if folder() is None:
        return

    def loop() -> None:
        time.sleep(delay)
        while True:
            try:
                from yt_dlp.version import __version__

                update(__version__)
            except Exception:  # noqa: BLE001 — tomorrow is soon enough
                pass
            time.sleep(3600)

    threading.Thread(target=loop, name="engine-update", daemon=True).start()
