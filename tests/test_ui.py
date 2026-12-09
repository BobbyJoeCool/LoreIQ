"""Serving the built web UI: its files and caching, app pages, and the page shown before it's
built."""

import logging

import pytest

from loreiq_core.ui import BUILD_COMMAND

INDEX = "<!doctype html><title>LoreIQ</title><div id=root></div>"


@pytest.fixture
def ui_dir(settings):
    """A stand-in for web/dist: index.html, a hashed asset and a public file."""
    ui = settings.ui_dir
    (ui / "assets").mkdir(parents=True)
    (ui / "index.html").write_text(INDEX)
    (ui / "assets" / "index-abc123.js").write_text("console.log('app')")
    (ui / "manifest.webmanifest").write_text('{"name": "LoreIQ"}')
    return ui


@pytest.mark.usefixtures("ui_dir")
class TestBuiltUI:
    def test_the_root_serves_index_html(self, client):
        response = client.get("/")

        assert response.status_code == 200
        assert response.text == INDEX
        assert response.headers["content-type"].startswith("text/html")
        assert response.headers["cache-control"] == "no-cache"

    @pytest.mark.parametrize("path", ["/campaigns", "/campaigns/3/notes", "/settings/"])
    def test_app_pages_get_index_html_so_a_reload_works(self, client, path):
        response = client.get(path)

        assert response.status_code == 200
        assert response.text == INDEX

    def test_hashed_assets_are_served_and_cached_for_good(self, client):
        response = client.get("/assets/index-abc123.js")

        assert response.status_code == 200
        assert response.text == "console.log('app')"
        assert "immutable" in response.headers["cache-control"]

    def test_other_files_are_served_without_long_caching(self, client):
        response = client.get("/manifest.webmanifest")

        assert response.status_code == 200
        assert response.json() == {"name": "LoreIQ"}
        assert "immutable" not in response.headers.get("cache-control", "")

    @pytest.mark.parametrize("path", ["/assets/gone-999.js", "/icons/missing.png"])
    def test_a_missing_file_is_404_not_index_html(self, client, path):
        assert client.get(path).status_code == 404

    def test_files_outside_the_ui_folder_are_never_served(self, client, ui_dir):
        (ui_dir.parent / "secret.txt").write_text("private")

        for path in ["/%2e%2e/secret.txt", "/..%2Fsecret.txt", "/assets/%2e%2e/%2e%2e/secret.txt"]:
            response = client.get(path)
            assert "private" not in response.text, path

    def test_api_routes_are_not_shadowed(self, client):
        assert client.get("/api/health").json()["status"] == "ok"

    @pytest.mark.parametrize("method", ["GET", "POST", "DELETE"])
    @pytest.mark.parametrize("path", ["/api", "/api/nope", "/api/no-such-thing/3"])
    def test_unknown_api_paths_are_404_json(self, client, method, path):
        response = client.request(method, path)

        assert response.status_code == 404
        assert response.json() == {"detail": "Not Found"}

    def test_the_ui_routes_stay_out_of_the_api_schema(self, client):
        paths = client.get("/openapi.json").json()["paths"]

        assert all(path.startswith("/api/") for path in paths)


class TestUINotBuilt:
    def test_the_root_explains_how_to_build_it(self, client):
        response = client.get("/")

        assert response.status_code == 503
        assert response.headers["content-type"].startswith("text/html")
        assert BUILD_COMMAND in response.text

    def test_app_pages_explain_too(self, client):
        response = client.get("/campaigns")

        assert response.status_code == 503
        assert BUILD_COMMAND in response.text

    def test_the_api_still_works(self, client):
        assert client.get("/api/health").status_code == 200

    def test_startup_logs_a_warning(self, make_client, caplog):
        with caplog.at_level(logging.WARNING, logger="loreiq_core.ui"):
            make_client()

        assert BUILD_COMMAND in caplog.text

    def test_building_while_running_needs_no_restart(self, client, settings):
        assert client.get("/").status_code == 503

        settings.ui_dir.mkdir()
        (settings.ui_dir / "index.html").write_text(INDEX)

        assert client.get("/").text == INDEX
