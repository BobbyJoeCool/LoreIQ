"""Fill out a note from its template (#124): the Co-DM fills the open parts; the server never
writes the note."""

import json

import pytest
from test_chat import RecordingModel
from test_obsidian_plugin import BORIN
from test_obsidian_plugin import vellmark as vellmark  # noqa: F401 (a fixture)
from test_pack import MINIMAL

import fake_ollama
from loreiq_core import fill_template
from loreiq_core.fill_template import MAX_GUIDE, MAX_LABEL, MAX_OPEN
from loreiq_core.pack import active_pack, load
from loreiq_core.suggest_edit import MAX_NOTE, MAX_REQUEST

NOTE = "---\ntemplate: Person\n---\n**Race:** \n\n### Description\n\n### Backstory\n"
GUIDE = "## Description\nLooks, in two or three sentences.\n## Race\nOne word."
OPEN = ["**Race:**", "### Description", "### Backstory"]


def new_campaign(client, name="Vellmark") -> int:
    return client.post("/api/campaigns", json={"name": name}).json()["id"]


def fill(client, campaign_id, **fields):
    body = {"note": NOTE, "template": "Person", "guide": GUIDE, "open": OPEN, **fields}
    return client.post(f"/api/campaigns/{campaign_id}/fill-template", json=body)


def events(response) -> list[dict]:
    return [json.loads(line) for line in response.text.splitlines() if line]


@pytest.fixture
def recording(make_client):
    model = RecordingModel(("---\ntemplate: Person\n---\n", "**Race:** Dwarf\n"))
    return model, make_client(model=model)


def test_it_streams_sources_then_the_filled_note_then_done(recording):
    _, client = recording
    campaign = new_campaign(client)

    response = fill(client, campaign)

    assert response.status_code == 200
    stream = events(response)
    assert stream[0]["type"] == "sources"
    assert "".join(e["text"] for e in stream if e["type"] == "token") == (
        "---\ntemplate: Person\n---\n**Race:** Dwarf\n"
    )
    assert stream[-1] == {"type": "done"}


def test_the_prompt_holds_the_note_the_guide_and_the_open_parts_under_the_prep_persona(recording):
    model, client = recording
    campaign = new_campaign(client)

    fill(client, campaign, request="make him grumpy")

    system, user = model.sent
    assert system.content.startswith(active_pack().persona("prep").rstrip())
    assert 'guide to their "Person" template' in user.content
    assert "Looks, in two or three sentences." in user.content
    assert "- **Race:**\n- ### Description\n- ### Backstory" in user.content
    assert "Also from the DM: make him grumpy" in user.content
    assert user.content.rstrip().endswith(NOTE.rstrip())


@pytest.mark.parametrize("guide", [None, "", "  \n"])
def test_without_a_guide_it_goes_by_the_headings(recording, guide):
    model, client = recording
    campaign = new_campaign(client)

    fill(client, campaign, guide=guide)

    user = model.sent[-1]
    assert (
        'The DM\'s "Person" template has no guide: go by its headings and fields.' in user.content
    )
    assert "Also from the DM: nothing" in user.content


def test_it_answers_with_preps_model(make_client):
    model = RecordingModel(("x",))
    client = make_client(model=model, live_model="fake-small")
    campaign = new_campaign(client)

    fill(client, campaign)

    assert model.model == fake_ollama.MODEL


def test_the_lore_comes_from_the_campaign_with_the_open_note_first(client, vellmark):  # noqa: F811
    response = fill(client, vellmark, focus_file=BORIN)

    assert events(response)[0]["entries"][0]["name"] == "Borin Ironhand"


def test_the_lore_found_includes_what_the_instruction_names(recording):
    model, client = recording
    campaign = new_campaign(client)
    client.post(
        f"/api/campaigns/{campaign}/lore",
        json={"type": "npc", "name": "The Mayor", "body": "Secretly a smuggler.", "dm_only": True},
    )

    response = fill(client, campaign, request="tie her to The Mayor")

    (entry,) = events(response)[0]["entries"]
    assert entry["name"] == "The Mayor"
    assert "Secretly a smuggler." in model.sent[0].content


def test_it_never_writes_to_the_vault_and_saves_nothing(client, vellmark, tmp_path):  # noqa: F811
    vault = tmp_path / "Vellmark"
    before = {p: p.read_bytes() for p in vault.rglob("*") if p.is_file()}

    fill(client, vellmark, focus_file=BORIN)

    assert {p: p.read_bytes() for p in vault.rglob("*") if p.is_file()} == before
    listed = client.get(f"/api/campaigns/{vellmark}/conversations").json()
    assert listed["conversations"] == []
    assert client.get(f"/api/campaigns/{vellmark}/live-cards").json()["cards"] == []


@pytest.mark.parametrize(
    "fields",
    [
        {"note": ""},
        {"note": "x" * (MAX_NOTE + 1)},
        {"template": ""},
        {"guide": "x" * (MAX_GUIDE + 1)},
        {"open": []},
        {"open": [""]},
        {"open": ["x" * (MAX_LABEL + 1)]},
        {"open": ["### A"] * (MAX_OPEN + 1)},
        {"request": "x" * (MAX_REQUEST + 1)},
    ],
)
def test_empty_or_too_long_parts_are_refused(client, fields):
    campaign = new_campaign(client)

    assert fill(client, campaign, **fields).status_code == 422


def test_an_unknown_campaign_is_a_404(client):
    response = fill(client, 999)

    assert response.status_code == 404
    assert response.json()["detail"]["code"] == "campaign_not_found"


def test_a_pack_without_a_fill_template_template_doesnt_offer_it(client, monkeypatch):
    monkeypatch.setattr(fill_template, "active_pack", lambda: load(MINIMAL))
    campaign = new_campaign(client)

    response = fill(client, campaign)

    assert response.status_code == 404
    assert response.json()["detail"]["code"] == "fill_not_offered"


def test_a_missing_model_is_a_503(make_client):
    client = make_client(prep_model="missing-model")
    campaign = new_campaign(client)

    response = fill(client, campaign)

    assert response.status_code == 503
    assert response.json()["detail"]["code"] == "model_not_found"


def test_a_reply_that_fails_partway_ends_with_an_error(client):
    campaign = new_campaign(client)

    stream = events(fill(client, campaign, request="[fake:error]"))

    assert stream[-1]["type"] == "error"
    assert stream[-1]["code"] == "ollama_error"
