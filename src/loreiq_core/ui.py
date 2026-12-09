"""Serves the built web UI from the same origin as the API, so `loreiq` is one
process with no CORS: the UI at /, the API under /api."""

import logging
from pathlib import Path

from fastapi import FastAPI, HTTPException
from fastapi.responses import FileResponse, HTMLResponse, Response

logger = logging.getLogger(__name__)

BUILD_COMMAND = "npm --prefix web run build"

NOT_BUILT_PAGE = f"""<!doctype html>
<html lang="en">
<head><meta charset="utf-8"><title>LoreIQ</title></head>
<body style="font-family: system-ui, sans-serif; max-width: 36rem; margin: 4rem auto">
<h1>LoreIQ</h1>
<p>The LoreIQ server is running, but the web UI isn't built yet.</p>
<p>Run <code>{BUILD_COMMAND}</code> (or start LoreIQ with <code>npm start</code>,
which builds it first), then reload this page.</p>
</body>
</html>
"""

# Vite puts a content hash in every file name under assets/, so they never change.
IMMUTABLE = {"Cache-Control": "public, max-age=31536000, immutable"}
# index.html names the current assets, so the browser must check it every time.
REVALIDATE = {"Cache-Control": "no-cache"}

API_METHODS = ["GET", "POST", "PUT", "PATCH", "DELETE"]


def add_ui_routes(app: FastAPI, ui_dir: Path) -> None:
    """Add the UI routes. Call after the API routes: these match every path."""
    ui_dir = ui_dir.resolve()
    index = ui_dir / "index.html"
    if not index.is_file():
        logger.warning("The web UI isn't built (%s is missing). Run: %s", index, BUILD_COMMAND)

    async def unknown_api_route() -> None:
        # Without this, a mistyped API path would get the UI's index.html.
        """A 404 for any /api path no route matched, rather than the UI's page."""
        raise HTTPException(status_code=404)

    for path in ("/api", "/api/{rest:path}"):
        app.add_api_route(path, unknown_api_route, methods=API_METHODS, include_in_schema=False)

    @app.get("/{path:path}", include_in_schema=False)
    async def ui(path: str) -> Response:
        # Checked on every request, so building while the server runs just works.
        """Serve a built file, or index.html for any app page; a page saying how to build the UI
        when it isn't built."""
        if not index.is_file():
            return HTMLResponse(NOT_BUILT_PAGE, status_code=503)
        if path:
            file = (ui_dir / path).resolve()
            if file.is_relative_to(ui_dir) and file.is_file():
                headers = IMMUTABLE if file.parent == ui_dir / "assets" else None
                return FileResponse(file, headers=headers)
            if "." in path.rsplit("/", 1)[-1]:
                # A missing file (script, image), not an app page.
                raise HTTPException(status_code=404)
        # Any other path is a page of the app: the UI's router handles it.
        return FileResponse(index, headers=REVALIDATE)
