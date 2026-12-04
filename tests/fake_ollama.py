"""A fake Ollama server for tests.

Speaks the same HTTP API as Ollama for the two endpoints LoreIQ uses, so the
real Ollama client and its error handling run in every test. Used two ways:

- In-process by unit tests, through httpx2's ASGI transport (no port, no server).
- As a real server for E2E tests:
  uv run uvicorn fake_ollama:app --app-dir tests --port 11435

Behavior:

- GET /api/tags lists one installed model, "fake-model".
- POST /api/chat with "fake-model" replies with three ideas about the user's last
  message, streamed word by word as NDJSON (Ollama's format).
- Any other model gets Ollama's real "model not found" error (404).

Test controls, written anywhere in the last user message:

- [fake:slow]   stream slowly (about 5 words a second), e.g. to press Stop mid-reply
- [fake:error]  send a few words, then an Ollama error line, and stop
- [fake:campaign]  reply "Campaign: <name>", the campaign named in the system
                   message (or "none"), so E2E can prove the prompt is scoped
"""

import asyncio
import json
import os
import re
from collections.abc import AsyncIterator
from datetime import UTC, datetime

from fastapi import FastAPI
from fastapi.responses import JSONResponse, StreamingResponse
from pydantic import BaseModel

MODEL = "fake-model"
INSTALLED = {MODEL, f"{MODEL}:latest"}
DELAY = float(os.environ.get("FAKE_OLLAMA_DELAY", "0.01"))
SLOW_DELAY = 0.2
ERROR_MESSAGE = "fake failure partway through the reply"

app = FastAPI(title="Fake Ollama")


class Message(BaseModel):
    role: str
    content: str


class ChatRequest(BaseModel):
    model: str
    messages: list[Message]
    stream: bool = True


def now() -> str:
    return datetime.now(UTC).isoformat()


CAMPAIGN_LINE = re.compile(r'^The campaign is "(.*)"\.$', re.MULTILINE)


def reply_for(prompt: str, system: str = "") -> str:
    if "[fake:campaign]" in prompt:
        found = CAMPAIGN_LINE.search(system)
        return f"Campaign: {found[1] if found else 'none'}"
    topic = prompt.replace("[fake:slow]", "").replace("[fake:error]", "").strip()
    return (
        f"Here are three ideas about: {topic}\n\n"
        "1. **The obvious choice.** A safe option the party expects.\n"
        "2. **The twist.** Something that turns the scene on its head.\n"
        "3. **The wildcard.** A strange detail the DM can run with."
    )


def words(text: str) -> list[str]:
    """Split into pieces that join back to the exact text, like model tokens."""
    pieces, current = [], ""
    for char in text:
        current += char
        if char in " \n":
            pieces.append(current)
            current = ""
    if current:
        pieces.append(current)
    return pieces


def line(data: dict) -> bytes:
    return (json.dumps(data) + "\n").encode()


def not_found(model: str) -> JSONResponse:
    return JSONResponse(
        status_code=404, content={"error": f'model "{model}" not found, try pulling it first'}
    )


@app.get("/api/tags")
def tags() -> dict:
    return {
        "models": [
            {
                "name": f"{MODEL}:latest",
                "model": f"{MODEL}:latest",
                "modified_at": "2026-01-01T00:00:00Z",
                "size": 1,
                "digest": "0" * 64,
                "details": {"family": "fake", "parameter_size": "0B"},
            }
        ]
    }


@app.post("/api/chat")
async def chat(request: ChatRequest):
    if request.model not in INSTALLED:
        return not_found(request.model)

    prompt = next((m.content for m in reversed(request.messages) if m.role == "user"), "")
    system = next((m.content for m in request.messages if m.role == "system"), "")
    text = reply_for(prompt, system)

    if not request.stream:
        return {
            "model": request.model,
            "created_at": now(),
            "message": {"role": "assistant", "content": text},
            "done": True,
            "done_reason": "stop",
        }

    delay = SLOW_DELAY if "[fake:slow]" in prompt else DELAY
    fail = "[fake:error]" in prompt

    async def stream() -> AsyncIterator[bytes]:
        for index, piece in enumerate(words(text)):
            if fail and index == 3:
                yield line({"error": ERROR_MESSAGE})
                return
            yield line(
                {
                    "model": request.model,
                    "created_at": now(),
                    "message": {"role": "assistant", "content": piece},
                    "done": False,
                }
            )
            await asyncio.sleep(delay)
        yield line(
            {
                "model": request.model,
                "created_at": now(),
                "message": {"role": "assistant", "content": ""},
                "done": True,
                "done_reason": "stop",
            }
        )

    return StreamingResponse(stream(), media_type="application/x-ndjson")
