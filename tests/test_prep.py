"""Prep actions (step 6.1): the recaps they read, and the chats they start."""

import pytest
from conftest import wait_for_titles
from test_chat import RecordingModel, all_events

from loreiq_core import db
from loreiq_core.pack import active_pack
from loreiq_core.prep import name_order, newest_recaps


def new_campaign(client, name="Vellmark") -> int:
    response = client.post("/api/campaigns", json={"name": name})
    assert response.status_code == 201, response.text
    return response.json()["id"]


def add_entry(client, campaign: int, name: str, body: str, kind: str = "npc") -> int:
    response = client.post(
        f"/api/campaigns/{campaign}/lore", json={"type": kind, "name": name, "body": body}
    )
    assert response.status_code == 201, response.text
    return response.json()["id"]


def add_recap(client, campaign: int, name: str, body: str = "") -> int:
    return add_entry(client, campaign, name, body or f"What happened in {name}.", "recap")


def start(client, campaign: int, action: str, **fields):
    return client.post(
        f"/api/campaigns/{campaign}/chat", json={"prep": {"action": action, **fields}}
    )


def latest(client, campaign: int) -> dict:
    return client.get(f"/api/campaigns/{campaign}/conversations/latest").json()


def listed(client, campaign: int) -> list:
    return client.get(f"/api/campaigns/{campaign}/conversations").json()["conversations"]


@pytest.fixture
def recording(make_client):
    model = RecordingModel(pieces=("Three ", "ideas."))
    return model, make_client(model=model)


# --- Recaps in order ---------------------------------------------------------------------


def test_names_sort_with_numbers_as_numbers():
    names = ["Session 10", "session 2", "Session 1 - Arrival", "Prologue", "Session 2b"]
    assert sorted(names, key=name_order) == [
        "Prologue",
        "Session 1 - Arrival",
        "session 2",
        "Session 2b",
        "Session 10",
    ]


def test_recaps_are_listed_oldest_first_by_name(client):
    campaign = new_campaign(client)
    add_recap(client, campaign, "Session 10")
    add_recap(client, campaign, "Session 2")
    add_entry(client, campaign, "Borin Ironhand", "A smith.")
    other = new_campaign(client, "Elsewhere")
    add_recap(client, other, "Session 1")

    response = client.get(f"/api/campaigns/{campaign}/recaps")

    assert response.status_code == 200
    assert [r["name"] for r in response.json()["recaps"]] == ["Session 2", "Session 10"]


def test_recaps_of_an_unknown_campaign_are_a_404(client):
    assert client.get("/api/campaigns/999/recaps").status_code == 404


def test_the_newest_recaps_that_fit_are_read_oldest_first(client):
    campaign = new_campaign(client)
    for number in (1, 2, 3):
        add_recap(client, campaign, f"Session {number}", "x " * 400)  # ~200 tokens each
    connection = db.connect(client.app.state.db_path)
    try:
        everything = newest_recaps(connection, campaign, 10_000)
        two = newest_recaps(connection, campaign, 500)
        part = newest_recaps(connection, campaign, 100)
    finally:
        connection.close()

    assert [e.name for e in everything] == ["Session 1", "Session 2", "Session 3"]
    assert [e.name for e in two] == ["Session 2", "Session 3"]
    assert [e.reasons[0].kind for e in two] == ["recap", "recap"]
    # Not even the newest's one chunk fits.
    assert part == []


def test_the_newest_recap_goes_in_part_when_it_doesnt_fit_whole(client):
    campaign = new_campaign(client)
    add_recap(client, campaign, "Session 1", "Short.")
    add_recap(
        client, campaign, "Session 2", "## Start\n" + "x " * 300 + "\n\n## End\n" + "y " * 300
    )
    connection = db.connect(client.app.state.db_path)
    try:
        part = newest_recaps(connection, campaign, 250)
    finally:
        connection.close()

    # Its first section fits; the older recap doesn't join a recap cut short.
    assert [e.name for e in part] == ["Session 2"]
    assert [c.heading for c in part[0].chunks] == ["Start"]


# --- Actions that search -----------------------------------------------------------------


def test_consequences_sends_its_template_under_the_prep_persona(recording):
    model, client = recording
    campaign = new_campaign(client)

    response = start(client, campaign, "consequences", input="  They burned the warehouse ")

    assert response.status_code == 200
    system, request = model.sent
    assert system.content.startswith(active_pack().persona("prep").rstrip())
    assert request.content.startswith("The party did this: They burned the warehouse")
    assert "Give three consequences" in request.content


