"""Which provider writes a reply: HailIQ or Ollama per mode, the fallback, and what's sent."""

import json
import logging
from collections.abc import AsyncIterator, Callable

import anyio
import httpx2
import pytest
from conftest import refusing_transport, wait_for_titles
from fastapi.testclient import TestClient
from test_chat import RecordingModel
from test_search_index import settle

import fake_hailiq
from loreiq_core import replies
from loreiq_core.db import connect, database_path, utc_now
from loreiq_core.hailiq import HailIQClient
from loreiq_core.models import ModelError, ModelNotFound, ModelUnavailable

URL = "http://hailiq.test/v1"
USED_UP = "None of HailIQ's models could answer."


class Cloud:
    """The fake HailIQ behind a transport that records what it's asked."""

    def __init__(self, answer: Callable[[httpx2.Request], httpx2.Response] | None = None) -> None:
        """Set up the client.

        Args:
            answer: Replaces the fake HailIQ's own replies.
        """
        self.sent: list[dict] = []
        self.paths: list[str] = []
        fake = httpx2.ASGITransport(app=fake_hailiq.app)

        async def handle(request: httpx2.Request) -> httpx2.Response:
            """Record a request and pass it on.

            Args:
                request: What LoreIQ sent.

            Returns:
                The fake's response, or `answer`'s.
            """
            self.paths.append(request.url.path)
            if request.content:  # listing the aliases sends nothing
                self.sent.append(json.loads(request.content))
            return answer(request) if answer else await fake.handle_async_request(request)

        self.client = HailIQClient(URL, fake_hailiq.KEY, transport=httpx2.MockTransport(handle))


class FailingModel(RecordingModel):
    """An Ollama whose replies fail before any text."""

    def __init__(self, error: ModelError) -> None:
        """Keep the error to raise.

        Args:
            error: What every reply raises.
        """
        super().__init__()
        self.error = error

    async def chat_stream(self, model, messages, options=None) -> AsyncIterator[str]:
        """Fail at once.

        Args:
            model: Ignored.
            messages: Ignored.
            options: Ignored.

        Yields:
            Nothing.

        Raises:
            ModelError: Always.
        """
        raise self.error
        yield ""


def use_hailiq(client: TestClient, *modes: str) -> None:
    """Switch modes to HailIQ.

    Args:
        client: The app.
        modes: "prep", "live" or both.
    """
    choice = {"provider": "hailiq", "confirm_hailiq": True}
    for mode in modes:
        response = client.put(f"/api/model-settings/{mode}", json=choice)
        assert response.status_code == 200


def new_campaign(client: TestClient) -> str:
    """Create a campaign.

    Args:
        client: The app.

    Returns:
        Its API path.
    """
    body = {"name": "Vellmark", "description": ""}
    return f"/api/campaigns/{client.post('/api/campaigns', json=body).json()['id']}"


def read(response) -> tuple[dict, str, dict]:
    """Split a streamed reply.

    Args:
        response: The finished response.

    Returns:
        Who answered, the text, and the last event.
    """
    assert response.status_code == 200, response.text
    events = [json.loads(line) for line in response.text.splitlines() if line]
    sources = next(event for event in events if event["type"] == "sources")
    text = "".join(event["text"] for event in events if event["type"] == "token")
    return sources["answer"], text, events[-1]


def say(client: TestClient, campaign: str, message: str = "hi"):
    """Send a chat message.

    Args:
        client: The app.
        campaign: The campaign's API path.
        message: The message.

    Returns:
        The response.
    """
    return client.post(f"{campaign}/chat", json={"message": message})


# --- Which provider ---------------------------------------------------------------------


def test_until_its_chosen_hailiq_gets_nothing(make_client):
    """Being set up isn't enough: Ollama is the default."""
    cloud, ollama = Cloud(), RecordingModel()
    client = make_client(model=ollama, hailiq=cloud.client)
    campaign = new_campaign(client)

    answer, text, _ = read(say(client, campaign))
    wait_for_titles(client)

    assert text == "ok" and cloud.sent == []
    assert answer == {"provider": "ollama", "via": None, "model": "fake-model", "fallback": None}


