"""Starting and stopping Ollama from LoreIQ (step 6.5, D152–D156).

A fake `ollama` program (fake_ollama_serve.py, behind a script named `ollama` on
a temporary PATH) stands in for the real one, so these tests run real child
processes on real ports without Ollama installed.
"""

import asyncio
import os
import socket
import stat
import subprocess
import sys
import time
from collections.abc import AsyncIterator, Callable, Iterator
from pathlib import Path

import httpx2
import pytest
from conftest import BASE_URL, LOCAL_ADDRESS
from fastapi.testclient import TestClient

from loreiq_core import ollama_control
from loreiq_core.app import create_app
from loreiq_core.ollama import OllamaClient
from loreiq_core.ollama_control import (
    ControlError,
    OllamaControl,
    is_local,
    listen_address,
    model_ping,
)

SERVE = Path(__file__).parent / "fake_ollama_serve.py"


def free_port() -> int:
    with socket.socket() as sock:
        sock.bind(("127.0.0.1", 0))
        return sock.getsockname()[1]


def answers(url: str) -> bool:
    try:
        return httpx2.get(f"{url}/api/version", timeout=1).status_code == 200
    except httpx2.TransportError:
        return False


def wait_for(check: Callable[[], bool], seconds: float = 10) -> bool:
    deadline = time.monotonic() + seconds
    while time.monotonic() < deadline:
        if check():
            return True
        time.sleep(0.1)
    return check()


@pytest.fixture
def url() -> str:
    return f"http://127.0.0.1:{free_port()}"


@pytest.fixture
def on_mac(monkeypatch) -> None:
    """Tests run on Linux in CI: LoreIQ believes it's on macOS."""
    monkeypatch.setattr(ollama_control, "this_platform", lambda: "darwin")


@pytest.fixture
def fake_bin(tmp_path, monkeypatch, on_mac) -> Path:
    """An `ollama` on PATH that runs the fake, ahead of any real one; the usual
    install places are emptied so a real Ollama there is never found."""
    folder = tmp_path / "bin"
    folder.mkdir()
    script = folder / "ollama"
    script.write_text(f'#!/bin/sh\nexec "{sys.executable}" "{SERVE}" "$@"\n')
    script.chmod(script.stat().st_mode | stat.S_IXUSR | stat.S_IXGRP | stat.S_IXOTH)
    monkeypatch.setenv("PATH", f"{folder}{os.pathsep}{os.environ['PATH']}")
    monkeypatch.setattr(ollama_control, "CANDIDATES", ())
    return script


@pytest.fixture
def no_bin(tmp_path, monkeypatch, on_mac) -> None:
    empty = tmp_path / "empty"
    empty.mkdir()
    monkeypatch.setenv("PATH", str(empty))
    monkeypatch.setattr(ollama_control, "CANDIDATES", ())


@pytest.fixture
def outside(url) -> Iterator[subprocess.Popen]:
    """An Ollama started outside LoreIQ (in a terminal, say), already answering."""
    env = {**os.environ, "OLLAMA_HOST": listen_address(url)}
    process = subprocess.Popen(
        [sys.executable, str(SERVE), "serve"],
        env=env,
        stdout=subprocess.DEVNULL,
        stderr=subprocess.DEVNULL,
    )
    assert wait_for(lambda: answers(url))
    yield process
    process.terminate()
    process.wait(5)


@pytest.fixture
async def control(url) -> AsyncIterator[OllamaControl]:
    client = OllamaClient(url)
    ctl = OllamaControl(url, model_ping(client), start_timeout=10)
    yield ctl
    await ctl.shutdown()
    await client.aclose()


# --- Helpers -------------------------------------------------------------------------


@pytest.mark.parametrize(
    ("url", "expected"),
    [
        ("http://localhost:11434", "127.0.0.1:11434"),
        ("http://127.0.0.1:12000", "127.0.0.1:12000"),
        ("http://localhost", "127.0.0.1:11434"),
        ("http://[::1]:11500", "[::1]:11500"),
    ],
)
def test_listen_address_is_where_loreiq_looks(url, expected):
    assert listen_address(url) == expected


