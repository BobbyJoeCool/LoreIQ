"""Continue here (#112): the next lines of the DM's note, from the text before the cursor."""

import json

import pytest
from test_chat import RecordingModel
from test_obsidian_plugin import BORIN
from test_obsidian_plugin import vellmark as vellmark  # noqa: F401 (a fixture)
from test_pack import MINIMAL

import fake_ollama
from loreiq_core import continuation
from loreiq_core.continuation import MAX_TEXT
from loreiq_core.pack import active_pack, load

TEXT = "Borin Ironhand keeps the forge by the harbour. Every dawn he"


def new_campaign(client, name="Vellmark") -> int:
    return client.post("/api/campaigns", json={"name": name}).json()["id"]


def go_on(client, campaign_id, text=TEXT, **fields):
    return client.post(f"/api/campaigns/{campaign_id}/continue", json={"text": text, **fields})


def events(response) -> list[dict]:
    return [json.loads(line) for line in response.text.splitlines() if line]


@pytest.fixture
def recording(make_client):
    model = RecordingModel(("walks the ", "sea wall."))
    return model, make_client(model=model)


def test_it_streams_sources_then_the_next_lines_then_done(recording):
    _, client = recording
    campaign = new_campaign(client)

    response = go_on(client, campaign)

    assert response.status_code == 200
    stream = events(response)
    assert stream[0]["type"] == "sources"
    assert [e["text"] for e in stream if e["type"] == "token"] == ["walks the ", "sea wall."]
    assert stream[-1] == {"type": "done"}


def test_it_sends_the_prep_persona_and_the_continue_template_with_the_text(recording):
    model, client = recording
    campaign = new_campaign(client)

    go_on(client, campaign)

    system, user = model.sent
    assert system.content.startswith(active_pack().persona("prep").rstrip())
    assert user.content.startswith(active_pack().template("continue").text.split("{", 1)[0])
    assert user.content.rstrip().endswith(TEXT)


def test_it_answers_with_preps_model(make_client):
    model = RecordingModel(("next",))
    client = make_client(model=model, live_model="fake-small")
    campaign = new_campaign(client)

    go_on(client, campaign)

    assert model.model == fake_ollama.MODEL


def test_it_saves_nothing(recording):
    _, client = recording
    campaign = new_campaign(client)

    go_on(client, campaign)

    conversations = client.get(f"/api/campaigns/{campaign}/conversations").json()
    assert conversations["conversations"] == []
    assert client.get(f"/api/campaigns/{campaign}/live-cards").json()["cards"] == []


def test_the_open_note_comes_first_in_the_lore(client, vellmark):  # noqa: F811
    response = go_on(client, vellmark, "The harbour master looks to", focus_file=BORIN)

    first = events(response)[0]["entries"][0]
    assert first["name"] == "Borin Ironhand"
    assert first["reasons"][0] == {"kind": "open", "via": None}


@pytest.mark.parametrize("text", ["", "x" * (MAX_TEXT + 1)])
def test_empty_or_too_long_text_is_refused(client, text):
    campaign = new_campaign(client)

    assert go_on(client, campaign, text).status_code == 422


def test_an_unknown_campaign_is_a_404(client):
    response = go_on(client, 999)

    assert response.status_code == 404
    assert response.json()["detail"]["code"] == "campaign_not_found"


def test_a_pack_without_a_continue_template_doesnt_offer_it(client, monkeypatch):
    monkeypatch.setattr(continuation, "active_pack", lambda: load(MINIMAL))
    campaign = new_campaign(client)

    response = go_on(client, campaign)

    assert response.status_code == 404
    assert response.json()["detail"]["code"] == "continue_not_offered"


def test_a_missing_model_is_a_503(make_client):
    client = make_client(prep_model="missing-model")
    campaign = new_campaign(client)

    response = go_on(client, campaign)

    assert response.status_code == 503
    assert response.json()["detail"]["code"] == "model_not_found"


def test_a_reply_that_fails_partway_ends_with_an_error(client):
    campaign = new_campaign(client)

    stream = events(go_on(client, campaign, "[fake:error]"))

    assert stream[-1]["type"] == "error"
    assert stream[-1]["code"] == "ollama_error"
