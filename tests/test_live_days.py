"""Live days in the chat history (step 5.4)."""

import pytest
from conftest import wait_for_titles
from test_chat import RecordingModel
from test_quick import cards, new_campaign, tap

from loreiq_core import live_days, quick
from loreiq_core.live_days import CARD_CHARS, DAY_CHARS, day_title_input


class Clock:
    """utc_now for the card and day code: set by the test."""

    def __init__(self, now: str) -> None:
        self.now = now

    def __call__(self) -> str:
        return self.now


@pytest.fixture
def clock(monkeypatch) -> Clock:
    clock = Clock("2026-12-05T19:00:00.000Z")
    monkeypatch.setattr(quick, "utc_now", clock)
    monkeypatch.setattr(live_days, "utc_now", clock)
    return clock


@pytest.fixture
def recording(make_client):
    model = RecordingModel(("1. Mara\n", "2. Tobin"))
    return model, make_client(model=model)


def days(client, campaign_id) -> list[dict]:
    response = client.get(f"/api/campaigns/{campaign_id}/live-days")
    assert response.status_code == 200
    return response.json()["days"]


def day(client, campaign_id, day_id) -> dict:
    response = client.get(f"/api/campaigns/{campaign_id}/live-days/{day_id}")
    assert response.status_code == 200
    return response.json()


# --- Days of play -------------------------------------------------------------------------


def test_a_session_past_midnight_is_one_day(client, clock):
    campaign = new_campaign(client)
    tap(client, campaign)
    clock.now = "2026-12-06T00:30:00.000Z"
    tap(client, campaign, "complication")
    clock.now = "2026-12-06T06:30:00.000Z"  # exactly 6 hours after the last card
    tap(client, campaign)

    (only,) = days(client, campaign)
    assert only["started_at"] == "2026-12-05T19:00:00.000Z"
    assert only["updated_at"] == "2026-12-06T06:30:00.000Z"
    assert only["card_count"] == 3
    assert only["title"] is None


def test_a_gap_over_six_hours_starts_a_new_day(client, clock):
    campaign = new_campaign(client)
    tap(client, campaign)
    clock.now = "2026-12-06T01:00:00.001Z"
    tap(client, campaign)

    listed = days(client, campaign)
    assert [d["started_at"] for d in listed] == [
        "2026-12-06T01:00:00.001Z",  # newest activity first
        "2026-12-05T19:00:00.000Z",
    ]
    assert [d["card_count"] for d in listed] == [1, 1]


def test_each_campaign_has_its_own_days(client, clock):
    first, second = new_campaign(client), new_campaign(client, "Zaonus")
    tap(client, first)
    tap(client, second)

    assert len(days(client, first)) == 1
    assert len(days(client, second)) == 1
    assert days(client, first)[0]["id"] != days(client, second)[0]["id"]


def test_a_campaign_with_no_cards_has_no_days(client):
    assert days(client, new_campaign(client)) == []


def test_a_day_shows_every_card_oldest_first(client, clock):
    campaign = new_campaign(client)
    tap(client, campaign, "npc", "in town")
    clock.now = "2026-12-05T19:05:00.000Z"
    tap(client, campaign, "complication")

    opened = day(client, campaign, days(client, campaign)[0]["id"])
    assert [(c["button"], c["input"]) for c in opened["cards"]] == [
        ("npc", "in town"),
        ("complication", ""),
    ]
    assert opened["card_count"] == 2
    assert opened["cards"][0]["sources"]["type"] == "sources"


# --- Clear feed keeps the history ---------------------------------------------------------


def test_clear_feed_empties_the_live_screen_but_keeps_the_day(client, clock):
    campaign = new_campaign(client)
    tap(client, campaign)
    assert client.delete(f"/api/campaigns/{campaign}/live-cards").status_code == 204

    assert cards(client, campaign) == {"cards": [], "more": False}
    (kept,) = days(client, campaign)
    assert kept["card_count"] == 1
    assert len(day(client, campaign, kept["id"])["cards"]) == 1


def test_cards_after_a_clear_show_on_the_live_screen_and_join_the_same_day(client, clock):
    campaign = new_campaign(client)
    tap(client, campaign)
    client.delete(f"/api/campaigns/{campaign}/live-cards")
    clock.now = "2026-12-05T19:10:00.000Z"
    tap(client, campaign, "complication")

    assert [c["button"] for c in cards(client, campaign)["cards"]] == ["complication"]
    (same,) = days(client, campaign)
    assert same["card_count"] == 2


def test_deleting_a_campaign_deletes_its_days(client, clock, settings):
    campaign = new_campaign(client)
    tap(client, campaign)
    client.delete(f"/api/campaigns/{campaign}")
    assert client.get(f"/api/campaigns/{campaign}/live-days").status_code == 404