@pytest.mark.parametrize(
    ("url", "local"),
    [
        ("http://localhost:11434", True),
        ("http://127.0.0.1:11434", True),
        ("http://[::1]:11434", True),
        ("http://192.168.1.20:11434", False),
        ("http://gpu-box.local:11434", False),
    ],
)
def test_only_this_machine_counts_as_local(url, local):
    assert is_local(url) is local


def test_find_binary_falls_back_to_the_usual_places(tmp_path, monkeypatch):
    empty = tmp_path / "empty"
    empty.mkdir()
    monkeypatch.setenv("PATH", str(empty))
    installed = tmp_path / "Ollama.app" / "ollama"
    installed.parent.mkdir()
    installed.write_text("#!/bin/sh\n")
    installed.chmod(0o755)
    not_executable = tmp_path / "plain" / "ollama"
    not_executable.parent.mkdir()
    not_executable.write_text("")
    monkeypatch.setattr(
        ollama_control, "CANDIDATES", (tmp_path / "missing", not_executable, installed)
    )
    assert ollama_control.find_binary() == installed


# --- Start and stop ------------------------------------------------------------------


@pytest.mark.anyio
async def test_start_runs_ollama_serve_and_stop_ends_it(fake_bin, control, url):
    assert control.control() == "available"
    assert not await control.running()

    await control.start()

    assert await control.running()
    assert control.managed
    await control.stop()
    assert not control.managed
    assert not await control.running()


@pytest.mark.anyio
async def test_start_does_nothing_when_ollama_already_answers(fake_bin, outside, control):
    await control.start()

    assert await control.running()
    assert not control.managed  # never started a second one


@pytest.mark.anyio
async def test_stop_leaves_an_ollama_started_outside_loreiq(fake_bin, outside, control, url):
    with pytest.raises(ControlError) as caught:
        await control.stop()

    assert caught.value.status == 409
    assert caught.value.code == "ollama_not_managed"
    assert "outside LoreIQ" in caught.value.message
    assert answers(url)


@pytest.mark.anyio
async def test_a_start_that_never_answers_times_out_and_is_stopped(fake_bin, url, monkeypatch):
    monkeypatch.setenv("FAKE_OLLAMA_SERVE", "hang")
    client = OllamaClient(url)
    ctl = OllamaControl(url, model_ping(client), start_timeout=1)
    try:
        with pytest.raises(ControlError) as caught:
            await ctl.start()
    finally:
        await client.aclose()

    assert caught.value.status == 504
    assert caught.value.code == "ollama_start_timeout"
    assert "within 1 seconds" in caught.value.message
    assert "fake ollama: starting" in caught.value.message
    assert not ctl.managed


@pytest.mark.anyio
async def test_a_start_that_exits_says_why(fake_bin, control, monkeypatch):
    monkeypatch.setenv("FAKE_OLLAMA_SERVE", "exit")

    with pytest.raises(ControlError) as caught:
        await control.start()

    assert caught.value.status == 502
    assert caught.value.code == "ollama_start_failed"
    assert "exited with code 1" in caught.value.message
    assert "address already in use" in caught.value.message
    assert not control.managed


@pytest.mark.anyio
async def test_stop_kills_an_ollama_that_ignores_sigterm(fake_bin, control, monkeypatch):
    monkeypatch.setenv("FAKE_OLLAMA_SERVE", "stubborn")
    monkeypatch.setattr(ollama_control, "STOP_TIMEOUT", 0.5)
    await control.start()

    await control.stop()

    assert not await control.running()


@pytest.mark.anyio
async def test_two_starts_at_once_run_one_ollama(fake_bin, control, monkeypatch):
    spawned = []
    real = asyncio.create_subprocess_exec

    async def counting(*args, **kwargs):
        spawned.append(args)
        return await real(*args, **kwargs)

    monkeypatch.setattr(ollama_control.asyncio, "create_subprocess_exec", counting)

    await asyncio.gather(control.start(), control.start())

    assert len(spawned) == 1
    assert control.managed


@pytest.mark.anyio
async def test_shutdown_stops_the_ollama_loreiq_started(fake_bin, control):
    await control.start()

    await control.shutdown()

    assert not control.managed
    assert not await control.running()


