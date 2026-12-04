from collections.abc import AsyncIterator

import httpx2
import pytest
from fastapi.testclient import TestClient

import fake_ollama
from loreiq_core.app import create_app
from loreiq_core.settings import Settings

FAKE_OLLAMA_URL = "http://fake-ollama"


@pytest.fixture
def settings(tmp_path) -> Settings:
    """Settings isolated from the developer's environment and .env file,
    pointed at the fake Ollama and its model."""
    return Settings(
        _env_file=None,
        data_dir=tmp_path / "data",
        ollama_url=FAKE_OLLAMA_URL,
        chat_model=fake_ollama.MODEL,
    )


@pytest.fixture
def client(settings) -> TestClient:
    return TestClient(create_app(settings))


@pytest.fixture
def anyio_backend() -> str:
    return "asyncio"


@pytest.fixture
async def fake_ollama_client() -> AsyncIterator[httpx2.AsyncClient]:
    """An HTTP client wired to the fake Ollama in-process: no port, no server."""
    transport = httpx2.ASGITransport(app=fake_ollama.app)
    async with httpx2.AsyncClient(transport=transport, base_url=FAKE_OLLAMA_URL) as client:
        yield client
