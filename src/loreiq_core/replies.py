"""Who writes a reply: the mode's provider, with Ollama stepping in for HailIQ.

Each mode (Prep, Live) uses Ollama or HailIQ. When HailIQ fails before its first
text, Ollama answers instead. Once any text has arrived, a failure is raised: half
a reply from one model is never finished by another.

Only replies and titles come through here. Embeddings always go straight to Ollama.
"""

import logging
from collections.abc import AsyncIterator, Sequence
from dataclasses import dataclass

import anyio
from pydantic import BaseModel, Field

from loreiq_core.hailiq import MESSAGES, Answerer, HailIQClient, HailIQError
from loreiq_core.model_settings import ModeConfig, Provider, missing_message
from loreiq_core.models import ChatModel, Message, ModelError, ModelNotFound, RunOptions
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


@dataclass
class StartedReply:
    """A reply whose first piece has arrived."""

    answer: Answer
    first: str | None  # None when the reply ended without any text
    rest: AsyncIterator[str]


def log_reason(error: ModelError) -> str:
    """Say why a reply failed, for the log.

    Args:
        error: The failure.

    Returns:
        For HailIQ, a code LoreIQ knows or just the kind of error: its messages come from
        hosted providers, which may quote the prompt, DM-only notes included. For Ollama,
        the message.
    """
    if isinstance(error, HailIQError):
        return error.code if error.code in MESSAGES else type(error).__name__
    return str(error)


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

    async def start(
        self,
        config: ModeConfig,
        messages: Sequence[Message],
        options: RunOptions | None = None,
    ) -> StartedReply:
        """Ask the mode's provider for a reply and wait for its first piece, falling back
        from HailIQ to Ollama. Cancelling this closes the request it's waiting on.

        Args:
            config: The mode's provider, models and options.
            messages: The conversation.
            options: Ollama's options, when they differ from the mode's own.

        Returns:
            Who is answering, the first piece and the rest of the reply. The rest is the
            provider's own stream, not a wrapper around it: every layer makes a stopped
            reply slower to close, and it's saved only once it has.

        Raises:
            HailIQError: HailIQ failed, and so did Ollama (the message gives both reasons).
            ModelError: Ollama failed, and HailIQ wasn't asked.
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
            try:
                with anyio.fail_after(limit):
                    first = await anext(cloud)
                answer = Answer(
                    provider="hailiq",
                    via=answerer.provider or None,
                    model=answerer.model or None,
                )
                return StartedReply(answer, first, cloud)
            except TimeoutError:
                fallback = f"HailIQ didn't answer within {limit:g} seconds."
                reason = "too slow"
            except ModelError as error:
                fallback = str(error)
                reason = log_reason(error)
            logger.info("%s reply fell back to Ollama: %s", config.mode, reason)

        local = self._ollama.chat_stream(config.model, messages, options or config.options())
        if fallback is not None:
            local = both_reasons(local, fallback, config)
        answer = Answer(provider="ollama", model=config.model, fallback=fallback)
        # Ollama may finish without any text; HailIQ's client counts that as a failure.
        return StartedReply(answer, await anext(local, None), local)


async def both_reasons(
    local: AsyncIterator[str], fallback: str, config: ModeConfig
) -> AsyncIterator[str]:
    """Pass on Ollama's reply after HailIQ failed; if Ollama fails too, say why for both.

    Args:
        local: Ollama's reply.
        fallback: Why HailIQ didn't answer.
        config: The mode's models.

    Yields:
        The reply's text, piece by piece.

    Raises:
        HailIQError: Ollama failed. HailIQ's error, not Ollama's: the apps answer Ollama's
            codes with fixed advice about Ollama, which would drop HailIQ's reason.
    """
    try:
        async for piece in local:
            yield piece
    except ModelError as error:
        missing = isinstance(error, ModelNotFound)
        message = missing_message(config.mode, error.model) if missing else str(error)
        raise HailIQError(f"{fallback} Ollama couldn't answer either: {message}") from error
    finally:
        await local.aclose()
