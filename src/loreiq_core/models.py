"""What the rest of the core needs from a language model runtime.

Routes depend on the ChatModel interface, never on Ollama directly. Ollama is
one implementation (ollama.py); a later runtime, or a test double, is another.
The interface grows only when something actually calls a new method.
"""

from collections.abc import AsyncIterator, Sequence
from dataclasses import dataclass
from typing import Literal, Protocol

from fastapi import Request

Role = Literal["system", "user", "assistant"]


@dataclass(frozen=True)
class Message:
    role: Role
    content: str


@dataclass(frozen=True)
class RunOptions:
    """How Ollama runs one request. None leaves Ollama's own default."""

    num_ctx: int | None = None  # the context window, in tokens
    num_predict: int | None = None  # the most tokens the reply may have
    keep_alive: str | None = None  # how long the model stays loaded after, e.g. "30m"
    think: bool | None = None  # False turns a thinking model's thinking off


@dataclass(frozen=True)
class InstalledModel:
    name: str
    size: int  # bytes on disk, about what it needs in memory before its context
    parameter_size: str  # Ollama's label, e.g. "4.3B"; empty when it doesn't say


class ModelError(Exception):
    """The model runtime failed. The message is safe to show the user."""


class ModelUnavailable(ModelError):
    """The runtime can't be reached (not running, or not answering)."""


class ModelNotFound(ModelError):
    """The runtime is up, but the requested model isn't installed."""

    def __init__(self, model: str) -> None:
        """The error for a model Ollama doesn't have, keeping the model's name."""
        super().__init__(f'The model "{model}" isn\'t installed.')
        self.model = model


class ChatModel(Protocol):
    async def list_models(self) -> list[str]:
        """Names of the installed models."""
        ...

    async def installed_models(self) -> list[InstalledModel]:
        """The installed models with their sizes, for the model picker."""
        ...

    async def can_chat(self, model: str) -> bool:
        """Whether the model chats (an embedding model doesn't). True when the
        runtime doesn't say, so a model is never hidden by mistake."""
        ...

    def chat_stream(
        self, model: str, messages: Sequence[Message], options: RunOptions | None = None
    ) -> AsyncIterator[str]:
        """Stream the reply as text pieces. Raises ModelError subclasses.

        Closing the iterator early (the user pressed Stop, or disconnected)
        must stop generation upstream.
        """
        ...

    async def load(self, model: str, options: RunOptions) -> None:
        """Load the model into memory with these options, so the next request with
        the same options starts without waiting for it. Raises ModelError subclasses."""
        ...

    async def aclose(self) -> None:
        """Release connections."""
        ...


class EmbedModel(Protocol):
    async def embed(self, model: str, texts: Sequence[str]) -> list[list[float]]:
        """One vector per text, in order. Raises ModelError subclasses."""
        ...


def is_installed(model: str, installed: Sequence[str]) -> bool:
    """Whether a model is in the installed list. A name without a tag means
    ":latest", the way Ollama resolves it ("fake-model" == "fake-model:latest")."""

    def full(name: str) -> str:
        """A model name with its tag, ":latest" when none is given, as Ollama lists them."""
        return name if ":" in name else f"{name}:latest"

    return full(model) in {full(name) for name in installed}


def get_chat_model(request: Request) -> ChatModel:
    """FastAPI dependency: the app's local model runtime (Ollama). It embeds and reports on
    models; replies go through app.state.replies, which may use HailIQ instead."""
    return request.app.state.chat_model
