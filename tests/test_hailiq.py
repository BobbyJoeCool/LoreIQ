"""The HailIQ client: what it sends, how replies stream, and how each failure is reported."""

import json
from collections.abc import AsyncIterator, Callable

import anyio
import httpx2
import pytest

import fake_hailiq
from loreiq_core.hailiq import MESSAGES, TIMEOUT, Answerer, HailIQClient, HailIQError
from loreiq_core.models import Message, ModelError, ModelUnavailable

pytestmark = pytest.mark.anyio

URL = "http://hailiq.test/v1"
HELLO = [Message("user", "a shady innkeeper")]
DONE = b"data: [DONE]\n\n"


@pytest.fixture
async def hailiq() -> AsyncIterator[HailIQClient]:
    """The real client, pointed at the fake HailIQ in-process."""
    client = HailIQClient(URL, fake_hailiq.KEY, transport=httpx2.ASGITransport(app=fake_hailiq.app))
    yield client
    await client.aclose()


def mock_client(handler: Callable[[httpx2.Request], httpx2.Response]) -> HailIQClient:
    """A client whose requests are answered by a function.

    Args:
        handler: Gives the response to each request.

    Returns:
        The client.
    """
    return HailIQClient(URL, "k", transport=httpx2.MockTransport(handler))


def replying(content: bytes) -> HailIQClient:
    """A client that always gets this body with a 200.

    Args:
        content: The response body.

    Returns:
        The client.
    """
    return mock_client(lambda request: httpx2.Response(200, content=content))


def piece(text: str | None) -> bytes:
    """One streamed event with some text.

    Args:
        text: The delta's content.

    Returns:
        The event's bytes.
    """
    return f"data: {json.dumps({'choices': [{'delta': {'content': text}}]})}\n\n".encode()


async def collect(stream: AsyncIterator[str]) -> str:
    """Read a reply to its end.

    Args:
        stream: The reply.

    Returns:
        Its whole text.
    """
    return "".join([p async for p in stream])


# --- Against the fake HailIQ ---------------------------------------------------


async def test_list_aliases_leaves_out_the_ones_that_cant_chat(hailiq):
    """Speech aliases aren't offered."""
    assert await hailiq.list_aliases() == ["fast", "smart"]


async def test_a_reply_streams_in_pieces_free_and_open_by_default(hailiq):
    """The defaults never cost money."""
    pieces = [p async for p in hailiq.chat_stream("fast", HELLO)]

    assert len(pieces) > 3
    assert "".join(pieces) == "HailIQ fast, free, open: a shady innkeeper"


async def test_who_answers_is_known_before_the_first_piece(hailiq):
    """The provider and model come from the response headers, once."""
    answers = []
    stream = hailiq.chat_stream("fast", HELLO, on_answer=answers.append)

    await anext(stream)

    assert answers == [Answerer(fake_hailiq.PROVIDER, fake_hailiq.MODEL)]
    await stream.aclose()


async def test_an_error_partway_keeps_the_pieces_and_raises_hailiqs_message(hailiq):
    """Text that arrived before the break is still delivered."""
    received = []
    with pytest.raises(HailIQError) as caught:
        async for p in hailiq.chat_stream("fast", [Message("user", "[fake:hailiq-error]")]):
            received.append(p)

    assert received
    assert str(caught.value) == fake_hailiq.ERROR_MESSAGE
    assert caught.value.code == "stream_interrupted"


async def test_used_up_models_raise_before_any_text(hailiq):
    """The failure a fallback to Ollama relies on."""
    with pytest.raises(HailIQError) as caught:
        await anext(hailiq.chat_stream("fast", [Message("user", "[fake:hailiq-used-up]")]))

    assert caught.value.code == "all_models_failed"


async def test_an_unknown_alias_shows_hailiqs_message(hailiq):
    """An alias removed from HailIQ is named."""
    with pytest.raises(HailIQError, match="gone"):
        await collect(hailiq.chat_stream("gone", HELLO))