@pytest.mark.anyio
async def test_shutdown_leaves_an_outside_ollama(fake_bin, outside, control, url):
    await control.shutdown()

    assert answers(url)


# --- Where Start can't work ----------------------------------------------------------


@pytest.mark.anyio
async def test_start_without_ollama_installed_says_so(no_bin, control):
    assert control.control() == "not_installed"

    with pytest.raises(ControlError) as caught:
        await control.start()

    assert (caught.value.status, caught.value.code) == (409, "ollama_not_installed")
    assert "https://ollama.com" in caught.value.message


@pytest.mark.anyio
async def test_start_refuses_an_ollama_on_another_machine(fake_bin):
    remote = "http://192.0.2.50:11434"
    ctl = OllamaControl(remote, lambda: asyncio.sleep(0, result=False))

    assert ctl.control() == "remote"
    with pytest.raises(ControlError) as caught:
        await ctl.start()
    assert (caught.value.status, caught.value.code) == (409, "ollama_remote")


@pytest.mark.anyio
async def test_start_is_macos_only(fake_bin, url, monkeypatch):
    monkeypatch.setattr(ollama_control, "this_platform", lambda: "linux")
    ctl = OllamaControl(url, lambda: asyncio.sleep(0, result=False))

    assert ctl.control() == "unsupported"
    with pytest.raises(ControlError) as caught:
        await ctl.start()
    assert (caught.value.status, caught.value.code) == (409, "ollama_unsupported")


# --- The API -------------------------------------------------------------------------


@pytest.fixture
def ollama_app(make_client, url) -> Callable[..., TestClient]:
    """A LoreIQ client whose Ollama URL is the fake's port on this machine."""

    def make(**overrides) -> TestClient:
        return make_client(model=OllamaClient(url), ollama_url=url, **overrides)

    return make


def test_get_reports_a_stopped_ollama_loreiq_can_start(fake_bin, ollama_app, url):
    response = ollama_app().get("/api/ollama")

    assert response.status_code == 200
    assert response.json() == {
        "state": "stopped",
        "managed": False,
        "can_start": True,
        "control": "available",
        "url": url,
    }


def test_start_then_stop_through_the_api(fake_bin, ollama_app, url):
    client = ollama_app()

    started = client.post("/api/ollama/start")
    assert started.status_code == 200
    assert started.json() == {
        "state": "running",
        "managed": True,
        "can_start": True,
        "control": "available",
        "url": url,
    }
    assert answers(url)

    stopped = client.post("/api/ollama/stop")
    assert stopped.status_code == 200
    assert stopped.json()["state"] == "stopped"
    assert stopped.json()["managed"] is False
    assert not answers(url)


def test_an_outside_ollama_reads_as_running_but_not_managed(fake_bin, outside, ollama_app):
    client = ollama_app()

    assert client.get("/api/ollama").json()["state"] == "running"
    refused = client.post("/api/ollama/stop")
    assert refused.status_code == 409
    assert refused.json()["detail"]["code"] == "ollama_not_managed"


def test_a_paired_phone_can_start_but_not_stop(fake_bin, make_device, url):
    phone = make_device(model=OllamaClient(url), ollama_url=url)

    assert phone.post("/api/ollama/start").json()["managed"] is True
    refused = phone.post("/api/ollama/stop")

    assert refused.status_code == 403
    assert refused.json()["detail"]["code"] == "mac_only"
    assert answers(url)  # still running


def test_an_unpaired_device_can_do_neither(fake_bin, make_device, url):
    stranger = make_device(paired=False, model=OllamaClient(url), ollama_url=url)

    assert stranger.post("/api/ollama/start").status_code == 401  # not_paired
    assert not answers(url)


def test_a_failed_start_is_an_api_error(fake_bin, ollama_app, monkeypatch):
    monkeypatch.setenv("FAKE_OLLAMA_SERVE", "exit")

    response = ollama_app().post("/api/ollama/start")

    assert response.status_code == 502
    assert response.json()["detail"]["code"] == "ollama_start_failed"


