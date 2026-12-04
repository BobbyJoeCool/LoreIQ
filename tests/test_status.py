import httpx2

from loreiq_core import __version__


def test_health_reports_ok_and_version(client):
    response = client.get("/api/health")

    assert response.status_code == 200
    assert response.json() == {"status": "ok", "version": __version__}


def test_health_does_not_depend_on_ollama(make_client, refusing):
    """Health means the API is up, even when Ollama is unreachable."""
    assert make_client(transport=refusing).get("/api/health").status_code == 200


def test_unknown_api_route_is_404(client):
    assert client.get("/api/nope").status_code == 404


def test_status_when_ollama_is_up_and_the_model_installed(client, settings):
    response = client.get("/api/status")

    assert response.status_code == 200
    assert response.json() == {
        "ollama": {
            "reachable": True,
            "url": settings.ollama_url,
            "chat_model": "fake-model",
            "model_installed": True,
            "embed_model": "fake-embed",
            "embed_model_installed": True,
        }
    }


def test_status_when_the_model_is_not_installed(make_client):
    body = make_client(chat_model="gemma3:12b").get("/api/status").json()

    assert body["ollama"]["reachable"] is True
    assert body["ollama"]["model_installed"] is False
    assert body["ollama"]["chat_model"] == "gemma3:12b"
    assert body["ollama"]["embed_model_installed"] is True


def test_status_when_the_embedding_model_is_not_installed(make_client):
    body = make_client(embed_model="nomic-embed-text").get("/api/status").json()

    assert body["ollama"]["model_installed"] is True
    assert body["ollama"]["embed_model"] == "nomic-embed-text"
    assert body["ollama"]["embed_model_installed"] is False


def test_status_when_ollama_is_unreachable_is_still_200(make_client, refusing):
    response = make_client(transport=refusing).get("/api/status")

    assert response.status_code == 200
    assert response.json()["ollama"]["reachable"] is False
    assert response.json()["ollama"]["model_installed"] is False
    assert response.json()["ollama"]["embed_model_installed"] is False


def test_status_when_ollama_answers_with_an_error(make_client):
    failing = httpx2.MockTransport(lambda request: httpx2.Response(500, json={"error": "boom"}))
    body = make_client(transport=failing).get("/api/status").json()

    assert body["ollama"]["reachable"] is True
    assert body["ollama"]["model_installed"] is False


def test_status_when_something_else_answers_at_the_ollama_url(make_client):
    """An HTML page from a proxy must not turn the always-200 report into a 500."""
    html = httpx2.MockTransport(lambda request: httpx2.Response(200, text="<html>login</html>"))
    response = make_client(transport=html).get("/api/status")

    assert response.status_code == 200
    assert response.json()["ollama"]["reachable"] is True
    assert response.json()["ollama"]["model_installed"] is False