def test_an_action_is_saved_as_its_request_shown_by_its_label(recording):
    model, client = recording
    campaign = new_campaign(client)

    start(client, campaign, "stress-test", input="sneak into the\nguildhall")

    asked, reply = latest(client, campaign)["messages"]
    assert asked["content"] == model.sent[1].content
    assert asked["label"] == "🔨 Stress test — sneak into the guildhall"
    assert reply["content"] == "Three ideas."


def test_a_searching_action_finds_lore_from_its_input(recording):
    model, client = recording
    campaign = new_campaign(client)
    add_entry(client, campaign, "Saltwick Guild", "Merchants who own the docks.", "faction")
    add_entry(client, campaign, "Ysolde Venn", "A pilot.")

    response = start(client, campaign, "consequences", input="burned the Saltwick Guild warehouse")

    sources = next(e for e in all_events(response) if e["type"] == "sources")
    assert [e["name"] for e in sources["entries"]][:1] == ["Saltwick Guild"]
    assert "## Saltwick Guild (Faction)" in model.sent[0].content


def test_generate_sends_the_choice_and_the_hint(recording):
    model, client = recording
    campaign = new_campaign(client)

    start(client, campaign, "generate", choice="Encounter", input="in the marsh")

    request = model.sent[1].content
    assert request.startswith("Generate three of these for the campaign: Encounter.")
    assert "The DM adds: in the marsh" in request
    assert (
        latest(client, campaign)["messages"][0]["label"] == "✨ Generate — Encounter: in the marsh"
    )


def test_generate_without_a_hint_says_the_dm_added_nothing(recording):
    model, client = recording
    campaign = new_campaign(client)

    start(client, campaign, "generate", choice="Loot")

    assert "The DM adds: nothing" in model.sent[1].content
    assert latest(client, campaign)["messages"][0]["label"] == "✨ Generate — Loot"


def test_an_action_titles_the_chat_from_its_label(recording):
    model, client = recording
    campaign = new_campaign(client)

    start(client, campaign, "consequences", input="They freed the prisoners")

    wait_for_titles(client)
    (_, messages, _) = model.title_requests[0]
    assert "🎲 Consequences — They freed the prisoners" in messages[-1].content


# --- Actions that read recaps ------------------------------------------------------------


def test_loose_threads_reads_the_recaps_oldest_first(recording):
    model, client = recording
    campaign = new_campaign(client)
    add_recap(client, campaign, "Session 10", "The letter stayed sealed.")
    add_recap(client, campaign, "Session 9", "The Lantern was stolen.")
    add_entry(client, campaign, "Borin Ironhand", "A smith.")

    response = start(client, campaign, "loose-threads")

    assert response.status_code == 200
    system = model.sent[0].content
    assert system.index("## Session 9 (Session recap)") < system.index(
        "## Session 10 (Session recap)"
    )
    assert "Borin" not in system
    assert model.sent[1].content.startswith("The notes above include the campaign's most recent")
    sources = next(e for e in all_events(response) if e["type"] == "sources")
    assert [(e["name"], e["reasons"]) for e in sources["entries"]] == [
        ("Session 9", [{"kind": "recap", "via": None}]),
        ("Session 10", [{"kind": "recap", "via": None}]),
    ]
    assert latest(client, campaign)["messages"][0]["label"] == "🧵 Loose threads"


def test_recap_to_prep_reads_the_latest_recap_by_default(recording):
    model, client = recording
    campaign = new_campaign(client)
    add_recap(client, campaign, "Session 10", "The letter stayed sealed.")
    add_recap(client, campaign, "Session 2", "They reached Brinemoor.")

    start(client, campaign, "recap-to-prep")

    system = model.sent[0].content
    assert "The letter stayed sealed." in system and "Brinemoor" not in system
    assert "draft outline for the next session" in model.sent[1].content
    assert latest(client, campaign)["messages"][0]["label"] == "📜 Recap to prep — Session 10"


def test_recap_to_prep_reads_the_recap_picked(recording):
    model, client = recording
    campaign = new_campaign(client)
    older = add_recap(client, campaign, "Session 2", "They reached Brinemoor.")
    add_recap(client, campaign, "Session 10", "The letter stayed sealed.")

    start(client, campaign, "recap-to-prep", recap_id=older)

    assert "They reached Brinemoor." in model.sent[0].content
    assert "sealed" not in model.sent[0].content