def test_a_saved_hailiq_choice_waits_while_the_key_is_missing(make_client):
    """Taking the key out of .env goes back to Ollama; putting it back restores the choice."""
    cloud = Cloud()
    use_hailiq(make_client(hailiq=cloud.client), "prep")

    without = make_client(model=RecordingModel())
    answer, _, _ = read(say(without, new_campaign(without)))
    assert answer["provider"] == "ollama" and answer["fallback"] is None
    assert without.get("/api/model-settings").json()["prep"]["provider"] == "ollama"

    again = make_client(hailiq=Cloud().client)
    assert again.get("/api/model-settings").json()["prep"]["provider"] == "hailiq"


def test_each_mode_uses_its_own_provider(make_client):
    """Live on HailIQ leaves Prep on Ollama."""
    cloud, ollama = Cloud(), RecordingModel()
    client = make_client(model=ollama, hailiq=cloud.client)
    campaign = new_campaign(client)
    use_hailiq(client, "live")

    answer, text, last = read(client.post(f"{campaign}/quick/npc", json={}))
    assert answer == {
        "provider": "hailiq",
        "via": fake_hailiq.PROVIDER,
        "model": fake_hailiq.MODEL,
        "fallback": None,
    }
    assert text.startswith("HailIQ fast, free, open:") and last == {"type": "done"}
    assert ollama.sent == []

    assert read(say(client, campaign))[0]["provider"] == "ollama"
    assert len(cloud.sent) == 1


@pytest.mark.parametrize(
    ("path", "body"),
    [
        ("chat", {"message": "hi"}),
        ("chat", {"quick": {"button": "npc"}}),
        ("chat", {"prep": {"action": "generate", "choice": "NPC"}}),
        ("quick/npc", {"mode": "prep"}),
        ("continue", {"text": "The door creaks."}),
        ("suggest-edit", {"note": "Borin", "request": "add a rumor"}),
        ("fill-template", {"note": "# Borin", "template": "Person", "open": ["Race"]}),
    ],
)
def test_every_prep_reply_can_come_from_hailiq(make_client, path, body):
    """Chat, quick buttons, Prep actions and the plugin's three requests."""
    cloud, ollama = Cloud(), RecordingModel()
    client = make_client(model=ollama, hailiq=cloud.client)
    campaign = new_campaign(client)
    use_hailiq(client, "prep")

    answer, text, _ = read(client.post(f"{campaign}/{path}", json=body))
    wait_for_titles(client)

    assert answer["provider"] == "hailiq" and text.startswith("HailIQ smart")
    assert ollama.sent == [] and ollama.title_requests == []


def test_a_new_chat_is_titled_by_hailiq_too(make_client):
    """The title is one more HailIQ request, with only the title prompt."""
    cloud = Cloud()
    client = make_client(hailiq=cloud.client)
    use_hailiq(client, "prep")

    read(say(client, new_campaign(client)))
    wait_for_titles(client)

    assert len(cloud.sent) == 2
    assert [message["role"] for message in cloud.sent[1]["messages"]] == ["user"]


def test_embeddings_stay_on_ollama(make_client):
    """The question is embedded by Ollama even when HailIQ writes the reply."""
    embedded: list[str] = []

    class Embedding(RecordingModel):
        """Records what it embeds."""

        async def embed(self, model, texts):
            """Record the texts, then embed them.

            Args:
                model: The embedding model.
                texts: What to embed.

            Returns:
                One vector per text.
            """
            embedded.extend(texts)
            return await super().embed(model, texts)

    cloud = Cloud()
    client = make_client(model=Embedding(), hailiq=cloud.client)
    campaign = new_campaign(client)
    entry = {"type": "npc", "name": "Borin", "body": "A dwarf smith."}
    assert client.post(f"{campaign}/lore", json=entry).status_code == 201
    settle(client)  # meaning search starts once the entry is embedded
    use_hailiq(client, "prep")
    read(say(client, campaign, "who runs the forge?"))
    wait_for_titles(client)

    assert any("who runs the forge?" in text for text in embedded)
    assert set(cloud.paths) == {"/v1/chat/completions"}


def test_dm_only_notes_go_to_hailiq(make_client):
    """HailIQ gets the same lore a local reply does."""
    cloud = Cloud()
    client = make_client(hailiq=cloud.client)
    campaign = new_campaign(client)
    entry = {"type": "npc", "name": "Borin", "body": "Secretly a dragon.", "dm_only": True}
    assert client.post(f"{campaign}/lore", json=entry).status_code == 201
    use_hailiq(client, "prep")
    read(say(client, campaign, "Tell me about Borin"))

    assert "Secretly a dragon." in cloud.sent[0]["messages"][0]["content"]


