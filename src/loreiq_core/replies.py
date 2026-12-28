"""Who writes a reply: the mode's provider, with Ollama stepping in for HailIQ.

Each mode (Prep, Live) uses Ollama or HailIQ. When HailIQ fails before its first
text, Ollama answers instead. Once any text has arrived, a failure is raised: half
a reply from one model is never finished by another.

Only replies and titles come through here. Embeddings always go straight to Ollama.
"""

import logging
from collections.abc import AsyncIterator, Callable, Sequence

import anyio
from pydantic import BaseModel, Field

from loreiq_core.hailiq import Answerer, HailIQClient, HailIQError
from loreiq_core.model_settings import ModeConfig, Provider
from loreiq_core.models import ChatModel, Message, ModelError, RunOptions
from loreiq_core.pack import Mode

logger = logging.getLogger(__name__)

# How long HailIQ gets to send its first text before Ollama takes over. Live is
# short because a table is waiting; Prep leaves time for models that think first.
FIRST_TEXT_SECONDS: dict[Mode, float] = {"live": 10, "prep": 30}


class Answer(BaseModel):
    """Who wrote a reply."""

    provider: Provider
    via: str | None = Field(
        default=None, description='The provider behind HailIQ, e.g. "groq"; null for Ollama'
    )
    model: str | None = Field(default=None, description="The model; null if HailIQ didn't say")
    fallback: str | None = Field(
        default=None, description="Why Ollama stepped in for HailIQ; null when it didn't"
    )


class Replies:
    """Starts replies with whichever provider a mode uses."""

    def __init__(self, ollama: ChatModel, hailiq: HailIQClient | None = None) -> None:
        """Keep the two clients.

        Args:
            ollama: The local models: the default provider, and the fallback.
            hailiq: The HailIQ client, or None when HailIQ isn't set up.
        """
        self._ollama = ollama
        self._hailiq = hailiq

    async def aclose(self) -> None:
        """Close the HailIQ client. Ollama's belongs to the app, which closes it."""
        if self._hailiq is not None:
            await self._hailiq.aclose()

    async def stream(
        self,
        config: ModeConfig,
        messages: Sequence[Message],
        *,
        options: RunOptions | None = None,
        on_answer: Callable[[Answer], None] | None = None,
    ) -> AsyncIterator[str]:
        """Stream a reply from the mode's provider, falling back from HailIQ to Ollama.
        Closing the iterator early closes the request to whichever is answering.

        Args:
            config: The mode's provider, models and options.
            messages: The conversation.
            options: Ollama's options, when they differ from the mode's own.
            on_answer: Called once, before any text, with who is answering. When Ollama
                steps in it's called before Ollama is asked, so the reason is known
                even if Ollama fails too.

        Yields:
            The reply's text, piece by piece.

        Raises:
            HailIQError: HailIQ failed after some of the reply had arrived.
            ModelError: Ollama failed.
        """
        fallback: str | None = None
        if config.provider == "hailiq" and self._hailiq is not None:
            answerer = Answerer("", "")

            def keep(found: Answerer) -> None:
                """Remember who HailIQ says is answering.

                Args:
                    found: The provider and model from HailIQ's response.
                """
                nonlocal answerer
                answerer = found

            cloud = self._hailiq.chat_stream(
                config.alias,
                messages,
                mode=config.paid_replies,
                privacy=config.privacy,
                on_answer=keep,
            )
            limit = FIRST_TEXT_SECONDS[config.mode]
            first: str | None = None
            try:
                try:
                    with anyio.fail_after(limit):
                        first = await anext(cloud)
                except TimeoutError:
                    fallback = f"HailIQ didn't answer within {limit:g} seconds."
                    reason = "too slow"
                except ModelError as error:
                    fallback = str(error)
                    # The code or kind only: the log never gets a message's text.
                    code = error.code if isinstance(error, HailIQError) else None
                    reason = code or type(error).__name__
                if first is not None:
                    if on_answer is not None:
                        on_answer(
                            Answer(
                                provider="hailiq",
                                via=answerer.provider or None,
                                model=answerer.model or None,
                            )
                        )
                    yield first
                    async for piece in cloud:
                        yield piece
                    return
            finally:
                await cloud.aclose()
            logger.info("%s reply fell back to Ollama: %s", config.mode, reason)

        if on_answer is not None:
            on_answer(Answer(provider="ollama", model=config.model, fallback=fallback))
        local = self._ollama.chat_stream(config.model, messages, options or config.options())
        try:
            async for piece in local:
                yield piece
        finally:
            await local.aclose()
