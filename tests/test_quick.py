"""Live mode's quick buttons and the Live feed."""

import asyncio
import json
import threading
import time

import httpx2
import pytest
from test_chat import RecordingModel, running_server
from test_pack import MINIMAL

import fake_ollama
from loreiq_core import quick
from loreiq_core.app import create_app
from loreiq_core.campaigns import Campaign
from loreiq_core.chat import OpenReply, SourcesEvent
from loreiq_core.db import connect, database_path
from loreiq_core.pack import active_pack, load
from loreiq_core.quick import MAX_INPUT, NO_INPUT, quick_messages, save_card
from loreiq_core.retrieve import Retrieval, RetrievedChunk, RetrievedEntry, estimate_tokens


def new_campaign(client, name="Vellmark", description="") -> int:
    response = client.post("/api/campaigns", json={"name": name, "description": description})
    assert response.status_code == 201
    return response.json()["id"]


def tap(client, campaign_id, button="npc", text=None):
    body = {} if text is None else {"input": text}
    return client.post(f"/api/campaigns/{campaign_id}/quick/{button}", json=body)


def events(response) -> list[dict]:
    return [json.loads(line) for line in response.text.splitlines() if line]


def cards(client, campaign_id, **params) -> dict:
    response = client.get(f"/api/campaigns/{campaign_id}/live-cards", params=params)
    assert response.status_code == 200
    return response.json()


def add_entry(client, campaign_id, name, body, **fields):
    response = client.post(
        f"/api/campaigns/{campaign_id}/lore",
        json={"type": "npc", "name": name, "body": body, **fields},
    )
    assert response.status_code == 201


@pytest.fixture
def recording(make_client):
    model = RecordingModel(("1. Mara ", "(new)\n", "2. Tobin\n", "3. Wex"))
    return model, make_client(model=model)


# --- The reply -------------------------------------------------------------------------


def test_a_tap_streams_sources_then_the_reply_then_done(client):
    campaign = new_campaign(client)
    response = tap(client, campaign)
    assert response.status_code == 200
    stream = events(response)
    assert stream[0] == {"type": "sources", "entries": [], "search_note": None}
    assert stream[-1] == {"type": "done"}
    text = "".join(e["text"] for e in stream if e["type"] == "token")
    assert text.startswith("Here are three ideas about: Three new NPCs")
    assert "1. **The obvious choice.**" in text


def test_a_tap_sends_the_live_persona_the_campaign_and_the_template(recording):
    model, client = recording
    campaign = new_campaign(client, description="A cold coast.")
    tap(client, campaign, "tavern", "  in Brinemoor ")
    system, user = model.sent
    assert system.role == "system"
    assert system.content.startswith(active_pack().persona("live").rstrip())
    assert 'The campaign is "Vellmark".' in system.content and "A cold coast." in system.content
    assert user.role == "user"
    assert user.content.startswith("Three taverns or inns")
    assert user.content.rstrip().endswith("The DM adds: in Brinemoor")


def test_a_tap_without_context_says_the_dm_added_nothing(recording):
    model, client = recording
    tap(client, new_campaign(client), "rumor")
    assert model.sent[1].content.rstrip().endswith(f"The DM adds: {NO_INPUT}")


def test_the_lore_is_found_from_the_label_and_the_context(recording):
    model, client = recording
    campaign = new_campaign(client)
    add_entry(client, campaign, "Borin Ironhand", "The smith of Brinemoor.")
    add_entry(client, campaign, "Ysolde Venn", "A harbor pilot in the fog.")
    stream = events(tap(client, campaign, "npc", "the smith"))
    assert [e["name"] for e in stream[0]["entries"]][:1] == ["Borin Ironhand"]
    assert "## Borin Ironhand (NPC)" in model.sent[0].content