def test_the_paid_and_privacy_choices_go_with_both_modes(make_client):
    """One setting each, for every HailIQ reply."""
    cloud = Cloud()
    client = make_client(hailiq=cloud.client)
    campaign = new_campaign(client)
    use_hailiq(client, "prep", "live")
    choices = {"paid_replies": "paid", "privacy": "no-train"}
    assert client.put("/api/hailiq-settings", json=choices).status_code == 200
    client.put("/api/model-settings/live", json={"alias": "smart"})

    read(client.post(f"{campaign}/quick/npc", json={}))
    read(say(client, campaign))
    wait_for_titles(client)

    assert {(s["mode"], s["privacy"], s["model"]) for s in cloud.sent} == {
        ("paid", "no-train", "smart")
    }


# --- Falling back -----------------------------------------------------------------------


def refuse(request: httpx2.Request) -> httpx2.Response:
    """A HailIQ that isn't running.

    Args:
        request: Ignored.

    Raises:
        httpx2.ConnectError: Always.
    """
    raise httpx2.ConnectError("refused")


@pytest.mark.parametrize(
    ("answer", "reason"),
    [
        (refuse, "Can't reach HailIQ."),
        (lambda _: httpx2.Response(500), "HailIQ returned HTTP 500."),
        (
            lambda _: httpx2.Response(403, json={"error": {"code": "paid_not_allowed"}}),
            "HailIQ doesn't allow paid replies for LoreIQ's app.",
        ),
        (
            lambda _: httpx2.Response(200, content=b"data: [DONE]\n\n"),
            "HailIQ sent an empty reply.",
        ),
    ],
)
def test_a_failure_before_any_text_falls_back_to_ollama(make_client, answer, reason):
    """The reply comes from Ollama, with its own model, and says why."""
    ollama = RecordingModel()
    client = make_client(model=ollama, hailiq=Cloud(answer).client)
    campaign = new_campaign(client)
    use_hailiq(client, "prep")

    found, text, last = read(say(client, campaign))

    assert found == {
        "provider": "ollama",
        "via": None,
        "model": "fake-model",
        "fallback": reason,
    }
    assert text == "ok" and last == {"type": "done"}
    assert ollama.options is not None and ollama.options.num_ctx == 8192


def test_a_slow_hailiq_falls_back_to_ollama(make_client, monkeypatch):
    """Each mode has its own limit on the wait for the first text."""
    assert replies.FIRST_TEXT_SECONDS == {"live": 10, "prep": 30}
    monkeypatch.setitem(replies.FIRST_TEXT_SECONDS, "live", 0.05)
    cancelled: list[bool] = []

    async def hang(request: httpx2.Request) -> httpx2.Response:
        """Never answer.

        Args:
            request: Ignored.

        Returns:
            Nothing in practice: the request is given up first.
        """
        try:
            await anyio.sleep(60)
        finally:
            cancelled.append(True)
        return httpx2.Response(200)

    hailiq = HailIQClient(URL, "k", transport=httpx2.MockTransport(hang))
    client = make_client(model=RecordingModel(), hailiq=hailiq)
    campaign = new_campaign(client)
    use_hailiq(client, "live")

    answer, text, _ = read(client.post(f"{campaign}/quick/npc", json={}))

    assert answer["fallback"] == "HailIQ didn't answer within 0.05 seconds."
    assert text == "ok" and cancelled == [True]


def test_the_limit_is_only_for_the_first_text(make_client, monkeypatch):
    """A reply that started in time may take as long as it needs."""
    monkeypatch.setitem(replies.FIRST_TEXT_SECONDS, "prep", 0.5)

    async def slowly() -> AsyncIterator[bytes]:
        """Send one piece at once and the next after the limit.

        Yields:
            Server-sent events.
        """
        yield b'data: {"choices": [{"delta": {"content": "one "}}]}\n\n'
        await anyio.sleep(0.8)
        yield b'data: {"choices": [{"delta": {"content": "two"}}]}\n\ndata: [DONE]\n\n'

    cloud = Cloud(lambda _: httpx2.Response(200, content=slowly()))
    client = make_client(model=RecordingModel(), hailiq=cloud.client)
    use_hailiq(client, "prep")

    answer, text, last = read(say(client, new_campaign(client)))

    assert (answer["provider"], text, last["type"]) == ("hailiq", "one two", "done")


