"""A fake Ollama server for tests.

Speaks the same HTTP API as Ollama for the endpoints LoreIQ uses, so the real
Ollama client and its error handling run in every test. Used two ways:

- In-process by unit tests, through httpx2's ASGI transport (no port, no server).
- As a real server for E2E tests:
  uv run uvicorn fake_ollama:app --app-dir tests --port 11435

Behavior:

- GET /api/tags lists the installed models: "fake-model" and "fake-small" (chat)
  and "fake-embed", with made-up sizes.
- POST /api/chat with a chat model replies with three ideas about the user's last
  message, streamed word by word as NDJSON (Ollama's format). With no messages it
  loads the model and answers at once, as Ollama does.
- POST /api/show says what a model can do: "completion" for the chat models,
  "embedding" for fake-embed.
- POST /api/embed with "fake-embed" returns one vector per input: a hashed bag of
  words, unit length, so texts sharing words are similar and runs are repeatable.
- Any other model gets Ollama's real "model not found" error (404).

Test controls, written anywhere in the last user message:

- [fake:slow]   stream slowly (about 5 words a second), e.g. to press Stop mid-reply
- [fake:error]  send a few words, then an Ollama error line, and stop
- [fake:campaign]  reply "Campaign: <name>", the campaign named in the system
                   message (or "none"), so E2E can prove the prompt is scoped
- [fake:lore]  reply "Lore: <names>", the lore entries in the system message (or
               "none"), so E2E can prove the retrieved lore reaches the model
- [fake:model]  reply "Model: <name>", the model the request asked for, so E2E
                can prove each mode uses its own model

The CoDM pack's title prompt gets '"About <the DM's first message>."', quoted
and with a period, so tests see LoreIQ clean the model's title up.
"""

import asyncio
import hashlib
import json
import math
import os
import re
from collections.abc import AsyncIterator
from datetime import UTC, datetime

from fastapi import FastAPI
from fastapi.responses import JSONResponse, StreamingResponse
from pydantic import BaseModel

MODEL = "fake-model"
SMALL_MODEL = "fake-small"
INSTALLED = {MODEL, f"{MODEL}:latest", SMALL_MODEL, f"{SMALL_MODEL}:latest"}
# Bytes on disk and parameter labels, as /api/tags reports them.
SIZES = {MODEL: 8_000_000_000, SMALL_MODEL: 3_000_000_000, "fake-embed": 600_000_000}
PARAMETERS = {MODEL: "12B", SMALL_MODEL: "4B", "fake-embed": "300M"}
EMBED_MODEL = "fake-embed"
EMBED_INSTALLED = {EMBED_MODEL, f"{EMBED_MODEL}:latest"}
EMBED_DIMENSIONS = 256
# Words too common to say what a text is about; left out of the vectors.
STOPWORDS = frozenset(
    "a an and are as at be by for from has he her his in is it its of on or she that the "  # noqa: SIM905
    "their they this to was were who with".split()
)
DELAY = float(os.environ.get("FAKE_OLLAMA_DELAY", "0.01"))
SLOW_DELAY = 0.2
ERROR_MESSAGE = "fake failure partway through the reply"
# The CoDM pack's title prompt, and the DM's first message inside it.
TITLE_PROMPT = "Write a title for this conversation"
TITLE_ASKED = re.compile(r"The DM asked:\n(.*)")
# A Live day's title (live_days.py) lists the buttons tapped: "- NPC: in town".
TITLE_TAPPED = re.compile(r"quick buttons:\n- (.*)")

app = FastAPI(title="Fake Ollama")


class Message(BaseModel):
    role: str
    content: str


class ChatRequest(BaseModel):
    model: str
    messages: list[Message]
    stream: bool = True
    options: dict = {}
    keep_alive: str | int | None = None


class EmbedRequest(BaseModel):
    model: str
    input: str | list[str]


def now() -> str:
    return datetime.now(UTC).isoformat()


CAMPAIGN_LINE = re.compile(r'^The campaign is "(.*)"\.$', re.MULTILINE)
LORE_HEADING = re.compile(r"^## (.+?) \(", re.MULTILINE)  # "## Borin Ironhand (NPC)"


def reply_for(prompt: str, system: str = "", model: str = MODEL) -> str:
    if TITLE_PROMPT in prompt:
        asked = TITLE_ASKED.search(prompt) or TITLE_TAPPED.search(prompt)
        return f'"About {asked[1].strip() if asked else "nothing"}."'
    if "[fake:model]" in prompt:
        return f"Model: {model.removesuffix(':latest')}"
    if "[fake:lore]" in prompt:
        names = LORE_HEADING.findall(system)
        return f"Lore: {', '.join(names) if names else 'none'}"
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


def installed(name: str) -> dict:
    return {
        "name": f"{name}:latest",
        "model": f"{name}:latest",
        "modified_at": "2026-01-01T00:00:00Z",
        "size": SIZES[name],
        "digest": "0" * 64,
        "details": {"family": "fake", "parameter_size": PARAMETERS[name]},
    }


@app.get("/api/tags")
def tags() -> dict:
    return {"models": [installed(MODEL), installed(SMALL_MODEL), installed(EMBED_MODEL)]}


def embedding(text: str) -> list[float]:
    """A hashed bag of words: each word adds 1 to a slot chosen by its hash. Unit
    length, like Ollama's, so a dot product is the cosine similarity."""
    vector = [0.0] * EMBED_DIMENSIONS
    for word in re.findall(r"\w+", text.casefold()):
        if word not in STOPWORDS:
            digest = hashlib.blake2b(word.encode(), digest_size=4).digest()
            vector[int.from_bytes(digest) % EMBED_DIMENSIONS] += 1.0
    norm = math.sqrt(sum(value * value for value in vector))
    return [value / norm for value in vector] if norm else vector


class ShowRequest(BaseModel):
    model: str


@app.post("/api/show")
def show(request: ShowRequest):
    if request.model in INSTALLED:
        return {"capabilities": ["completion"], "details": {"family": "fake"}}
    if request.model in EMBED_INSTALLED:
        return {"capabilities": ["embedding"], "details": {"family": "fake"}}
    return not_found(request.model)


@app.post("/api/embed")
def embed(request: EmbedRequest):
    if request.model not in EMBED_INSTALLED:
        return not_found(request.model)
    texts = [request.input] if isinstance(request.input, str) else request.input
    return {
        "model": request.model,
        "embeddings": [embedding(text) for text in texts],
        "total_duration": 1,
        "load_duration": 0,
        "prompt_eval_count": sum(len(text.split()) for text in texts),
    }


@app.post("/api/chat")
async def chat(request: ChatRequest):
    if request.model not in INSTALLED:
        return not_found(request.model)
    if not request.messages:  # Ollama's way to load a model: no messages
        return {
            "model": request.model,
            "created_at": now(),
            "message": {"role": "assistant", "content": ""},
            "done_reason": "load",
            "done": True,
        }

    prompt = next((m.content for m in reversed(request.messages) if m.role == "user"), "")
    system = next((m.content for m in request.messages if m.role == "system"), "")
    text = reply_for(prompt, system, request.model)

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