def test_npc_and_name_list_the_names_already_in_use(recording):
    model, client = recording
    campaign = new_campaign(client)
    add_entry(client, campaign, "Ysolde Venn", "A harbor pilot.", aliases=["The Pilot"])
    add_entry(client, campaign, "Borin Ironhand", "The smith.", dm_only=True, aliases=["the pilot"])
    add_entry(client, campaign, "Ælfric Thane", "A lord.")
    for button in ("npc", "name"):
        tap(client, campaign, button)
        assert (
            "Names already in use: Borin Ironhand, Ysolde Venn, Ælfric Thane, The Pilot"
            in model.sent[1].content
        ), button


def test_names_in_use_are_none_yet_in_an_empty_campaign(recording):
    model, client = recording
    tap(client, new_campaign(client), "name", "a ship")
    assert "Names already in use: (none yet)" in model.sent[1].content


def test_other_buttons_dont_read_the_names(recording, monkeypatch):
    model, client = recording
    campaign = new_campaign(client)
    add_entry(client, campaign, "Ysolde Venn", "A harbor pilot.")

    def refuse(*_):
        raise AssertionError("read the names")

    monkeypatch.setattr(quick, "names_in_use", refuse)
    assert tap(client, campaign, "tavern").status_code == 200
    assert "Ysolde Venn" not in model.sent[1].content


def test_names_in_use_stop_at_the_cap(client, monkeypatch):
    monkeypatch.setattr(quick, "MAX_NAMES", 2)
    campaign = new_campaign(client)
    for name in ("Cara", "Abel", "Bram"):
        add_entry(client, campaign, name, "Someone.")
    db_path = client.app.state.db_path  # type: ignore[attr-defined]
    assert quick.names_in_use(db_path, campaign) == ["Abel", "Bram"]