def test_a_failure_after_some_text_is_shown_not_hidden(make_client):
    """Ollama never finishes a reply HailIQ began."""
    ollama = RecordingModel()
    client = make_client(model=ollama, hailiq=Cloud().client)
    use_hailiq(client, "prep")

    answer, text, last = read(say(client, new_campaign(client), "[fake:hailiq-error]"))

    assert answer["provider"] == "hailiq" and text == "HailIQ smart,"
    assert last == {
        "type": "error",
        "code": "hailiq_error",
        "message": fake_hailiq.ERROR_MESSAGE,
    }
    assert ollama.sent == []


@pytest.mark.parametrize(
    ("error", "reason"),
    [
        (ModelUnavailable("Can't reach Ollama."), "Can't reach Ollama."),
        (ModelNotFound("fake-model"), 'The Prep model "fake-model" isn\'t installed.'),
    ],
)
def test_when_both_fail_the_error_gives_both_reasons(make_client, error, reason):
    """The DM sees everything that needs fixing."""
    client = make_client(model=FailingModel(error), hailiq=Cloud().client)
    use_hailiq(client, "prep")

    response = say(client, new_campaign(client), "[fake:hailiq-used-up]")

    assert response.status_code == 503
    detail = response.json()["detail"]
    assert detail["code"] == "hailiq_error"
    assert detail["message"].startswith(f"{USED_UP} Ollama couldn't answer either: {reason}")


def test_a_fallback_that_breaks_partway_gives_both_reasons(make_client):
    """The text so far stays, and the error still says why HailIQ didn't answer."""

    class Breaking(RecordingModel):
        """An Ollama that stops after one piece."""

        async def chat_stream(self, model, messages, options=None) -> AsyncIterator[str]:
            """Send one piece, then fail.

            Args:
                model: Ignored.
                messages: Ignored.
                options: Ignored.

            Yields:
                One piece.

            Raises:
                ModelError: Always, after it.
            """
            yield "Half"
            raise ModelError("Ollama stopped.")

    client = make_client(model=Breaking(), hailiq=Cloud().client)
    use_hailiq(client, "prep")

    _, text, last = read(say(client, new_campaign(client), "[fake:hailiq-used-up]"))

    assert text == "Half"
    assert last == {
        "type": "error",
        "code": "hailiq_error",
        "message": f"{USED_UP} Ollama couldn't answer either: Ollama stopped.",
    }


def test_a_failed_title_never_logs_what_hailiq_quoted(make_client, caplog):
    """A provider's error can repeat the prompt."""
    caplog.set_level(logging.INFO, logger="loreiq_core")
    good = b'data: {"choices": [{"delta": {"content": "A reply"}}]}\n\ndata: [DONE]\n\n'
    bad = (
        b'data: {"choices": [{"delta": {"content": "A"}}]}\n\n'
        b'data: {"error": {"message": "rejected: the secret heir", "code": "the secret heir"}}\n\n'
    )

    def answer(request: httpx2.Request) -> httpx2.Response:
        """Answer the chat, and break off the title (the request with no system message).

        Args:
            request: What LoreIQ sent.

        Returns:
            The streamed response.
        """
        is_title = len(json.loads(request.content)["messages"]) == 1
        return httpx2.Response(200, content=bad if is_title else good)

    client = make_client(hailiq=Cloud(answer).client)
    use_hailiq(client, "prep")
    read(say(client, new_campaign(client)))
    wait_for_titles(client)

    assert "couldn't title conversation 1: HailIQError" in caplog.text
    assert "secret heir" not in caplog.text


def test_the_status_says_who_answers_in_each_mode(make_client):
    """So the web app doesn't hold Send for an Ollama it doesn't need."""
    client = make_client(hailiq=Cloud().client)
    use_hailiq(client, "prep")
    status = client.get("/api/status").json()

    assert (status["prep_provider"], status["live_provider"]) == ("hailiq", "ollama")


def test_the_log_says_why_without_any_text(make_client, caplog):
    """Metadata only: prompts carry DM-only notes."""
    caplog.set_level(logging.INFO, logger="loreiq_core")
    client = make_client(model=RecordingModel(), hailiq=Cloud().client)
    use_hailiq(client, "prep")

    read(say(client, new_campaign(client), "the secret heir [fake:hailiq-used-up]"))

    assert "prep reply fell back to Ollama: all_models_failed" in caplog.text
    assert "secret heir" not in caplog.text


