"""The Ollama client: listing models, streaming chat replies, embeddings, and how each failure
is reported."""

import json
from collections.abc import AsyncIterator, Callable

import httpx2
import pytest

import fake_ollama
from loreiq_core.models import (
    InstalledModel,
    Message,
    ModelError,
    ModelNotFound,
    ModelUnavailable,
    RunOptions,
    is_installed,
)
from loreiq_core.ollama import TIMEOUT, OllamaClient

pytestmark = pytest.mark.anyio

URL = "http://ollama.test"
HELLO = [Message("user", "a shady innkeeper")]


def mock_client(handler: Callable[[httpx2.Request], httpx2.Response]) -> OllamaClient:
    return OllamaClient(URL, transport=httpx2.MockTransport(handler))


def ndjson(*objects: dict) -> bytes:
    return b"".join(json.dumps(o).encode() + b"\n" for o in objects)


def piece(text: str) -> dict:
    return {"message": {"role": "assistant", "content": text}, "done": False}


DONE = {"message": {"role": "assistant", "content": ""}, "done": True}


async def collect(stream: AsyncIterator[str]) -> str:
    return "".join([p async for p in stream])


# --- Against the fake Ollama ---------------------------------------------------


async def test_list_models(ollama):
    assert await ollama.list_models() == [
        "fake-model:latest",
        "fake-small:latest",
        "fake-embed:latest",
    ]


async def test_installed_models_have_their_sizes(ollama):
    models = await ollama.installed_models()

    assert models[1] == InstalledModel(
        name="fake-small:latest", size=3_000_000_000, parameter_size="4B"
    )


async def test_a_chat_model_can_chat_and_an_embedding_model_cant(ollama):
    assert await ollama.can_chat(fake_ollama.SMALL_MODEL) is True
    assert await ollama.can_chat(fake_ollama.EMBED_MODEL) is False


@pytest.mark.parametrize(
    "response",
    [
        httpx2.Response(200, json={"details": {}}),  # an Ollama too old to say
        httpx2.Response(200, json={"capabilities": "completion"}),
        httpx2.Response(404, json={"error": "not found"}),
        httpx2.Response(200, text="<html>"),
    ],
)
async def test_a_model_is_assumed_to_chat_when_ollama_doesnt_say(response):
    assert await mock_client(lambda request: response).can_chat("m") is True


async def test_load_loads_the_model(ollama):
    await ollama.load(fake_ollama.SMALL_MODEL, RunOptions(keep_alive="30m"))


async def test_loading_a_model_that_isnt_installed_raises_model_not_found(ollama):
    with pytest.raises(ModelNotFound):
        await ollama.load("gemma3:27b", RunOptions())


async def test_chat_stream_yields_the_reply_in_pieces(ollama):
    pieces = [p async for p in ollama.chat_stream(fake_ollama.MODEL, HELLO)]

    assert len(pieces) > 3
    assert "".join(pieces).startswith("Here are three ideas about: a shady innkeeper")


async def test_unknown_model_raises_model_not_found(ollama):
    with pytest.raises(ModelNotFound) as caught:
        await collect(ollama.chat_stream("gemma3:12b", HELLO))

    assert caught.value.model == "gemma3:12b"
    assert "gemma3:12b" in str(caught.value)


async def test_error_partway_raises_model_error_with_ollamas_message(ollama):
    received = []
    with pytest.raises(ModelError) as caught:
        async for p in ollama.chat_stream(fake_ollama.MODEL, [Message("user", "x [fake:error]")]):
            received.append(p)

    assert received, "pieces before the error still arrive"
    assert str(caught.value) == fake_ollama.ERROR_MESSAGE
    assert not isinstance(caught.value, (ModelUnavailable, ModelNotFound))


# --- Ollama unreachable ----------------------------------------------------------


async def test_refused_connection_on_list_raises_unavailable(refusing):
    with pytest.raises(ModelUnavailable):
        await OllamaClient(URL, transport=refusing).list_models()