async def test_a_wrong_key_says_what_to_check():
    """Both the model list and a reply point at the key."""
    transport = httpx2.ASGITransport(app=fake_hailiq.app)
    client = HailIQClient(URL, "wrong", transport=transport)

    with pytest.raises(HailIQError, match="Check HAILIQ_KEY"):
        await client.list_aliases()
    with pytest.raises(HailIQError, match="Check HAILIQ_KEY"):
        await collect(client.chat_stream("fast", HELLO))


# --- Protocol details ----------------------------------------------------------


async def test_what_a_request_carries():
    """The path, key and whole body, with the choices the DM made."""
    seen = {}

    def handler(request: httpx2.Request) -> httpx2.Response:
        """Keep the request and answer it."""
        seen.update(url=str(request.url), auth=request.headers["Authorization"])
        seen["body"] = json.loads(request.content)
        return httpx2.Response(200, content=piece("ok") + DONE)

    messages = [Message("system", "persona"), Message("user", "hi")]
    await collect(
        mock_client(handler).chat_stream("smart", messages, mode="free-first", privacy="no-train")
    )

    assert seen["url"] == f"{URL}/chat/completions"
    assert seen["auth"] == "Bearer k"
    assert seen["body"] == {
        "model": "smart",
        "messages": [{"role": "system", "content": "persona"}, {"role": "user", "content": "hi"}],
        "stream": True,
        "mode": "free-first",
        "privacy": "no-train",
    }


async def test_events_without_text_are_skipped():
    """Comments, the opening role, an empty delta and a usage-only event add nothing."""
    body = b": hi\n\n" + piece(None) + piece("a") + piece("") + b'data: {"choices": []}\n\n'

    client = replying(body + piece("b") + DONE)

    assert [p async for p in client.chat_stream("fast", HELLO)] == ["a", "b"]


@pytest.mark.parametrize(
    ("body", "message"),
    [
        (piece("a"), "without finishing"),
        (DONE, "empty reply"),
        (b"data: not json\n\n", "couldn't read"),
        (b"data: [1, 2]\n\n", "couldn't read"),
        (b'data: {"choices": [{}]}\n\n', "couldn't read"),
        (b'data: {"choices": [{"delta": {"content": 5}}]}\n\n', "couldn't read"),
        (b'data: {"error": "odd"}\n\n', "broke off"),
    ],
)
async def test_a_reply_that_isnt_whole_is_an_error(body, message):
    """A broken stream never passes for a finished reply."""
    with pytest.raises(ModelError, match=message):
        await collect(replying(body).chat_stream("fast", HELLO))


@pytest.mark.parametrize("code", MESSAGES)
async def test_each_known_code_has_its_own_words(code):
    """HailIQ's codes become LoreIQ's wording, and the code is kept."""
    response = httpx2.Response(503, json={"error": {"message": "raw", "code": code}})

    with pytest.raises(HailIQError) as caught:
        await collect(mock_client(lambda request: response).chat_stream("fast", HELLO))

    assert str(caught.value) == MESSAGES[code]
    assert caught.value.code == code


@pytest.mark.parametrize("body", ["Bad Gateway", "[]", '{"error": "odd"}', '{"error": {}}'])
async def test_an_error_without_a_message_reports_the_status(body):
    """A proxy's error page is handled like any other failure."""
    client = mock_client(lambda request: httpx2.Response(502, text=body))

    with pytest.raises(HailIQError, match="HTTP 502"):
        await collect(client.chat_stream("fast", HELLO))
    with pytest.raises(HailIQError, match="HTTP 502"):
        await client.list_aliases()


async def test_a_model_list_that_stalls_is_an_error():
    """The Settings screen gets a reason, not a blank one."""

    def handler(request: httpx2.Request) -> httpx2.Response:
        """Connect, then say nothing."""
        raise httpx2.ReadTimeout("", request=request)

    with pytest.raises(HailIQError, match="stopped responding"):
        await mock_client(handler).list_aliases()


