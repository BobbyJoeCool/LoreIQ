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

from loreiq_core.models import (
    InstalledModel,
    Message,
    ModelError,
    ModelNotFound,
    ModelUnavailable,
    RunOptions,
)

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
    ) -> None:
        """A client for the Ollama at base_url; tests can give it their own transport."""
        self.base_url = base_url
        self._http = httpx2.AsyncClient(base_url=base_url, transport=transport, timeout=timeout)

    async def aclose(self) -> None:
        """Close the HTTP client."""
        await self._http.aclose()

    async def list_models(self) -> list[str]:
        """The names of the installed models."""
        return [model.name for model in await self.installed_models()]

    async def installed_models(self) -> list[InstalledModel]:
        """The installed models with their size and parameter count (Ollama's /api/tags)."""
        try:
            response = await self._http.get("/api/tags")
        except (httpx2.ConnectError, httpx2.ConnectTimeout) as error:
            raise ModelUnavailable("Can't reach Ollama.") from error
        except httpx2.HTTPError as error:
            raise ModelError(f"Ollama request failed: {error}") from error
        if response.status_code != 200:
            raise ModelError(_error_message(response.text, response.status_code))
        return _installed(response.text)

    async def can_chat(self, model: str) -> bool:
        """From /api/show's capabilities: "completion" for a model that chats. True
        when Ollama doesn't list capabilities (versions before 0.6.4) or can't answer."""
        try:
            response = await self._http.post("/api/show", json={"model": model})
            capabilities = (
                response.json().get("capabilities") if response.status_code == 200 else None
            )
        except (httpx2.HTTPError, json.JSONDecodeError, AttributeError):
            return True
        if not isinstance(capabilities, list):
            return True
        return "completion" in capabilities

    async def load(self, model: str, options: RunOptions) -> None:
        """A chat request with no messages: Ollama loads the model and answers at once."""
        started = time.monotonic()
        outcome = "error"
        try:
            response = await self._http.post(
                "/api/chat", json={"model": model, "messages": [], **_run_fields(options)}
            )
            if response.status_code == 404:
                outcome = "model not found"
                raise ModelNotFound(model)
            if response.status_code != 200:
                outcome = f"http {response.status_code}"
                raise ModelError(_error_message(response.text, response.status_code))
            outcome = "done"
        except (httpx2.ConnectError, httpx2.ConnectTimeout) as error:
            outcome = "unreachable"
            raise ModelUnavailable("Can't reach Ollama.") from error
        except httpx2.ReadTimeout as error:
            outcome = "read timeout"
            raise ModelError("Ollama stopped responding.") from error
        except httpx2.HTTPError as error:
            raise ModelError(f"Ollama request failed: {error}") from error
        finally:
            log.info(
                "ollama load model=%s outcome=%s seconds=%.2f",
                model,
                outcome,
                time.monotonic() - started,
            )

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

    async def chat_stream(
        self, model: str, messages: Sequence[Message], options: RunOptions | None = None
    ) -> AsyncIterator[str]:
        """Stream a chat reply from the model, piece by piece. Raises ModelUnavailable when Ollama
        can't be reached, ModelNotFound for a missing model, and ModelError for anything else,
        including a reply that ends unfinished. Logs how each reply ended and how long it took."""
        body = {
            "model": model,
            "messages": [{"role": m.role, "content": m.content} for m in messages],
            "stream": True,
            **_run_fields(options or RunOptions()),
        }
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


def _run_fields(options: RunOptions) -> dict:
    """The request fields for RunOptions: keep_alive and think at the top level,
    the rest under "options". Unset ones are left out, so Ollama uses its
    defaults. Models that can't think accept think: false and ignore it."""
    fields: dict = {}
    tuning = {
        name: value
        for name, value in (("num_ctx", options.num_ctx), ("num_predict", options.num_predict))
        if value is not None
    }
    if tuning:
        fields["options"] = tuning
    if options.keep_alive is not None:
        fields["keep_alive"] = options.keep_alive
    if options.think is not None:
        fields["think"] = options.think
    return fields


def _installed(text: str) -> list[InstalledModel]:
    """The models in Ollama's /api/tags body. Anything else answering at the URL
    (an HTML page from a proxy, say) becomes a ModelError, never a crash."""
    unreadable = ModelError("Ollama sent a model list LoreIQ couldn't read.")
    try:
        models = json.loads(text)["models"]
        found = [
            (
                model["name"],
                model.get("size", 0),
                (model.get("details") or {}).get("parameter_size"),
            )
            for model in models
        ]
    except (json.JSONDecodeError, KeyError, TypeError, AttributeError) as error:
        raise unreadable from error
    result = []
    for name, size, parameters in found:
        if not isinstance(name, str):
            raise unreadable
        result.append(
            InstalledModel(
                name=name,
                size=size if isinstance(size, int) and size >= 0 else 0,
                parameter_size=parameters if isinstance(parameters, str) else "",
            )
        )
    return result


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
    """One line of Ollama's streamed JSON as a dict; anything else is a ModelError."""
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
