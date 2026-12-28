"""A client for HailIQ, the self-hosted gateway that passes chat requests to hosted models.

HailIQ speaks the OpenAI chat format. A streamed reply is server-sent events, one
JSON object per "data:" line, and the last one is the marker [DONE]:

    data: {"choices": [{"delta": {"content": "Here"}}]}
    data: {"choices": [{"delta": {"content": " are"}}]}
    data: [DONE]

or, if something breaks partway, data: {"error": {"message": "...", "code": "..."}}.
"""

import json
import logging
import time
from collections.abc import AsyncIterator, Callable, Sequence
from dataclasses import dataclass
from typing import Any, Literal

import anyio
import httpx2

from loreiq_core.models import Message, ModelError, ModelUnavailable

log = logging.getLogger(__name__)

# HailIQ's "mode": which models may answer, by cost.
CostMode = Literal["free", "free-first", "paid"]
# HailIQ's "privacy": whether providers that may train on the text can be used.
Privacy = Literal["open", "no-train"]

# A slow connect means HailIQ is down or out of reach. HailIQ itself gives up on a
# request after 120 s, so waiting slightly longer lets its own error arrive first.
TIMEOUT = httpx2.Timeout(125, connect=3)
# Listing the aliases calls no model, and the Settings screen waits for it.
# This covers the whole request: TIMEOUT's limits start again with every piece that arrives.
LIST_SECONDS = 5

UNREACHABLE = "Can't reach HailIQ."
UNREADABLE = "HailIQ sent a reply LoreIQ couldn't read."

# Plain wording for the HailIQ error codes the DM can do something about. Any other
# code shows HailIQ's own message.
MESSAGES = {
    "missing_api_key": "HailIQ rejected LoreIQ's key. Check HAILIQ_KEY.",
    "invalid_api_key": "HailIQ rejected LoreIQ's key. Check HAILIQ_KEY.",
    "app_disabled": "LoreIQ's app is turned off in HailIQ.",
    "paid_not_allowed": "HailIQ doesn't allow paid replies for LoreIQ's app.",
    "paid_cap_reached": "HailIQ's monthly spending cap is reached.",
    "key_limit_reached": "The provider's monthly spending limit in HailIQ is reached.",
    "app_budget_reached": "LoreIQ's monthly budget in HailIQ is used up.",
    "all_models_failed": "None of HailIQ's models could answer.",
    "no_models_available": "HailIQ has no model for the current paid replies and privacy settings.",
    "privacy_excluded_all": "HailIQ has no model for the current privacy setting.",
    "deadline_exceeded": "HailIQ's models took too long to answer.",
    "too_many_requests": "HailIQ is busy with other LoreIQ requests.",
}


class HailIQError(ModelError):
    """HailIQ failed: it refused a request, or a reply went wrong. Not raised when HailIQ
    can't be reached (ModelUnavailable). The message is safe to show the user."""

    def __init__(self, message: str, code: str | None = None) -> None:
        """Keep HailIQ's error code beside the message.

        Args:
            message: What went wrong, in words for the DM.
            code: HailIQ's machine-readable code, or None when it sent none.
        """
        super().__init__(message)
        self.code = code


@dataclass(frozen=True)
class Answerer:
    """Who is answering a request, from HailIQ's response headers. Empty when not said."""

    provider: str  # e.g. "groq"
    model: str  # the provider's model, e.g. "groq/openai/gpt-oss-20b"


