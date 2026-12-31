"""Updating yt-dlp in place, and refusing to when anything is off."""

import hashlib
import io
import json
import sys
import zipfile

import pytest

from app import engine


def _wheel(body: str = "") -> bytes:
    out = io.BytesIO()
    with zipfile.ZipFile(out, "w") as archive:
        archive.writestr("yt_dlp/__init__.py", body)
    return out.getvalue()


@pytest.fixture
def pypi(monkeypatch, tmp_path):
    monkeypatch.setenv("UNSTREAM_ENGINE_DIR", str(tmp_path))
    asked = []

    def publish(version: str, data: bytes, digest: str | None = None):
        info = {
            "info": {"version": version},
            "urls": [
                {
                    "packagetype": "bdist_wheel",
                    "filename": f"yt_dlp-{version}-py3-none-any.whl",
                    "size": len(data),
                    "url": "https://files.pythonhosted.org/yt_dlp.whl",
                    "digests": {"sha256": digest or hashlib.sha256(data).hexdigest()},
                }
            ],
        }

        def fetch(url, *args, **kwargs):
            asked.append(url)
            return json.dumps(info).encode() if url.endswith("json") else data

        monkeypatch.setattr(engine.net, "fetch_steady", fetch)
        return asked

    return publish


def test_a_newer_version_is_used_from_the_next_start(pypi, monkeypatch, tmp_path):
    asked = pypi("2026.12.12", _wheel())
    monkeypatch.setattr(engine, "_passes", lambda path: True)
    monkeypatch.setattr(engine, "bundled_version", lambda: "2026.8.19")
    monkeypatch.setattr(sys, "path", list(sys.path))
    assert engine.activate() is None
    assert engine.update("2026.8.19") == "2026.12.12"
    assert engine.activate() == "2026.12.12"
    assert sys.path[0] == str(tmp_path / "2026.12.12")
    # Once a day is enough.
    asked.clear()
    assert engine.update("2026.8.19") is None and asked == []


def test_an_app_that_caught_up_goes_back_to_its_own_copy(pypi, monkeypatch, tmp_path):
    pypi("2026.12.12", _wheel())
    monkeypatch.setattr(engine, "_passes", lambda path: True)
    engine.update("2026.8.19")
    monkeypatch.setattr(engine, "bundled_version", lambda: "2027.1.2")
    assert engine.activate() is None
    assert not (tmp_path / "2026.12.12").exists()


def test_a_wrong_checksum_is_refused(pypi, tmp_path):
    pypi("2026.12.12", _wheel(), digest="0" * 64)
    with pytest.raises(ValueError, match="checksum"):
        engine.update("2026.8.19")
    assert engine.activate() is None


def test_a_copy_that_does_not_work_is_never_used(pypi, monkeypatch, tmp_path):
    asked = pypi("2026.12.12", _wheel("raise ImportError('needs a newer Python')"))
    assert engine.update("2026.8.19") is None  # the real check, in a real process
    assert engine.activate() is None
    # And it is not downloaded again tomorrow.
    state = json.loads((tmp_path / "engine.json").read_text())
    (tmp_path / "engine.json").write_text(json.dumps(state | {"checked_at": 0}))
    asked.clear()
    engine.update("2026.8.19")
    assert len(asked) == 1


def test_a_server_never_updates_itself(monkeypatch):
    monkeypatch.delenv("UNSTREAM_ENGINE_DIR", raising=False)
    monkeypatch.setattr(engine.net, "fetch_steady", lambda *a, **k: pytest.fail("asked PyPI"))
    assert engine.update("0") is None
    assert engine.activate() is None