# --- Not found ----------------------------------------------------------------------------


def test_days_of_an_unknown_campaign_are_a_404(client):
    response = client.get("/api/campaigns/999/live-days")
    assert response.status_code == 404
    assert response.json()["detail"]["code"] == "campaign_not_found"


def test_an_unknown_day_is_a_404(client, clock):
    campaign = new_campaign(client)
    response = client.get(f"/api/campaigns/{campaign}/live-days/999")
    assert response.status_code == 404
    assert response.json()["detail"]["code"] == "live_day_not_found"


def test_another_campaigns_day_is_a_404(client, clock):
    first, second = new_campaign(client), new_campaign(client, "Zaonus")
    tap(client, first)
    theirs = days(client, first)[0]["id"]
    response = client.get(f"/api/campaigns/{second}/live-days/{theirs}")
    assert response.status_code == 404


# --- Titles -------------------------------------------------------------------------------


def test_a_day_still_going_is_not_titled(recording, clock):
    model, client = recording
    campaign = new_campaign(client)
    tap(client, campaign)
    clock.now = "2026-12-06T01:00:00.000Z"  # six hours on: could still go on

    days(client, campaign)
    wait_for_titles(client)

    assert model.title_requests == []
    assert days(client, campaign)[0]["title"] is None


def test_a_finished_day_is_titled_by_the_prep_model_from_its_cards(make_client, clock):
    model = RecordingModel(("1. Mara\n", "2. Tobin"))
    client = make_client(model=model, prep_model="fake-model", live_model="fake-small")
    campaign = new_campaign(client)
    tap(client, campaign, "npc", "in town")
    tap(client, campaign, "complication")
    clock.now = "2026-12-06T01:00:00.001Z"

    assert days(client, campaign)[0]["title"] is None  # written in the background
    wait_for_titles(client)

    (used, messages, options) = model.title_requests[0]
    assert used == "fake-model"
    assert options is not None and options.think is False
    prompt = messages[0].content
    assert "- NPC: in town\n  1. Mara 2. Tobin" in prompt
    assert "- Complication\n" in prompt
    assert days(client, campaign)[0]["title"] == "A test title"


def test_a_titled_day_is_not_titled_again(recording, clock):
    model, client = recording
    campaign = new_campaign(client)
    tap(client, campaign)
    clock.now = "2026-12-07T00:00:00.000Z"
    days(client, campaign)
    wait_for_titles(client)
    days(client, campaign)
    wait_for_titles(client)

    assert len(model.title_requests) == 1


def test_listing_twice_at_once_titles_a_day_once(recording, clock):
    model, client = recording
    campaign = new_campaign(client)
    tap(client, campaign)
    clock.now = "2026-12-07T00:00:00.000Z"
    days(client, campaign)
    days(client, campaign)  # before the first job has run
    wait_for_titles(client)

    assert len(model.title_requests) == 1


def test_the_fake_ollama_titles_a_day_from_its_first_card(client, clock):
    campaign = new_campaign(client)
    tap(client, campaign, "npc", "in town")
    clock.now = "2026-12-07T00:00:00.000Z"
    days(client, campaign)
    wait_for_titles(client)

    assert days(client, campaign)[0]["title"] == "About NPC: in town"


def test_a_failed_title_leaves_the_day_untitled_to_try_again(client, clock, monkeypatch):
    campaign = new_campaign(client)
    tap(client, campaign)
    clock.now = "2026-12-07T00:00:00.000Z"
    monkeypatch.delitem(client.app.state.pack.templates, "title")

    days(client, campaign)
    wait_for_titles(client)

    assert days(client, campaign)[0]["title"] is None


# --- What the title model reads ----------------------------------------------------------


def test_the_title_input_lists_each_card_with_its_context():
    text = day_title_input([("NPC", "in town", "1. Mara\n2. Tobin"), ("Twist", " ", "A storm")])
    assert text == (
        "During a game, the DM tapped these quick buttons:"
        "\n- NPC: in town\n  1. Mara 2. Tobin"
        "\n- Twist\n  A storm"
    )


def test_a_long_reply_is_cut():
    text = day_title_input([("NPC", "", "word " * 200)])
    assert text.endswith("…")
    assert len(text.splitlines()[-1].strip()) <= CARD_CHARS + 1


def test_a_long_day_keeps_its_first_cards_within_the_limit():
    many = [("NPC", "", "x" * CARD_CHARS)] * 20
    text = day_title_input(many)
    assert len(text) <= DAY_CHARS
    assert text.count("\n- NPC") >= 3


# --- Renaming and deleting (step 5.5) -------------------------------------------------------


def day_path(campaign_id, day_id) -> str:
    return f"/api/campaigns/{campaign_id}/live-days/{day_id}"


def rename(client, campaign_id, day_id, title):
    return client.patch(day_path(campaign_id, day_id), json={"title": title})


