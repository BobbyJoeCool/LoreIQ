import pytest
from fastapi.testclient import TestClient

from loreiq_core.app import create_app
from loreiq_core.settings import Settings


@pytest.fixture
def settings(tmp_path) -> Settings:
    """Settings isolated from the developer's environment and .env file."""
    return Settings(_env_file=None, data_dir=tmp_path / "data")


@pytest.fixture
def client(settings) -> TestClient:
    return TestClient(create_app(settings))
