"""Suggest an edit (#113): the Co-DM proposes a rewrite of a note; the server never writes it."""

import json

import pytest
from test_chat import RecordingModel
from test_obsidian_plugin import BORIN
from test_obsidian_plugin import vellmark as vellmark  # noqa: F401 (a fixture)
from test_pack import MINIMAL

import fake_ollama
from loreiq_core import suggest_edit
from loreiq_core.pack import active_pack, load
from loreiq_core.suggest_edit import MAX_NOTE, MAX_REQUEST

NOTE = "---\nrace: dwarf\n---\n# Borin Ironhand\n\nThe smith of Brinemoor.\n"
ASK = "add a rumor about the mayor"


def new_campaign(client, name="Vellmark") -> int:
    return client.post("/api/campaigns", json={"name": name}).json()["id"]


def propose(client, campaign_id, note=NOTE, request=ASK, **fields):
    body = {"note": note, "request": request, **fields}
    return client.post(f"/api/campaigns/{campaign_id}/suggest-edit", json=body)


def events(response) -> list[dict]:
    return [json.loads(line) for line in response.text.splitlines() if line]


@pytest.fixture
def recording(make_client):
    model = RecordingModel(("---\nrace: dwarf\n---\n", "# Borin Ironhand\n"))
    return model, make_client(model=model)


def test_it_streams_sources_then_the_proposed_text_then_done(recording):
    _, client = recording
    campaign = new_campaign(client)

    response = propose(client, campaign)

    assert response.status_code == 200
    stream = events(response)
    assert stream[0]["type"] == "sources"
    tokens = [e["text"] for e in stream if e["type"] == "token"]
    assert "".join(tokens) == "---\nrace: dwarf\n---\n# Borin Ironhand\n"
    assert stream[-1] == {"type": "done"}


def test_the_prompt_holds_the_whole_note_and_the_request_under_the_prep_persona(recording):
    model, client = recording
    campaign = new_campaign(client)

    propose(client, campaign)

    system, user = model.sent
    assert system.content.startswith(active_pack().persona("prep").rstrip())
    assert f"The change the DM wants: {ASK}" in user.content
    assert user.content.rstrip().endswith(NOTE.rstrip())
    assert "race: dwarf" in user.content


def test_it_answers_with_preps_model(make_client):
    model = RecordingModel(("x",))
    client = make_client(model=model, live_model="fake-small")
    campaign = new_campaign(client)

    propose(client, campaign)

    assert model.model == fake_ollama.MODEL


def test_the_lore_comes_from_the_campaign_with_the_open_note_first(client, vellmark):  # noqa: F811
    response = propose(client, vellmark, focus_file=BORIN)

    first = events(response)[0]["entries"][0]
    assert first["name"] == "Borin Ironhand"
    assert first["reasons"][0] == {"kind": "open", "via": None}


def test_dm_only_lore_reaches_the_dm_as_in_the_chat(recording):
    """Prep's rules: the DM's own tool sees DM-only lore, marked as such in the sources."""
    model, client = recording
    campaign = new_campaign(client)
    client.post(
        f"/api/campaigns/{campaign}/lore",
        json={"type": "npc", "name": "The Mayor", "body": "Secretly a smuggler.", "dm_only": True},
    )

    response = propose(client, campaign, request="add a rumor about The Mayor")

    (entry,) = events(response)[0]["entries"]
    assert entry["name"] == "The Mayor" and entry["dm_only"] is True
    assert "Secretly a smuggler." in model.sent[0].content


def test_it_never_writes_to_the_vault_and_saves_nothing(client, vellmark, tmp_path):  # noqa: F811
    vault = tmp_path / "Vellmark"
    before = {p: p.read_bytes() for p in vault.rglob("*") if p.is_file()}

    propose(client, vellmark, focus_file=BORIN)

    assert {p: p.read_bytes() for p in vault.rglob("*") if p.is_file()} == before
    listed = client.get(f"/api/campaigns/{vellmark}/conversations").json()
    assert listed["conversations"] == []
    assert client.get(f"/api/campaigns/{vellmark}/live-cards").json()["cards"] == []


@pytest.mark.parametrize(
    ("note", "request_"),
    [("", ASK), ("x" * (MAX_NOTE + 1), ASK), (NOTE, ""), (NOTE, "x" * (MAX_REQUEST + 1))],
)
def test_empty_or_too_long_text_or_request_is_refused(client, note, request_):
    campaign = new_campaign(client)

    assert propose(client, campaign, note, request_).status_code == 422


def test_an_unknown_campaign_is_a_404(client):
    response = propose(client, 999)

    assert response.status_code == 404
    assert response.json()["detail"]["code"] == "campaign_not_found"


def test_a_pack_without_a_suggest_edit_template_doesnt_offer_it(client, monkeypatch):
    monkeypatch.setattr(suggest_edit, "active_pack", lambda: load(MINIMAL))
    campaign = new_campaign(client)

    response = propose(client, campaign)

    assert response.status_code == 404
    assert response.json()["detail"]["code"] == "edit_not_offered"


def test_a_missing_model_is_a_503(make_client):
    client = make_client(prep_model="missing-model")
    campaign = new_campaign(client)

    response = propose(client, campaign)

    assert response.status_code == 503
    assert response.json()["detail"]["code"] == "model_not_found"


def test_a_reply_that_fails_partway_ends_with_an_error(client):
    campaign = new_campaign(client)

    stream = events(propose(client, campaign, request="[fake:error]"))

    assert stream[-1]["type"] == "error"
    assert stream[-1]["code"] == "ollama_error"