class HailIQClient:
    """Sends chat requests to one HailIQ server with LoreIQ's app key."""

    def __init__(
        self,
        base_url: str,
        key: str,
        *,
        transport: httpx2.AsyncBaseTransport | None = None,
        timeout: httpx2.Timeout = TIMEOUT,
    ) -> None:
        """Set up the connection; nothing is sent until a method is called.

        Args:
            base_url: HailIQ's address, ending in /v1 (as Settings stores it).
            key: LoreIQ's HailIQ app key.
            transport: Replaces the network in tests.
            timeout: How long to wait to connect and between pieces of a reply.
        """
        self._http = httpx2.AsyncClient(
            base_url=base_url,
            headers={"Authorization": f"Bearer {key}"},
            transport=transport,
            timeout=timeout,
        )

    async def aclose(self) -> None:
        """Close the HTTP client."""
        await self._http.aclose()

    async def list_aliases(self) -> list[str]:
        """List the chat aliases (GET /models), such as "fast" and "smart".

        Returns:
            The alias names in HailIQ's order, without its speech, image and
            transcription aliases.

        Raises:
            ModelUnavailable: HailIQ can't be reached.
            HailIQError: HailIQ took too long, or answered with an error or something
                unreadable. The message never quotes the response: Settings shows it on
                paired phones too, and a proxy's error could repeat the key.
        """
        try:
            with anyio.fail_after(LIST_SECONDS):
                response = await self._http.get("/models")
        except (httpx2.ConnectError, httpx2.ConnectTimeout) as error:
            raise ModelUnavailable(UNREACHABLE) from error
        except (httpx2.TimeoutException, TimeoutError) as error:
            raise HailIQError("HailIQ stopped responding.") from error
        except httpx2.HTTPError as error:
            raise HailIQError("Lost the connection to HailIQ.") from error
        if response.status_code != 200:
            failure = _http_error(response.text, response.status_code)
            if failure.code in MESSAGES:
                raise failure
            raise HailIQError(f"HailIQ returned HTTP {response.status_code}.", failure.code)
        try:
            aliases = [
                item["id"] for item in json.loads(response.text)["data"] if item["kind"] == "chat"
            ]
        except (json.JSONDecodeError, KeyError, TypeError) as error:
            raise HailIQError("HailIQ sent a model list LoreIQ couldn't read.") from error
        if not all(isinstance(alias, str) for alias in aliases):
            raise HailIQError("HailIQ sent a model list LoreIQ couldn't read.")
        return aliases

    async def chat_stream(
        self,
        alias: str,
        messages: Sequence[Message],
        *,
        mode: CostMode = "free",
        privacy: Privacy = "open",
        on_answer: Callable[[Answerer], None] | None = None,
    ) -> AsyncIterator[str]:
        """Stream a chat reply. Closing the iterator early closes the request.

        No reply length is sent, unlike with Ollama: hosted models may think before
        they answer, and that thinking counts toward the limit, so a short limit can
        leave no room for the reply itself.

        Args:
            alias: The HailIQ alias to ask, e.g. "fast".
            messages: The conversation, system message first.
            mode: Which models may answer, by cost.
            privacy: Whether providers that may train on the text can be used.
            on_answer: Called once, before the first piece, with who is answering.

        Yields:
            The reply's text, piece by piece.

        Raises:
            ModelUnavailable: HailIQ can't be reached.
            HailIQError: HailIQ refused the request, the connection failed, or the reply
                broke off or was empty, unreadable or unfinished.
        """
        body = {
            "model": alias,
            "messages": [{"role": m.role, "content": m.content} for m in messages],
            "stream": True,
            "mode": mode,
            "privacy": privacy,
        }
        started = time.monotonic()
        outcome = "cancelled"
        provider = ""
        try:
            async with self._http.stream("POST", "/chat/completions", json=body) as response:
                if response.status_code != 200:
                    text = (await response.aread()).decode(errors="replace")
                    failure = _http_error(text, response.status_code)
                    outcome = f"http {response.status_code} {failure.code or ''}".strip()
                    raise failure
                provider = response.headers.get("X-HailIQ-Provider", "")
                if on_answer is not None:
                    on_answer(Answerer(provider, response.headers.get("X-HailIQ-Model", "")))

                outcome = "error"
                answered = False
                async for line in response.aiter_lines():
                    # Server-sent events also allow blank lines and ": comments".
                    if not line.startswith("data:"):
                        continue
                    data = line.removeprefix("data:").strip()
                    if data == "[DONE]":
                        if not answered:
                            outcome = "empty"
                            raise HailIQError("HailIQ sent an empty reply.")
                        outcome = "done"
                        return
                    piece = _piece(data)
                    if piece:
                        answered = True
                        # If the caller stops here, the reply was cancelled, not broken.
                        outcome = "cancelled"
                        yield piece
                        outcome = "error"
                outcome = "ended early"
                raise HailIQError("HailIQ ended the reply without finishing it.")
        except (httpx2.ConnectError, httpx2.ConnectTimeout) as error:
            outcome = "unreachable"
            raise ModelUnavailable(UNREACHABLE) from error
        except httpx2.ReadTimeout as error:
            outcome = "read timeout"
            raise HailIQError("HailIQ stopped responding.") from error
        except httpx2.HTTPError as error:
            outcome = "http error"
            raise HailIQError(f"Lost the connection to HailIQ: {error}") from error
        finally:
            # Metadata only: prompts carry campaign notes, DM-only ones included.
            log.info(
                "hailiq chat alias=%s mode=%s privacy=%s provider=%s outcome=%s seconds=%.2f",
                alias,
                mode,
                privacy,
                provider or "none",
                outcome,
                time.monotonic() - started,
            )


def _piece(data: str) -> str:
    """Read the text in one streamed event.

    Args:
        data: The event's JSON, without its "data:" prefix.

    Returns:
        The text, or "" for an event without any (the opening role, the finish).

    Raises:
        HailIQError: The event reports that the reply broke off, or isn't in the OpenAI
            format.
    """
    try:
        event = json.loads(data)
        if "error" in event:
            code, message = _error_fields(event)
            raise HailIQError(message or "HailIQ's reply broke off.", code)
        choices = event["choices"]
        # A usage-only event has no choices.
        text = choices[0]["delta"].get("content") if choices else None
    except (json.JSONDecodeError, KeyError, IndexError, TypeError, AttributeError) as error:
        raise HailIQError(UNREADABLE) from error
    if text is not None and not isinstance(text, str):
        raise HailIQError(UNREADABLE)
    return text or ""


def _error_fields(body: Any) -> tuple[str | None, str | None]:
    """Pick the code and message out of an OpenAI-style error body.

    Args:
        body: The decoded JSON, of any shape.

    Returns:
        The code and the message, each None when missing or not text.
    """
    error = body.get("error") if isinstance(body, dict) else None
    if not isinstance(error, dict):
        return None, None
    code, message = error.get("code"), error.get("message")
    return (
        code if isinstance(code, str) else None,
        message if isinstance(message, str) and message else None,
    )


def _http_error(text: str, status: int) -> HailIQError:
    """Build the error for a response that isn't a reply.

    Args:
        text: The response body, HailIQ's JSON or a proxy's page.
        status: The HTTP status.

    Returns:
        The error, in LoreIQ's wording for a known code, else HailIQ's own message,
        else the status.
    """
    try:
        code, message = _error_fields(json.loads(text))
    except json.JSONDecodeError:
        code, message = None, None
    known = MESSAGES.get(code) if code else None
    return HailIQError(known or message or f"HailIQ returned HTTP {status}.", code)
