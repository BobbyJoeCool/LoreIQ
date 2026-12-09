"""The /api router: the shared dependencies (the access checks) run on every route."""

from fastapi import Depends, HTTPException
from fastapi.testclient import TestClient

from loreiq_core import api
from loreiq_core.app import create_app


def test_shared_dependencies_run_on_every_api_route(monkeypatch, settings):
    """A dependency added to the shared slot guards all /api routes at once."""

    def deny():
        raise HTTPException(status_code=401)

    monkeypatch.setattr(api, "SHARED_DEPENDENCIES", [Depends(deny)])
    client = TestClient(
        create_app(settings), base_url="http://127.0.0.1", client=("127.0.0.1", 50000)
    )

    assert client.get("/api/health").status_code == 401