async def test_refused_connection_on_chat_raises_unavailable(refusing):
    with pytest.raises(ModelUnavailable):
        await collect(OllamaClient(URL, transport=refusing).chat_stream("m", HELLO))


async def test_connect_timeout_raises_unavailable():
    def handler(request):
        raise httpx2.ConnectTimeout("timed out", request=request)

    with pytest.raises(ModelUnavailable):
        await mock_client(handler).list_models()


# --- Protocol details ---------------------------------------------------------------


async def test_chat_sends_the_run_options():
    seen = {}

    def handler(request):
        seen["body"] = json.loads(request.content)
        return httpx2.Response(200, content=ndjson(piece("ok"), DONE))

    options = RunOptions(num_ctx=4096, num_predict=300, keep_alive="30m")
    await collect(mock_client(handler).chat_stream("gemma3:4b", HELLO, options))

    assert seen["body"]["options"] == {"num_ctx": 4096, "num_predict": 300}
    assert seen["body"]["keep_alive"] == "30m"


async def test_options_left_unset_are_left_to_ollama():
    seen = {}

    def handler(request):
        seen["body"] = json.loads(request.content)
        return httpx2.Response(200, content=ndjson(piece("ok"), DONE))

    await collect(mock_client(handler).chat_stream("m", HELLO, RunOptions(num_ctx=2048)))

    assert seen["body"]["options"] == {"num_ctx": 2048}
    assert "keep_alive" not in seen["body"]
    assert "think" not in seen["body"]


async def test_chat_can_turn_thinking_off():
    seen = {}

    def handler(request):
        seen["body"] = json.loads(request.content)
        return httpx2.Response(200, content=ndjson(piece("ok"), DONE))

    await collect(mock_client(handler).chat_stream("m", HELLO, RunOptions(think=False)))

    # A top-level field, not one of the model options.
    assert seen["body"]["think"] is False
    assert "options" not in seen["body"]


async def test_load_sends_no_messages_and_the_options():
    seen = {}

    def handler(request):
        seen["path"] = request.url.path
        seen["body"] = json.loads(request.content)
        return httpx2.Response(200, json={"done": True, "done_reason": "load"})

    await mock_client(handler).load("gemma3:4b", RunOptions(num_ctx=4096, keep_alive="30m"))

    assert seen["path"] == "/api/chat"
    assert seen["body"] == {
        "model": "gemma3:4b",
        "messages": [],
        "options": {"num_ctx": 4096},
        "keep_alive": "30m",
    }


@pytest.mark.parametrize(("status", "error"), [(500, ModelError), (404, ModelNotFound)])
async def test_load_failures_raise_model_errors(status, error):
    client = mock_client(lambda request: httpx2.Response(status, json={"error": "boom"}))

    with pytest.raises(error):
        await client.load("m", RunOptions())


async def test_load_when_ollama_is_down_is_unavailable():
    def refuse(request):
        raise httpx2.ConnectError("refused")

    with pytest.raises(ModelUnavailable):
        await mock_client(refuse).load("m", RunOptions())


async def test_a_model_list_without_sizes_still_reads():
    body = {"models": [{"name": "odd:latest"}, {"name": "neg", "size": -1, "details": None}]}
    client = mock_client(lambda request: httpx2.Response(200, json=body))

    assert await client.installed_models() == [
        InstalledModel(name="odd:latest", size=0, parameter_size=""),
        InstalledModel(name="neg", size=0, parameter_size=""),
    ]


async def test_chat_sends_model_messages_and_stream_flag():
    seen = {}

    def handler(request):
        seen["path"] = request.url.path
        seen["body"] = json.loads(request.content)
        return httpx2.Response(200, content=ndjson(piece("ok"), DONE))

    messages = [Message("system", "persona"), Message("user", "hi")]
    await collect(mock_client(handler).chat_stream("gemma3:12b", messages))

    assert seen["path"] == "/api/chat"
    assert seen["body"] == {
        "model": "gemma3:12b",
        "messages": [{"role": "system", "content": "persona"}, {"role": "user", "content": "hi"}],
        "stream": True,
    }


