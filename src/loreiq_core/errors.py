"""The API's error shape: {"detail": {"code": "...", "message": "..."}}.

FastAPI's HTTPException already sends {"detail": ...}; the codes let the UI react
to a specific error (show it under the right field, say "not found") without
parsing messages. Each module declares its own codes as a Literal, so they appear
in the OpenAPI schema and the UI's generated types.
"""

from fastapi import HTTPException


def api_error(status_code: int, code: str, message: str) -> HTTPException:
    """An HTTPException with LoreIQ's error body: a code for the UI and a message for the DM."""
    return HTTPException(status_code=status_code, detail={"code": code, "message": message})