async def test_a_model_list_that_trickles_in_is_an_error(monkeypatch):
    """Pieces that keep coming, each in time, can't hold the Settings screen up."""
    monkeypatch.setattr("loreiq_core.hailiq.LIST_SECONDS", 0.05)

    async def handler(request: httpx2.Request) -> httpx2.Response:
        """Take longer than the whole list may."""
        await anyio.sleep(5)
        return httpx2.Response(200)

    with pytest.raises(HailIQError, match="stopped responding"):
        await mock_client(handler).list_aliases()


async def test_a_model_list_error_never_quotes_the_response():
    """A proxy's error could repeat the key, and paired phones see this message."""
    body = {"error": {"message": "Bad header: Bearer hq-secret", "code": "proxy_said_no"}}
    client = mock_client(lambda _: httpx2.Response(400, json=body))

    with pytest.raises(HailIQError) as caught:
        await client.list_aliases()
    assert str(caught.value) == "HailIQ returned HTTP 400."


@pytest.mark.parametrize("body", ["<html>", "[]", "{}", '{"data": [{"id": 5, "kind": "chat"}]}'])
async def test_an_unreadable_model_list_is_an_error(body):
    """Something else answering at the address never crashes LoreIQ."""
    with pytest.raises(ModelError, match="model list"):
        await replying(body.encode()).list_aliases()


@pytest.mark.parametrize("failure", [httpx2.ConnectError, httpx2.ConnectTimeout])
async def test_no_connection_is_unavailable(failure):
    """HailIQ being down or out of reach has its own error."""

    def handler(request: httpx2.Request) -> httpx2.Response:
        """Fail to connect."""
        raise failure("no", request=request)

    with pytest.raises(ModelUnavailable):
        await mock_client(handler).list_aliases()
    with pytest.raises(ModelUnavailable):
        await collect(mock_client(handler).chat_stream("fast", HELLO))


@pytest.mark.parametrize(
    ("failure", "message"),
    [
        (httpx2.ReadTimeout("slow"), "stopped responding"),
        (httpx2.RemoteProtocolError("gone"), "Lost the connection"),
    ],
)
async def test_a_connection_lost_partway_is_an_error(failure, message):
    """A stall and a dropped connection are told apart."""

    class Breaks(httpx2.AsyncByteStream):
        """A body that fails after one piece."""

        async def __aiter__(self) -> AsyncIterator[bytes]:
            """Send a piece, then fail."""
            yield piece("a")
            raise failure

    client = mock_client(lambda request: httpx2.Response(200, stream=Breaks()))

    with pytest.raises(ModelError, match=message):
        await collect(client.chat_stream("fast", HELLO))


async def test_stopping_early_closes_the_request(caplog):
    """Stop ends the reply at HailIQ too, and is logged as cancelled."""
    caplog.set_level("INFO", logger="loreiq_core")
    closed = []

    class Endless(httpx2.AsyncByteStream):
        """A body that never ends."""

        async def __aiter__(self) -> AsyncIterator[bytes]:
            """Send pieces forever."""
            while True:
                yield piece("word ")

        async def aclose(self) -> None:
            """Note that the client closed the response."""
            closed.append(True)

    client = mock_client(lambda request: httpx2.Response(200, stream=Endless()))
    stream = client.chat_stream("fast", HELLO)

    assert await anext(stream) == "word "
    await stream.aclose()

    assert closed == [True]
    assert "outcome=cancelled" in caplog.text


async def test_neither_the_key_nor_message_text_reaches_the_logs(hailiq, caplog):
    """Logs say how a request went, never what was in it."""
    caplog.set_level("DEBUG")
    secret = "the duke is secretly a dragon"

    await collect(hailiq.chat_stream("fast", [Message("user", secret)]))

    assert "provider=groq outcome=done" in caplog.text
    assert secret not in caplog.text
    assert fake_hailiq.KEY not in caplog.text


def test_the_timeout_outlasts_hailiqs_own():
    """HailIQ's 120 s deadline error arrives before LoreIQ gives up; connecting fails fast."""
    assert TIMEOUT.connect == 3
    assert TIMEOUT.read > 120
