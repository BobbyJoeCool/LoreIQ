from collections.abc import AsyncIterator, Callable, Iterator
from contextlib import ExitStack

import httpx2
import pytest
from fastapi.testclient import TestClient

import fake_ollama
from loreiq_core import pack
from loreiq_core.app import create_app
from loreiq_core.models import ChatModel
from loreiq_core.ollama import OllamaClient
from loreiq_core.settings import Settings

FAKE_OLLAMA_URL = "http://fake-ollama"
LOCAL_ADDRESS = ("127.0.0.1", 50000)


@pytest.fixture(autouse=True)
def fresh_pack():
    """The active pack is process-wide: start each test without one, so a test
    that activates another pack can't leak it into the next."""
    pack._active = None
    yield
    pack._active = None


@pytest.fixture
def settings(tmp_path) -> Settings:
    """Settings isolated from the developer's environment and .env file,
    pointed at the fake Ollama and its model."""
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
            **overrides,
        ) -> TestClient:
            """`model` replaces the Ollama client outright (a test double); `address`
            is where requests come from (this Mac by default); `watch_vaults` turns
            on the vault watcher, off so its imports don't race a test's own."""
            app_settings = settings.model_copy(update=overrides)
            if model is None:
                transport = transport or fake_ollama_transport()
                model = OllamaClient(FAKE_OLLAMA_URL, transport=transport)
            app = create_app(app_settings, chat_model=model, watch_vaults=watch_vaults)
            return stack.enter_context(TestClient(app, client=address))

        yield make


@pytest.fixture
def client(make_client) -> TestClient:
    return make_client()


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
