"""Ollama implementation of ChatModel, on httpx2.

Ollama's chat endpoint streams one JSON object per line (NDJSON):

    {"message": {"role": "assistant", "content": "Here"}, "done": false}
    {"message": {"role": "assistant", "content": " are"}, "done": false}
    {"done": true, ...}

or, if something breaks, {"error": "..."}.
"""

import json
import logging
import time
from collections.abc import AsyncIterator, Sequence

import httpx2

from loreiq_core.models import Message, ModelError, ModelNotFound, ModelUnavailable

log = logging.getLogger(__name__)

# Connecting is instant when Ollama is running, so a slow connect means it isn't.
# Waiting for the next piece of a reply can take long: the first token waits for
# the model to load into memory, which can take 10-30 s for a 12B model.
TIMEOUT = httpx2.Timeout(120, connect=3)


class OllamaClient:
    def __init__(
        self,
        base_url: str,
        *,
        transport: httpx2.AsyncBaseTransport | None = None,
        timeout: httpx2.Timeout = TIMEOUT,
        num_ctx: int | None = None,
    ) -> None:
        self.base_url = base_url
        self.num_ctx = num_ctx  # chat context window; None keeps Ollama's default
        self._http = httpx2.AsyncClient(base_url=base_url, transport=transport, timeout=timeout)

    async def aclose(self) -> None:
        await self._http.aclose()

    async def list_models(self) -> list[str]:
        try:
            response = await self._http.get("/api/tags")
        except (httpx2.ConnectError, httpx2.ConnectTimeout) as error:
            raise ModelUnavailable("Can't reach Ollama.") from error
        except httpx2.HTTPError as error:
            raise ModelError(f"Ollama request failed: {error}") from error
        if response.status_code != 200:
            raise ModelError(_error_message(response.text, response.status_code))
        return _model_names(response.text)

    async def embed(self, model: str, texts: Sequence[str]) -> list[list[float]]:
        """Embed texts with Ollama's /api/embed: one vector per text, in order."""
        started = time.monotonic()
        outcome = "error"
        try:
            response = await self._http.post(
                "/api/embed", json={"model": model, "input": list(texts)}
            )
            if response.status_code == 404:
                outcome = "model not found"
                raise ModelNotFound(model)
            if response.status_code != 200:
                outcome = f"http {response.status_code}"
                raise ModelError(_error_message(response.text, response.status_code))
            vectors = _embeddings(response.text, len(texts))
            outcome = "done"
            return vectors
        except (httpx2.ConnectError, httpx2.ConnectTimeout) as error:
            outcome = "unreachable"
            raise ModelUnavailable("Can't reach Ollama.") from error
        except httpx2.ReadTimeout as error:
            outcome = "read timeout"
            raise ModelError("Ollama stopped responding.") from error
        except httpx2.HTTPError as error:
            raise ModelError(f"Ollama request failed: {error}") from error
        finally:
            # Counts only: the texts are campaign notes.
            log.debug(
                "ollama embed model=%s texts=%d outcome=%s seconds=%.2f",
                model,
                len(texts),
                outcome,
                time.monotonic() - started,
            )

    async def chat_stream(self, model: str, messages: Sequence[Message]) -> AsyncIterator[str]:
        body = {
            "model": model,
            "messages": [{"role": m.role, "content": m.content} for m in messages],
            "stream": True,
        }
        if self.num_ctx is not None:
            body["options"] = {"num_ctx": self.num_ctx}
        started = time.monotonic()
        outcome = "cancelled"
        try:
            async with self._http.stream("POST", "/api/chat", json=body) as response:
                if response.status_code == 404:
                    await response.aread()
                    outcome = "model not found"
                    raise ModelNotFound(model)
                if response.status_code != 200:
                    text = (await response.aread()).decode(errors="replace")
                    outcome = f"http {response.status_code}"
                    raise ModelError(_error_message(text, response.status_code))

                async for line in response.aiter_lines():
                    if not line.strip():
                        continue
                    data = _parse(line)
                    if "error" in data:
                        outcome = "error mid-stream"
                        raise ModelError(str(data["error"]))
                    piece = data.get("message", {}).get("content", "")
                    if piece:
                        yield piece
                    if data.get("done"):
                        outcome = "done"
                        return
                outcome = "ended early"
                raise ModelError("Ollama ended the reply without finishing it.")
        except (httpx2.ConnectError, httpx2.ConnectTimeout) as error:
            outcome = "unreachable"
            raise ModelUnavailable("Can't reach Ollama.") from error
        except httpx2.ReadTimeout as error:
            outcome = "read timeout"
            raise ModelError("Ollama stopped responding.") from error
        except httpx2.HTTPError as error:
            outcome = "http error"
            raise ModelError(f"Lost the connection to Ollama: {error}") from error
        finally:
            # Metadata only. Message text never goes in the logs: from Phase 3 on
            # prompts carry campaign notes, including DM-only secrets.
            log.info(
                "ollama chat model=%s outcome=%s seconds=%.2f",
                model,
                outcome,
                time.monotonic() - started,
            )


def _model_names(text: str) -> list[str]:
    """Names from Ollama's /api/tags body. Anything else answering at the URL
    (an HTML page from a proxy, say) becomes a ModelError, never a crash."""
    try:
        models = json.loads(text)["models"]
        names = [model["name"] for model in models]
    except (json.JSONDecodeError, KeyError, TypeError) as error:
        raise ModelError("Ollama sent a model list LoreIQ couldn't read.") from error
    if not all(isinstance(name, str) for name in names):
        raise ModelError("Ollama sent a model list LoreIQ couldn't read.")
    return names


def _embeddings(text: str, count: int) -> list[list[float]]:
    """The vectors from Ollama's /api/embed body: `count` of them, all one length."""
    unreadable = ModelError("Ollama sent embeddings LoreIQ couldn't read.")
    try:
        vectors = json.loads(text)["embeddings"]
    except (json.JSONDecodeError, KeyError, TypeError) as error:
        raise unreadable from error
    if not isinstance(vectors, list) or len(vectors) != count:
        raise unreadable
    for vector in vectors:
        if (
            not isinstance(vector, list)
            or not vector
            or len(vector) != len(vectors[0])
            or not all(isinstance(value, int | float) for value in vector)
        ):
            raise unreadable
    return [[float(value) for value in vector] for vector in vectors]


def _parse(line: str) -> dict:
    try:
        data = json.loads(line)
    except json.JSONDecodeError as error:
        raise ModelError("Ollama sent a reply LoreIQ couldn't read.") from error
    if not isinstance(data, dict):
        raise ModelError("Ollama sent a reply LoreIQ couldn't read.")
    return data


def _error_message(text: str, status: int) -> str:
    """Ollama's own error text when it sent one, otherwise the status code."""
    try:
        data = json.loads(text)
        if isinstance(data, dict) and data.get("error"):
            return str(data["error"])
    except json.JSONDecodeError:
        pass
    return f"Ollama returned HTTP {status}."