async def test_blank_lines_and_empty_pieces_are_skipped():
    body = ndjson(piece("a"), piece("")) + b"\n" + ndjson(piece("b"), DONE)
    client = mock_client(lambda request: httpx2.Response(200, content=body))

    assert [p async for p in client.chat_stream("m", HELLO)] == ["a", "b"]


async def test_stream_ending_without_done_is_an_error():
    client = mock_client(lambda request: httpx2.Response(200, content=ndjson(piece("a"))))

    with pytest.raises(ModelError, match="without finishing"):
        await collect(client.chat_stream("m", HELLO))


async def test_unreadable_line_is_an_error():
    client = mock_client(lambda request: httpx2.Response(200, content=b"not json\n"))

    with pytest.raises(ModelError, match="couldn't read"):
        await collect(client.chat_stream("m", HELLO))


async def test_other_error_status_uses_ollamas_error_text():
    client = mock_client(lambda request: httpx2.Response(500, json={"error": "out of memory"}))

    with pytest.raises(ModelError, match="out of memory"):
        await collect(client.chat_stream("m", HELLO))


async def test_error_status_without_json_reports_the_status():
    client = mock_client(lambda request: httpx2.Response(502, text="Bad Gateway"))

    with pytest.raises(ModelError, match="HTTP 502"):
        await client.list_models()


async def test_read_timeout_partway_is_an_error():
    class Stalls(httpx2.AsyncByteStream):
        async def __aiter__(self):
            yield ndjson(piece("a"))
            raise httpx2.ReadTimeout("no data")

    client = mock_client(lambda request: httpx2.Response(200, stream=Stalls()))

    with pytest.raises(ModelError, match="stopped responding"):
        await collect(client.chat_stream("m", HELLO))


async def test_closing_the_stream_early_closes_the_ollama_connection():
    """When the user presses Stop, Ollama must stop generating."""
    closed = []

    class Endless(httpx2.AsyncByteStream):
        async def __aiter__(self):
            while True:
                yield ndjson(piece("word "))

        async def aclose(self):
            closed.append(True)

    client = mock_client(lambda request: httpx2.Response(200, stream=Endless()))
    stream = client.chat_stream("m", HELLO)

    assert await anext(stream) == "word "
    await stream.aclose()

    assert closed == [True]


async def test_message_text_never_reaches_the_logs(ollama, caplog):
    caplog.set_level("DEBUG", logger="loreiq_core")
    secret = "the duke is secretly a dragon"

    await collect(ollama.chat_stream(fake_ollama.MODEL, [Message("user", secret)]))

    assert "outcome=done" in caplog.text
    assert secret not in caplog.text


def test_timeouts_fail_fast_on_connect_but_wait_for_a_cold_model():
    assert TIMEOUT.connect == 3
    assert TIMEOUT.read == 120


@pytest.mark.parametrize(
    ("model", "installed", "expected"),
    [
        ("gemma3:12b", ["gemma3:12b"], True),
        ("fake-model", ["fake-model:latest"], True),
        ("fake-model:latest", ["fake-model"], True),
        ("gemma3:12b", ["gemma3:4b"], False),
        ("gemma3", ["gemma3:12b"], False),
        ("anything", [], False),
    ],
)
def test_is_installed(model, installed, expected):
    assert is_installed(model, installed) is expected


async def test_a_line_that_is_not_an_object_is_an_error():
    client = mock_client(lambda request: httpx2.Response(200, content=b"[1, 2]\n"))

    with pytest.raises(ModelError, match="couldn't read"):
        await collect(client.chat_stream("m", HELLO))