def test_a_remote_ollama_shows_no_control(fake_bin, make_client):
    client = make_client(ollama_url="http://192.0.2.50:11434")

    body = client.get("/api/ollama").json()
    assert body["can_start"] is False
    assert body["control"] == "remote"
    refused = client.post("/api/ollama/start")
    assert refused.status_code == 409
    assert refused.json()["detail"]["code"] == "ollama_remote"


def test_without_ollama_installed_start_is_unavailable(no_bin, ollama_app, url):
    body = ollama_app().get("/api/ollama").json()

    assert body == {
        "state": "stopped",
        "managed": False,
        "can_start": False,
        "control": "not_installed",
        "url": url,
    }


def test_ollama_stops_when_loreiq_shuts_down(fake_bin, settings, url):
    app = create_app(
        settings.model_copy(update={"ollama_url": url}),
        chat_model=OllamaClient(url),
        watch_vaults=False,
    )
    with TestClient(app, base_url=BASE_URL, client=LOCAL_ADDRESS) as client:
        assert client.post("/api/ollama/start").status_code == 200
        assert answers(url)

    assert not answers(url)


@pytest.mark.anyio
async def test_start_replaces_its_own_child_when_it_stops_answering(fake_bin, url):
    """A child that's alive but fails the check is stopped before a new one starts,
    never left running out of LoreIQ's reach (Codex on #93)."""
    client = OllamaClient(url)
    real_ping = model_ping(client)
    fail_next = []

    async def ping() -> bool:
        if fail_next:
            fail_next.pop()
            return False
        return await real_ping()

    ctl = OllamaControl(url, ping, start_timeout=10)
    try:
        await ctl.start()
        first = ctl._process
        assert first is not None
        fail_next.append(True)

        await ctl.start()

        assert first.returncode is not None  # the first child was stopped
        assert ctl.managed
        assert ctl._process is not first
        assert await ctl.running()
    finally:
        await ctl.shutdown()
        await client.aclose()


@pytest.mark.anyio
async def test_an_ollama_that_never_answers_counts_as_down_quickly(fake_bin, url, monkeypatch):
    """A connection that's accepted but never answered is a failed check, bounded in
    time, not "running" after the client's long read timeout (Codex on #93)."""
    monkeypatch.setattr(ollama_control, "PROBE_TIMEOUT", 0.5)
    hung = subprocess.Popen(
        [sys.executable, str(SERVE), "serve"],
        env={**os.environ, "OLLAMA_HOST": listen_address(url), "FAKE_OLLAMA_SERVE": "mute"},
        stdout=subprocess.DEVNULL,
    )
    client = OllamaClient(url)
    try:
        port = int(url.rsplit(":", 1)[1])
        assert wait_for(lambda: _accepts(port))
        began = time.monotonic()

        assert await model_ping(client)() is False
        assert time.monotonic() - began < 5
    finally:
        hung.kill()
        hung.wait(5)
        await client.aclose()


@pytest.mark.anyio
async def test_a_start_that_never_answers_still_times_out_on_time(fake_bin, url, monkeypatch):
    monkeypatch.setenv("FAKE_OLLAMA_SERVE", "mute")
    monkeypatch.setattr(ollama_control, "PROBE_TIMEOUT", 0.5)
    client = OllamaClient(url)
    ctl = OllamaControl(url, model_ping(client), start_timeout=2)
    began = time.monotonic()
    try:
        with pytest.raises(ControlError) as caught:
            await ctl.start()
    finally:
        await ctl.shutdown()
        await client.aclose()

    assert caught.value.code == "ollama_start_timeout"
    assert time.monotonic() - began < 10


@pytest.mark.anyio
async def test_an_http_error_from_ollama_still_counts_as_up():
    """Ollama answered, just not usefully: it's running."""
    from loreiq_core.models import ModelError

    class Answers:
        async def list_models(self):
            raise ModelError("Ollama said 500")

    assert await model_ping(Answers())() is True


def _accepts(port: int) -> bool:
    try:
        with socket.create_connection(("127.0.0.1", port), timeout=0.5):
            return True
    except OSError:
        return False