@pytest.mark.parametrize("action", ["loose-threads", "recap-to-prep"])
def test_an_action_reading_recaps_needs_one(client, action):
    campaign = new_campaign(client)
    add_entry(client, campaign, "Borin Ironhand", "A smith.")

    response = start(client, campaign, action)

    assert response.status_code == 404
    assert response.json()["detail"] == {
        "code": "recap_not_found",
        "message": "This campaign has no session recaps yet.",
    }
    assert listed(client, campaign) == []


def test_a_recap_from_another_campaign_cant_be_picked(client):
    campaign = new_campaign(client)
    add_recap(client, campaign, "Session 1")
    elsewhere = add_recap(client, new_campaign(client, "Elsewhere"), "Session 1")
    not_a_recap = add_entry(client, campaign, "Borin Ironhand", "A smith.")

    for recap_id in (elsewhere, not_a_recap, 99999):
        response = start(client, campaign, "recap-to-prep", recap_id=recap_id)
        assert response.status_code == 404
        assert response.json()["detail"]["code"] == "recap_not_found"


# --- Refused -----------------------------------------------------------------------------


def test_an_unknown_action_is_a_404_and_saves_nothing(client):
    campaign = new_campaign(client)

    response = start(client, campaign, "fortune-telling")

    assert response.status_code == 404
    assert response.json()["detail"]["code"] == "prep_action_not_found"
    assert listed(client, campaign) == []


@pytest.mark.parametrize(
    ("action", "fields", "message"),
    [
        ("consequences", {}, "Consequences needs an answer to “What did the party do?”."),
        ("consequences", {"input": "   "}, "Consequences needs an answer"),
        ("loose-threads", {"input": "hi"}, "Loose threads takes no input."),
        ("generate", {}, "Generate needs one of: NPC, Rumor, Encounter, Loot."),
        ("generate", {"choice": "Dragon"}, "Generate needs one of"),
        ("stress-test", {"input": "x", "choice": "NPC"}, "Stress test takes no choice."),
        ("consequences", {"input": "x", "recap_id": 1}, "doesn't use a picked recap"),
    ],
)
def test_an_action_without_the_answers_it_needs_is_a_422(client, action, fields, message):
    campaign = new_campaign(client)

    response = start(client, campaign, action, **fields)

    assert response.status_code == 422
    assert response.json()["detail"]["code"] == "invalid_prep_action"
    assert message in response.json()["detail"]["message"]
    assert listed(client, campaign) == []


@pytest.mark.parametrize(
    "body",
    [
        {"prep": {"action": "consequences", "input": "x" * 1001}},
        {"prep": {"action": "consequences", "input": "x"}, "message": "hi"},
        {"prep": {"action": "consequences", "input": "x"}, "quick": {"button": "npc"}},
        {"prep": {"action": "consequences", "input": "x"}, "conversation_id": 1},
    ],
    ids=["long-input", "with-a-message", "with-a-quick-button", "continuing"],
)
def test_an_invalid_start_is_rejected(client, body):
    campaign = new_campaign(client)
    assert client.post(f"/api/campaigns/{campaign}/chat", json=body).status_code == 422


def test_a_1000_character_input_is_accepted(client):
    campaign = new_campaign(client)
    assert start(client, campaign, "consequences", input="x" * 1000).status_code == 200


def test_a_paired_phone_can_run_a_prep_action(client, make_device):
    campaign = new_campaign(client)
    add_recap(client, campaign, "Session 1")
    phone = make_device()

    assert phone.get(f"/api/campaigns/{campaign}/recaps").status_code == 200
    response = phone.post(
        f"/api/campaigns/{campaign}/chat", json={"prep": {"action": "loose-threads"}}
    )

    assert response.status_code == 200


def test_the_pack_lists_its_prep_actions(client):
    actions = client.get("/api/pack").json()["prep_actions"]
    assert [(a["id"], a["lore"]) for a in actions] == [
        ("consequences", "search"),
        ("loose-threads", "recaps"),
        ("stress-test", "search"),
        ("generate", "search"),
        ("recap-to-prep", "recap"),
    ]
    generate = actions[3]
    assert generate["choices"] == ["NPC", "Rumor", "Encounter", "Loot"]
    assert generate["input"]["required"] is False
    assert actions[1]["input"] is None