def test_names_in_use_fit_their_share_of_the_context_window():
    long_names = [f"{'Lord ' * 38}{n}" for n in range(200)]  # about 50 tokens each
    for num_ctx in (2048, 4096, 8192, 32768):
        kept = quick.fit_names(long_names, num_ctx)
        budget = min(quick.MAX_NAMES_TOKENS, num_ctx // quick.NAMES_SHARE)
        assert kept == long_names[: len(kept)]
        assert 0 < estimate_tokens(", ".join(kept)) <= budget
        assert estimate_tokens(", ".join(long_names[: len(kept) + 1])) > budget


def test_a_long_names_list_is_cut_to_fit_the_live_window(recording, monkeypatch):
    model, client = recording
    campaign = new_campaign(client)
    names = [f"{'Lord ' * 38}{n}" for n in range(200)]
    monkeypatch.setattr(quick, "names_in_use", lambda *_: names)
    tap(client, campaign, "npc")
    listed = model.sent[1].content.split("Names already in use: ", 1)[1].split("\n", 1)[0]
    assert names[0] in listed
    assert estimate_tokens(listed) <= 4096 // quick.NAMES_SHARE


def test_a_template_that_places_the_lore_itself_gets_it_there():
    pack = load(MINIMAL)
    campaign = Campaign(
        id=1,
        name="Vellmark",
        description="",
        created_at="",
        updated_at="",
        last_opened_at=None,
        lore_count=1,
    )
    entry = RetrievedEntry(
        id=1,
        name="Borin",
        type="npc",
        dm_only=False,
        score=1.0,
        reasons=[],
        chunks=[RetrievedChunk(id=1, position=0, heading="", text="The smith.", score=1.0)],
    )
    system, user = quick_messages(
        pack, pack.quick_button("rumor"), campaign, "", Retrieval(entries=[entry])
    )
    assert "Borin" not in system.content
    assert "Give three rumors heard in Vellmark" in user.content
    assert "## Borin" in user.content and "The smith." in user.content
    assert f"Context from the DM: {NO_INPUT}" in user.content


# --- Errors ----------------------------------------------------------------------------


def test_an_unknown_button_is_a_404(client):
    response = tap(client, new_campaign(client), "dragon")
    assert response.status_code == 404
    assert response.json()["detail"]["code"] == "quick_button_not_found"


def test_an_unknown_campaign_is_a_404(client):
    response = tap(client, 999)
    assert response.status_code == 404
    assert response.json()["detail"]["code"] == "campaign_not_found"


def test_context_longer_than_the_limit_is_refused(client):
    campaign = new_campaign(client)
    assert tap(client, campaign, text="x" * MAX_INPUT).status_code == 200
    assert tap(client, campaign, text="x" * (MAX_INPUT + 1)).status_code == 422


def test_a_model_that_isnt_installed_is_a_503_and_saves_no_card(make_client):
    client = make_client(live_model="missing-model")
    campaign = new_campaign(client)
    response = tap(client, campaign)
    assert response.status_code == 503
    assert response.json()["detail"] == {
        "code": "model_not_found",
        "message": 'The Live model "missing-model" isn\'t installed. Pick another in Settings,'
        " or run `ollama pull missing-model`.",
    }
    assert cards(client, campaign)["cards"] == []


def test_a_reply_that_fails_partway_ends_with_an_error_and_saves_no_card(client):
    campaign = new_campaign(client)
    stream = events(tap(client, campaign, text="[fake:error]"))
    assert stream[-1] == {
        "type": "error",
        "code": "ollama_error",
        "message": fake_ollama.ERROR_MESSAGE,
    }
    assert cards(client, campaign)["cards"] == []


# --- The feed --------------------------------------------------------------------------


def test_a_tap_asked_not_to_be_saved_makes_no_card(recording):
    """The Obsidian plugin's taps go into a note, not the Live feed."""
    _, client = recording
    campaign = new_campaign(client)

    response = client.post(f"/api/campaigns/{campaign}/quick/npc", json={"save": False})

    assert events(response)[-1] == {"type": "done"}
    assert cards(client, campaign)["cards"] == []


def test_a_tap_is_saved_unless_asked_not_to(recording):
    _, client = recording
    campaign = new_campaign(client)

    client.post(f"/api/campaigns/{campaign}/quick/npc", json={"save": True})

    assert len(cards(client, campaign)["cards"]) == 1


def test_a_finished_reply_is_saved_as_a_card(recording):
    _, client = recording
    campaign = new_campaign(client)
    add_entry(client, campaign, "Borin Ironhand", "The smith of Brinemoor.")
    stream = events(tap(client, campaign, "npc", "the smith"))
    (card,) = cards(client, campaign)["cards"]
    assert card["button"] == "npc" and card["input"] == "the smith"
    assert card["reply"] == "1. Mara (new)\n2. Tobin\n3. Wex"
    assert card["state"] == "done"
    assert card["sources"] == stream[0]
    assert card["created_at"].endswith("Z")


def test_the_feed_is_newest_first_in_pages(client):
    campaign = new_campaign(client)
    for button in ["npc", "tavern", "rumor", "name", "complication"]:
        tap(client, campaign, button)
    page = cards(client, campaign, limit=2)
    assert [c["button"] for c in page["cards"]] == ["complication", "name"]
    assert page["more"] is True
    older = cards(client, campaign, limit=2, before=page["cards"][-1]["id"])
    assert [c["button"] for c in older["cards"]] == ["rumor", "tavern"]
    last = cards(client, campaign, limit=2, before=older["cards"][-1]["id"])
    assert [c["button"] for c in last["cards"]] == ["npc"] and last["more"] is False


def test_each_campaign_has_its_own_feed(client):
    first, second = new_campaign(client), new_campaign(client, "Zaonus")
    tap(client, first)
    assert cards(client, second)["cards"] == []
    assert len(cards(client, first)["cards"]) == 1


def test_clearing_the_feed_empties_only_that_campaigns_feed(client):
    first, second = new_campaign(client), new_campaign(client, "Zaonus")
    tap(client, first)
    tap(client, second)
    assert client.delete(f"/api/campaigns/{first}/live-cards").status_code == 204
    assert cards(client, first) == {"cards": [], "more": False}
    assert len(cards(client, second)["cards"]) == 1


@pytest.mark.parametrize("method", ["get", "delete"])
def test_the_feed_of_an_unknown_campaign_is_a_404(client, method):
    response = getattr(client, method)("/api/campaigns/999/live-cards")
    assert response.status_code == 404


@pytest.mark.parametrize("limit", [0, 101])
def test_a_page_size_out_of_range_is_refused(client, limit):
    campaign = new_campaign(client)
    response = client.get(f"/api/campaigns/{campaign}/live-cards", params={"limit": limit})
    assert response.status_code == 422


def test_a_card_for_a_campaign_deleted_mid_reply_is_dropped_quietly(client, settings):
    campaign = new_campaign(client)
    client.delete(f"/api/campaigns/{campaign}")

    async def nothing():
        if False:
            yield ""

    reply = OpenReply(SourcesEvent(entries=[]), "1.", nothing())
    path = database_path(settings.data_dir)
    save_card(path, campaign, "npc", "", ["1. Mara"], reply, "done")
    connection = connect(path)
    try:
        assert connection.execute("SELECT count(*) FROM live_cards").fetchone()[0] == 0
    finally:
        connection.close()


def test_the_pack_lists_its_quick_buttons(client):
    buttons = client.get("/api/pack").json()["quick_buttons"]
    assert [b["id"] for b in buttons] == ["npc", "tavern", "rumor", "complication", "name"]
    assert buttons[0] == {"id": "npc", "label": "NPC", "icon": "🧑"}


# --- Stop -------------------------------------------------------------------------------


def test_pressing_stop_saves_the_reply_so_far_as_stopped(settings):
    """Stop drops the connection mid-reply: the words already sent stay on a card."""
    closed = threading.Event()

    class Endless(RecordingModel):
        async def chat_stream(self, model, messages, options=None):
            try:
                while True:
                    yield "word "
                    await asyncio.sleep(0.01)
            finally:
                closed.set()

    with running_server(create_app(settings, chat_model=Endless())) as port:
        base = f"http://127.0.0.1:{port}"
        with httpx2.Client(base_url=base) as http:
            campaign = new_campaign(http)
            with http.stream("POST", f"/api/campaigns/{campaign}/quick/npc", json={}) as response:
                lines = response.iter_lines()
                assert json.loads(next(lines))["type"] == "sources"
                assert json.loads(next(lines)) == {"type": "token", "text": "word "}
            assert closed.wait(timeout=5)
            deadline = time.monotonic() + 5
            while not (found := cards(http, campaign)["cards"]) and time.monotonic() < deadline:
                time.sleep(0.05)
        (card,) = found
        assert card["state"] == "stopped"
        assert card["reply"].startswith("word ")


def test_stop_on_a_tap_asked_not_to_be_saved_makes_no_card(settings):
    """Stop mid-reply with save false: still nothing in the feed."""
    closed = threading.Event()

    class Endless(RecordingModel):
        async def chat_stream(self, model, messages, options=None):
            try:
                while True:
                    yield "word "
                    await asyncio.sleep(0.01)
            finally:
                closed.set()

    with running_server(create_app(settings, chat_model=Endless())) as port:
        base = f"http://127.0.0.1:{port}"
        with httpx2.Client(base_url=base) as http:
            campaign = new_campaign(http)
            path = f"/api/campaigns/{campaign}/quick/npc"
            with http.stream("POST", path, json={"save": False}) as response:
                lines = response.iter_lines()
                assert json.loads(next(lines))["type"] == "sources"
                assert json.loads(next(lines)) == {"type": "token", "text": "word "}
            assert closed.wait(timeout=5)
            time.sleep(0.2)
            assert cards(http, campaign)["cards"] == []
