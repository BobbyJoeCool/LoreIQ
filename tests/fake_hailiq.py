"""A fake HailIQ server for tests: its chat and model list endpoints, no network or real models.

Used in-process by unit tests through httpx2's ASGI transport, or as a real server:
  uv run uvicorn fake_hailiq:app --app-dir tests --port 8181

- GET /v1/models lists the chat aliases "fast" and "smart", and a speech alias.
- POST /v1/chat/completions streams a reply naming the alias, mode and privacy it was
  asked with, so a test can prove what LoreIQ sent.
- Any key but KEY gets HailIQ's 401.
- PUT /fake/down?down=true makes the model list answer 502, as a proxy does when HailIQ is
  down behind it; down=false ends that.

Test controls, written anywhere in the last user message:

- [fake:hailiq-error]  send a few words, then an error event, and stop
- [fake:hailiq-used-up]  answer 503, as when every model failed
"""

import json
from collections.abc import AsyncIterator

from fastapi import FastAPI, Header
from fastapi.responses import JSONResponse, PlainTextResponse, StreamingResponse
from pydantic import BaseModel

KEY = "hq-fake-key"
PROVIDER = "groq"
MODEL = "groq/openai/gpt-oss-20b"
ALIASES = {"fast": "chat", "smart": "chat", "narrator": "speech"}
ERROR_MESSAGE = "The stream from groq broke off: fake failure"

app = FastAPI(title="Fake HailIQ")
app.state.down = False


class ChatRequest(BaseModel):
    """The request fields LoreIQ sends."""

    model: str
    messages: list[dict]
    stream: bool
    mode: str
    privacy: str


def error(status: int, code: str, message: str) -> JSONResponse:
    """HailIQ's error response.

    Args:
        status: The HTTP status.
        code: HailIQ's error code.
        message: HailIQ's error message.

    Returns:
        The response in the OpenAI error format.
    """
    body = {"error": {"message": message, "type": "api_error", "code": code, "param": None}}
    return JSONResponse(body, status_code=status)


def refused(authorization: str) -> JSONResponse | None:
    """Check the app key.

    Args:
        authorization: The Authorization header.

    Returns:
        HailIQ's 401, or None when the key is right.
    """
    if authorization == f"Bearer {KEY}":
        return None
    return error(401, "invalid_api_key", "Invalid app key.")


def event(data: dict) -> str:
    """One server-sent event.

    Args:
        data: The event's content.

    Returns:
        The event as it goes over the wire.
    """
    return f"data: {json.dumps(data)}\n\n"


@app.put("/fake/down")
def set_down(down: bool) -> None:
    """Start or end an outage of the model list.

    Args:
        down: Whether it's down.
    """
    app.state.down = down


@app.get("/v1/models")
def models(authorization: str = Header("")):
    """List the aliases.

    Args:
        authorization: The Authorization header.

    Returns:
        HailIQ's model list, its 401, or a proxy's 502 during an outage.
    """
    if app.state.down:
        return PlainTextResponse("Bad gateway", status_code=502)
    return refused(authorization) or {
        "object": "list",
        "data": [{"id": name, "object": "model", "kind": kind} for name, kind in ALIASES.items()],
    }


@app.post("/v1/chat/completions")
def chat(request: ChatRequest, authorization: str = Header("")):
    """Answer a chat request, or fail the way the last user message asks.

    Args:
        request: The chat request.
        authorization: The Authorization header.

    Returns:
        A streamed reply, or one of HailIQ's errors.
    """
    if denied := refused(authorization):
        return denied
    if ALIASES.get(request.model) != "chat":
        return error(400, "model_not_found", f"Unknown model alias '{request.model}'.")
    prompt = request.messages[-1]["content"]
    if "[fake:hailiq-used-up]" in prompt:
        return error(503, "all_models_failed", f"Every model behind '{request.model}' failed.")
    text = f"HailIQ {request.model}, {request.mode}, {request.privacy}: {prompt}"

    async def stream() -> AsyncIterator[str]:
        """Send the opening role, the words, the finish and the end marker.

        Yields:
            Server-sent events.
        """
        yield event({"choices": [{"delta": {"role": "assistant", "content": None}}]})
        for index, word in enumerate(text.split(" ")):
            if index == 2 and "[fake:hailiq-error]" in prompt:
                yield event({"error": {"message": ERROR_MESSAGE, "code": "stream_interrupted"}})
                return
            yield event({"choices": [{"delta": {"content": f" {word}" if index else word}}]})
        yield event({"choices": [{"delta": {}, "finish_reason": "stop"}]})
        yield "data: [DONE]\n\n"

    return StreamingResponse(
        stream(),
        media_type="text/event-stream",
        headers={"X-HailIQ-Provider": PROVIDER, "X-HailIQ-Model": MODEL},
    )