def test_who_answered_is_saved_with_the_reply(make_client):
    """A reloaded chat still knows."""
    client = make_client(hailiq=Cloud().client)
    campaign = new_campaign(client)
    use_hailiq(client, "prep")
    answer, _, _ = read(say(client, campaign))

    saved = client.get(f"{campaign}/conversations/latest").json()
    assert saved["messages"][1]["sources"]["answer"] == answer


# --- The settings -----------------------------------------------------------------------


def test_the_settings_start_free_open_and_on_ollama(client):
    """Nothing costs money or leaves the Mac until it's changed."""
    body = client.get("/api/model-settings").json()

    assert body["hailiq"] == {
        "ready": False,
        "confirmed": False,
        "paid_replies": "free",
        "privacy": "open",
    }
    assert [(body[m]["provider"], body[m]["alias"]) for m in ("prep", "live")] == [
        ("ollama", "smart"),
        ("ollama", "fast"),
    ]


def test_hailiq_cant_be_picked_until_its_set_up(client):
    """And the message says how."""
    response = client.put("/api/model-settings/live", json={"provider": "hailiq"})

    assert response.status_code == 422
    assert response.json()["detail"]["code"] == "hailiq_not_set_up"
    assert "HAILIQ_KEY" in response.json()["detail"]["message"]


def test_hailiq_cant_be_picked_until_the_dm_confirms_it(make_client):
    """Confirming once covers both modes, and undoing it sends nothing more to HailIQ."""
    cloud = Cloud()
    client = make_client(model=RecordingModel(), hailiq=cloud.client)

    refused = client.put("/api/model-settings/live", json={"provider": "hailiq", "alias": "smart"})
    assert refused.status_code == 422
    assert refused.json()["detail"]["code"] == "hailiq_not_confirmed"
    live = client.get("/api/model-settings").json()["live"]
    assert (live["provider"], live["alias"]) == ("ollama", "fast")

    use_hailiq(client, "live", "prep")
    undone = client.put("/api/hailiq-settings", json={"confirmed": None}).json()
    assert undone["hailiq"]["confirmed"] is False
    assert (undone["live"]["provider"], undone["prep"]["provider"]) == ("ollama", "ollama")
    read(say(client, new_campaign(client)))
    assert cloud.sent == []


def test_confirming_for_one_mode_never_switches_the_other(make_client, settings):
    """A choice saved before there was a confirmation showed as Ollama, so it's forgotten."""
    client = make_client(hailiq=Cloud().client)
    connection = connect(database_path(settings.data_dir))
    try:
        with connection:
            connection.execute(
                "INSERT INTO app_settings VALUES ('prep.provider', 'hailiq', ?)", (utc_now(),)
            )
    finally:
        connection.close()
    assert client.get("/api/model-settings").json()["prep"]["provider"] == "ollama"

    use_hailiq(client, "live")
    body = client.get("/api/model-settings").json()
    assert (body["live"]["provider"], body["prep"]["provider"]) == ("hailiq", "ollama")

    # Once confirmed, the other mode's own choice is left alone.
    use_hailiq(client, "prep", "live")
    body = client.get("/api/model-settings").json()
    assert (body["live"]["provider"], body["prep"]["provider"]) == ("hailiq", "hailiq")


def test_a_refused_change_saves_no_confirmation(make_client):
    """The confirmation and the switch are saved together or not at all."""
    client = make_client(hailiq=Cloud().client)
    change = {"provider": "hailiq", "confirm_hailiq": True, "model": "missing"}

    assert client.put("/api/model-settings/live", json=change).status_code == 422
    assert client.get("/api/model-settings").json()["hailiq"]["confirmed"] is False


def test_an_alias_may_have_spaces(make_client):
    """HailIQ allows it, and the picker offers whatever HailIQ lists."""
    body = make_client().put("/api/model-settings/live", json={"alias": "session prep"}).json()
    assert body["live"]["alias"] == "session prep"


