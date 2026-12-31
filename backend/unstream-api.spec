# -*- mode: python ; coding: utf-8 -*-

import sys
from PyInstaller.utils.hooks import (
    collect_all,
    collect_data_files,
    collect_submodules,
    copy_metadata,
)

_STRIP = sys.platform != "win32"

datas = []
binaries = []
hiddenimports = [
    "uvicorn.loops.auto",
    "uvicorn.loops.asyncio",
    "uvicorn.protocols.http.auto",
    "uvicorn.protocols.http.h11_impl",
    "uvicorn.protocols.http.httptools_impl",
    "uvicorn.lifespan.on",
    "uvicorn.lifespan.off",
    "uvicorn.logging",
    "sqlite3",
]

# Only bundle non-Python data assets (CA bundle + yt-dlp JS challenge solvers)
# instead of `collect_all` on every package, which previously copied 1,300+
# loose `.py` files into `_internal/` duplicating `PYZ-00.pyz` and slowing
# cold startup / AV scans.
datas += collect_data_files("certifi")
datas += collect_data_files("yt_dlp", includes=["**/*.js"])
hiddenimports += collect_submodules("yt_dlp")
# `engine.py` compares versions before importing yt-dlp, so the version has to
# be readable without it.
datas += copy_metadata("yt-dlp")
# A newer yt-dlp runs from the app's data folder on top of this bundle, and may
# use a corner of the standard library today's does not.
hiddenimports += [
    "asyncio", "concurrent.futures", "ctypes.util", "curses", "dataclasses", "email.utils",
    "fileinput", "graphlib", "html.parser", "http.cookiejar", "importlib.metadata",
    "importlib.resources", "ipaddress", "netrc", "optparse", "plistlib", "secrets", "statistics",
    "tomllib", "xml.etree.ElementTree", "zipimport",
]
hiddenimports += collect_submodules("mutagen")

# yt-dlp discovers plugins by scanning the `yt_dlp_plugins` namespace package.
pkg_datas, pkg_binaries, pkg_hidden = collect_all("yt_dlp_plugins")
datas += pkg_datas
binaries += pkg_binaries
hiddenimports += pkg_hidden

a = Analysis(
    ['launcher.py'],
    pathex=['.'],
    binaries=binaries,
    datas=datas,
    hiddenimports=hiddenimports,
    hookspath=[],
    hooksconfig={},
    runtime_hooks=[],
    # CI installs the dev group so PyInstaller itself is available, and
    # Analysis then collects whatever it finds importable. Exclude unused
    # dev tools and uvicorn[standard] extras (launcher.py pins loop="asyncio"
    # and ws="none").
    excludes=[
        'tkinter',
        'PIL',
        'pytest',
        '_pytest',
        'PyInstaller',
        'httpx2',
        'setuptools',
        'pip',
        'uvloop',
        'watchfiles',
        'yaml',
        'websockets',
    ],
    noarchive=False,
    optimize=1,
)
pyz = PYZ(a.pure)

exe = EXE(
    pyz,
    a.scripts,
    [],
    exclude_binaries=True,
    name='unstream-api',
    debug=False,
    bootloader_ignore_signals=False,
    strip=_STRIP,
    upx=False,
    console=True,
    disable_windowed_traceback=False,
    argv_emulation=False,
    target_arch=None,
    codesign_identity=None,
    entitlements_file=None,
)

coll = COLLECT(
    exe,
    a.binaries,
    a.datas,
    strip=_STRIP,
    upx=False,
    upx_exclude=[],
    name='unstream-api',
)
