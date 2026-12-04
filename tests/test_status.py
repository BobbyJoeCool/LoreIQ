from fastapi.testclient import TestClient

from loreiq_core import __version__
from loreiq_core.app import create_app


def test_health_reports_ok_and_version(client):
    response = client.get("/api/health")

    assert response.status_code == 200
    assert response.json() == {"status": "ok", "version": __version__}


def test_health_does_not_depend_on_ollama(settings):
    """Health means the API is up, even when Ollama is unreachable."""
    unreachable = settings.model_copy(update={"ollama_url": "http://127.0.0.1:9"})
    response = TestClient(create_app(unreachable)).get("/api/health")

    assert response.status_code == 200


def test_unknown_api_route_is_404(client):
    assert client.get("/api/nope").status_code == 404