def test_a_day_is_renamed(client, clock):
    campaign = new_campaign(client)
    tap(client, campaign)
    (before,) = days(client, campaign)

    response = rename(client, campaign, before["id"], "  Ambush at\nthe docks ")

    assert response.status_code == 200, response.text
    assert response.json() == {**before, "title": "Ambush at the docks"}
    assert days(client, campaign) == [{**before, "title": "Ambush at the docks"}]


def test_a_renamed_day_still_going_keeps_going_and_keeps_its_title(client, clock):
    campaign = new_campaign(client)
    tap(client, campaign)
    (renamed,) = days(client, campaign)
    rename(client, campaign, renamed["id"], "Ambush")
    clock.now = "2026-12-06T01:00:00.000Z"  # six hours after its last card

    tap(client, campaign, "complication")

    (same,) = days(client, campaign)
    assert same["id"] == renamed["id"]
    assert same["card_count"] == 2
    assert same["title"] == "Ambush"


def test_a_renamed_day_is_not_titled_by_the_model(recording, clock):
    model, client = recording
    campaign = new_campaign(client)
    tap(client, campaign)
    rename(client, campaign, days(client, campaign)[0]["id"], "Ambush")
    clock.now = "2026-12-07T00:00:00.000Z"

    days(client, campaign)
    wait_for_titles(client)

    assert model.title_requests == []
    assert days(client, campaign)[0]["title"] == "Ambush"


@pytest.mark.parametrize("title", ["", "  ", "x" * 81])
def test_a_days_title_must_be_1_to_80_characters(client, clock, title):
    campaign = new_campaign(client)
    tap(client, campaign)
    day_id = days(client, campaign)[0]["id"]

    assert rename(client, campaign, day_id, title).status_code == 422
    assert days(client, campaign)[0]["title"] is None


def test_a_day_is_deleted_with_its_cards(client, clock):
    campaign = new_campaign(client)
    tap(client, campaign, "npc", "the first day")
    clock.now = "2026-12-06T12:00:00.000Z"
    tap(client, campaign, "complication")
    # Listing the days starts titling the finished one: let that land before copying it.
    days(client, campaign)
    wait_for_titles(client)
    newer, older = days(client, campaign)

    response = client.delete(day_path(campaign, newer["id"]))

    assert response.status_code == 204
    assert days(client, campaign) == [older]
    assert client.get(day_path(campaign, newer["id"])).status_code == 404
    # Its card leaves the Live screen too; the other day's stays.
    assert [c["input"] for c in cards(client, campaign)["cards"]] == ["the first day"]


def test_after_deleting_the_day_still_going_the_next_tap_starts_a_new_day(client, clock):
    campaign = new_campaign(client)
    tap(client, campaign)
    (deleted,) = days(client, campaign)
    client.delete(day_path(campaign, deleted["id"]))
    clock.now = "2026-12-05T19:05:00.000Z"

    tap(client, campaign, "complication")

    (fresh,) = days(client, campaign)
    assert fresh["id"] != deleted["id"]
    assert fresh["card_count"] == 1
    assert fresh["started_at"] == "2026-12-05T19:05:00.000Z"


@pytest.mark.parametrize("method", ["PATCH", "DELETE"])
def test_renaming_or_deleting_an_unknown_or_another_campaigns_day_is_a_404(client, clock, method):
    mine, theirs = new_campaign(client), new_campaign(client, "Zaonus")
    tap(client, theirs)
    their_day = days(client, theirs)[0]["id"]

    for day_id in (their_day, 999):
        response = client.request(method, day_path(mine, day_id), json={"title": "Mine"})
        assert response.status_code == 404
        assert response.json()["detail"]["code"] == "live_day_not_found"
    assert days(client, theirs)[0]["title"] is None


@pytest.mark.parametrize("method", ["PATCH", "DELETE"])
def test_renaming_or_deleting_a_day_in_an_unknown_campaign_is_a_404(client, method):
    response = client.request(method, day_path(999, 1), json={"title": "x"})

    assert response.status_code == 404
    assert response.json()["detail"]["code"] == "campaign_not_found"


def test_a_paired_phone_cant_rename_or_delete_a_day(client, clock, make_device):
    campaign = new_campaign(client)
    tap(client, campaign)
    day_id = days(client, campaign)[0]["id"]
    phone = make_device()

    renamed = rename(phone, campaign, day_id, "From the phone")
    deleted = phone.delete(day_path(campaign, day_id))

    assert renamed.status_code == 403
    assert renamed.json()["detail"]["code"] == "mac_only"
    assert deleted.status_code == 403
    assert deleted.json()["detail"]["code"] == "mac_only"
    assert days(client, campaign)[0]["title"] is None
    assert days(phone, campaign)[0]["card_count"] == 1