async def test_connection_dropped_partway_is_an_error():
    class Drops(httpx2.AsyncByteStream):
        async def __aiter__(self):
            yield ndjson(piece("a"))
            raise httpx2.RemoteProtocolError("peer closed connection")

    client = mock_client(lambda request: httpx2.Response(200, stream=Drops()))

    with pytest.raises(ModelError, match="Lost the connection"):
        await collect(client.chat_stream("m", HELLO))


async def test_other_transport_failure_on_list_is_an_error():
    def handler(request):
        raise httpx2.RemoteProtocolError("garbled", request=request)

    with pytest.raises(ModelError) as caught:
        await mock_client(handler).list_models()

    assert not isinstance(caught.value, ModelUnavailable)


@pytest.mark.parametrize(
    "body",
    [
        b"<html>Proxy login</html>",
        b"[1, 2]",
        b'{"models": "nope"}',
        b'{"models": [{"size": 1}]}',
        b'{"models": ["gemma3:12b"]}',
        b'{"models": [{"name": 5}]}',
    ],
)
async def test_unreadable_model_list_is_a_model_error(body):
    client = mock_client(lambda request: httpx2.Response(200, content=body))

    with pytest.raises(ModelError, match="couldn't read"):
        await client.list_models()


# --- Embeddings ------------------------------------------------------------------------


async def test_embed_returns_one_vector_per_text_in_order(ollama):
    vectors = await ollama.embed(fake_ollama.EMBED_MODEL, ["the smith", "the harbour"])

    assert [len(vector) for vector in vectors] == [fake_ollama.EMBED_DIMENSIONS] * 2
    assert vectors == [fake_ollama.embedding("the smith"), fake_ollama.embedding("the harbour")]


async def test_embed_sends_the_model_and_every_text():
    seen = {}

    def handler(request: httpx2.Request) -> httpx2.Response:
        seen.update(path=request.url.path, body=json.loads(request.content))
        return httpx2.Response(200, json={"embeddings": [[0.1, 0.2]]})

    await mock_client(handler).embed("nomic-embed-text", ["one"])

    assert seen == {"path": "/api/embed", "body": {"model": "nomic-embed-text", "input": ["one"]}}


async def test_embed_with_an_unknown_model_raises_model_not_found(ollama):
    with pytest.raises(ModelNotFound) as raised:
        await ollama.embed("nomic-embed-text", ["one"])

    assert raised.value.model == "nomic-embed-text"


async def test_embed_with_ollama_down_raises_unavailable(refusing):
    with pytest.raises(ModelUnavailable):
        await OllamaClient(URL, transport=refusing).embed("fake-embed", ["one"])


async def test_embed_error_status_uses_ollamas_error_text():
    client = mock_client(lambda request: httpx2.Response(500, json={"error": "out of memory"}))

    with pytest.raises(ModelError, match="out of memory"):
        await client.embed("fake-embed", ["one"])


@pytest.mark.parametrize(
    "body",
    [
        "<html>login</html>",
        json.dumps({"vectors": []}),
        json.dumps({"embeddings": [[0.1]]}),  # one vector for two texts
        json.dumps({"embeddings": [[0.1, 0.2], [0.3]]}),  # lengths differ
        json.dumps({"embeddings": [[], []]}),
        json.dumps({"embeddings": [["a", "b"], [0.1, 0.2]]}),
    ],
)
async def test_unreadable_embeddings_are_a_model_error(body):
    client = mock_client(lambda request: httpx2.Response(200, text=body))

    with pytest.raises(ModelError, match="couldn't read"):
        await client.embed("fake-embed", ["one", "two"])


async def test_embedded_text_never_reaches_the_logs(ollama, caplog):
    caplog.set_level("DEBUG", logger="loreiq_core")

    await ollama.embed(fake_ollama.EMBED_MODEL, ["Borin secretly serves the Ashen King"])

    assert "Ashen" not in caplog.text
    assert "texts=1" in caplog.text