def test_the_state_lists_the_aliases_and_sends_no_notes(make_client):
    """Only the ones that can chat, before anything is confirmed."""
    cloud = Cloud()
    client = make_client(hailiq=cloud.client)

    expected = {"state": "ok", "message": None, "aliases": ["fast", "smart"]}
    assert client.get("/api/hailiq").json() == expected
    assert (cloud.paths, cloud.sent) == (["/v1/models"], [])


def test_the_state_without_hailiq(client):
    """Not set up is a state, not an error."""
    assert client.get("/api/hailiq").json() == {
        "state": "not_set_up",
        "message": None,
        "aliases": [],
    }


@pytest.mark.parametrize(
    ("transport", "key", "state", "message"),
    [
        (refusing_transport(), "k", "unavailable", "Can't reach HailIQ."),
        (
            httpx2.ASGITransport(app=fake_hailiq.app),
            "wrong",
            "error",
            "HailIQ rejected LoreIQ's key. Check HAILIQ_KEY.",
        ),
    ],
)
def test_the_state_says_what_is_wrong(make_client, transport, key, state, message):
    """In words for the DM, and the settings still load."""
    client = make_client(hailiq=HailIQClient("http://hailiq.test/v1", key, transport=transport))

    expected = {"state": state, "message": message, "aliases": []}
    assert client.get("/api/hailiq").json() == expected
    assert client.get("/api/model-settings").status_code == 200


def test_the_choices_are_saved_and_null_resets_them(make_client):
    """They outlast a restart."""
    first = make_client(hailiq=Cloud().client)
    use_hailiq(first, "live")
    first.put("/api/model-settings/live", json={"alias": "cheap"})
    first.put("/api/hailiq-settings", json={"paid_replies": "free-first"})

    client = make_client(hailiq=Cloud().client)
    body = client.get("/api/model-settings").json()
    assert (body["live"]["provider"], body["live"]["alias"]) == ("hailiq", "cheap")
    assert body["hailiq"] == {
        "ready": True,
        "confirmed": True,
        "paid_replies": "free-first",
        "privacy": "open",
    }

    client.put("/api/model-settings/live", json={"provider": None, "alias": None})
    body = client.put("/api/hailiq-settings", json={"paid_replies": None}).json()
    assert (body["live"]["provider"], body["live"]["alias"]) == ("ollama", "fast")
    assert body["hailiq"]["paid_replies"] == "free"


def test_a_stored_choice_this_version_doesnt_know_never_costs_money(make_client, settings):
    """It counts as not saved."""
    client = make_client()
    connection = connect(database_path(settings.data_dir))
    try:
        with connection:
            connection.executemany(
                "INSERT INTO app_settings VALUES (?, ?, ?)",
                [(f"hailiq.{k}", "later", utc_now()) for k in ("paid_replies", "privacy")],
            )
    finally:
        connection.close()

    hailiq = client.get("/api/model-settings").json()["hailiq"]
    assert (hailiq["paid_replies"], hailiq["privacy"]) == ("free", "open")


@pytest.mark.parametrize(
    ("path", "body"),
    [
        ("hailiq-settings", {"paid_replies": "always"}),
        ("hailiq-settings", {"privacy": "none"}),
        ("hailiq-settings", {"confirmed": True}),
        ("model-settings/live", {"provider": "groq"}),
        ("model-settings/live", {"alias": ""}),
        ("model-settings/live", {"alias": "  "}),
        ("model-settings/live", {"alias": "x" * 201}),
    ],
)
def test_bad_choices_are_refused(client, path, body):
    """Checked before anything is saved."""
    assert client.put(f"/api/{path}", json=body).status_code == 422


def test_only_the_mac_changes_the_choices(make_device):
    """A paired phone can see them, not change them."""
    phone = make_device()

    assert phone.put("/api/hailiq-settings", json={"paid_replies": "paid"}).status_code == 403
    choice = {"provider": "hailiq", "confirm_hailiq": True}
    assert phone.put("/api/model-settings/live", json=choice).status_code == 403
    assert phone.put("/api/model-settings/live", json={"alias": "smart"}).status_code == 403


def test_opening_live_still_loads_ollamas_model(make_client):
    """So a fallback at the table doesn't wait for it."""
    ollama = RecordingModel()
    client = make_client(model=ollama, hailiq=Cloud().client)
    use_hailiq(client, "live")

    assert client.post("/api/model-settings/live/warm").status_code == 204
    assert [model for model, _ in ollama.loaded] == ["fake-model"]
