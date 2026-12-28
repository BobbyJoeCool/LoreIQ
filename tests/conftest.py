"""Shared fixtures: settings in a temporary data folder, the fake Ollama, and started
TestClients for the app."""

from collections.abc import AsyncIterator, Callable, Iterator
from contextlib import ExitStack

import httpx2
import pytest
from fastapi.testclient import TestClient
from pydantic import SecretStr

import fake_ollama
from loreiq_core import access, pack
from loreiq_core.app import create_app
from loreiq_core.hailiq import HailIQClient
from loreiq_core.models import ChatModel
from loreiq_core.ollama import OllamaClient
from loreiq_core.settings import Settings

FAKE_OLLAMA_URL = "http://fake-ollama"
LOCAL_ADDRESS = ("127.0.0.1", 50000)
# A Host the access check accepts (access.py); TestClient's default "testserver" isn't.
BASE_URL = "http://127.0.0.1"
# Another device on the home network, and this Mac's address there: documentation
# ranges (RFC 5737), so neither is ever the real machine running the tests.
REMOTE_ADDRESS = ("203.0.113.20", 50000)
MAC_LAN_ADDRESS = "192.0.2.10"
MAC_NAME = "loreiq-test.local"


@pytest.fixture(autouse=True)
def fresh_pack():
    """The active pack is process-wide: start each test without one, so a test
    that activates another pack can't leak it into the next."""
    pack._active = None
    yield
    pack._active = None


@pytest.fixture
def settings(tmp_path, monkeypatch) -> Settings:
    """Settings isolated from the developer's environment and .env file,
    pointed at the fake Ollama and its model. HailIQ is off, even when the developer's
    shell sets it up: no test may reach the real one."""
    monkeypatch.delenv("HAILIQ_BASE_URL", raising=False)
    monkeypatch.delenv("HAILIQ_KEY", raising=False)
    return Settings(
        _env_file=None,
        data_dir=tmp_path / "data",
        ui_dir=tmp_path / "ui",
        ollama_url=FAKE_OLLAMA_URL,
        prep_model=fake_ollama.MODEL,
        live_model=fake_ollama.MODEL,
        embed_model=fake_ollama.EMBED_MODEL,
    )


def fake_ollama_transport() -> httpx2.ASGITransport:
    """Talks to the fake Ollama in-process: no port, no server."""
    return httpx2.ASGITransport(app=fake_ollama.app)


@pytest.fixture
def make_client(settings) -> Iterator[Callable[..., TestClient]]:
    """Build a started TestClient (its startup has run, so the database is migrated)
    for an app whose Ollama client uses the given transport (the fake Ollama by
    default) and settings overrides. Each app is shut down after the test."""
    with ExitStack() as stack:

        def make(
            transport: httpx2.AsyncBaseTransport | None = None,
            model: ChatModel | None = None,
            address: tuple[str, int] = LOCAL_ADDRESS,
            watch_vaults: bool = False,
            hailiq: HailIQClient | None = None,
            **overrides,
        ) -> TestClient:
            """`model` replaces the Ollama client outright (a test double); `address`
            is where requests come from (this Mac by default); `watch_vaults` turns
            on the vault watcher, off so its imports don't race a test's own; `hailiq`
            sets HailIQ up, with this client."""
            app_settings = settings.model_copy(update=overrides)
            if hailiq is not None:
                ready = {"hailiq_url": "http://hailiq.test/v1", "hailiq_key": SecretStr("k")}
                app_settings = app_settings.model_copy(update=ready)
            if model is None:
                transport = transport or fake_ollama_transport()
                model = OllamaClient(FAKE_OLLAMA_URL, transport=transport)
            app = create_app(
                app_settings, chat_model=model, watch_vaults=watch_vaults, hailiq=hailiq
            )
            return stack.enter_context(TestClient(app, base_url=BASE_URL, client=address))

        yield make


def wait_for_titles(client: TestClient) -> None:
    """Until the app's background chat titles (titles.py) have all been written."""
    assert client.portal is not None
    client.portal.call(client.app.state.title_writer.wait)


@pytest.fixture
def client(make_client) -> TestClient:
    return make_client()


@pytest.fixture
def lan_mac(monkeypatch) -> None:
    """With LAN access on, this Mac's addresses and name are fixed test values,
    not whatever the machine running the tests has."""
    monkeypatch.setattr(access, "own_addresses", lambda: {"127.0.0.1", "::1", MAC_LAN_ADDRESS})
    monkeypatch.setattr(access, "primary_address", lambda: MAC_LAN_ADDRESS)
    monkeypatch.setattr(access, "local_name", lambda: MAC_NAME)


@pytest.fixture
def make_device(make_client, lan_mac) -> Callable[..., TestClient]:
    """A client for a phone on the home network, LAN access on: paired (it has the
    pairing cookie) unless `paired=False`. Requests come from REMOTE_ADDRESS."""

    def make(paired: bool = True, **overrides) -> TestClient:
        device = make_client(address=REMOTE_ADDRESS, host="0.0.0.0", **overrides)
        if paired:
            device.cookies.set(access.COOKIE, device.app.state.access.token())
        return device

    return make


@pytest.fixture
def anyio_backend() -> str:
    return "asyncio"


@pytest.fixture
async def fake_ollama_client() -> AsyncIterator[httpx2.AsyncClient]:
    """A raw HTTP client wired to the fake Ollama, for testing the fake itself."""
    async with httpx2.AsyncClient(
        transport=fake_ollama_transport(), base_url=FAKE_OLLAMA_URL
    ) as client:
        yield client


@pytest.fixture
async def ollama() -> AsyncIterator[OllamaClient]:
    """The real Ollama client, pointed at the fake Ollama."""
    client = OllamaClient(FAKE_OLLAMA_URL, transport=fake_ollama_transport())
    yield client
    await client.aclose()


def refusing_transport() -> httpx2.MockTransport:
    """A transport where every connection is refused, as when Ollama isn't running."""

    def handler(request: httpx2.Request) -> httpx2.Response:
        raise httpx2.ConnectError("Connection refused", request=request)

    return httpx2.MockTransport(handler)


@pytest.fixture
def refusing() -> httpx2.MockTransport:
    return refusing_transport()
