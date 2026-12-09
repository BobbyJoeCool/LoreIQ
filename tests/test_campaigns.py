"""The campaigns API: create, list, read, rename, delete, and the rules for names and
descriptions."""

import sqlite3

import pytest

from loreiq_core.campaigns import MAX_DESCRIPTION, MAX_NAME
from loreiq_core.db import connect, utc_now


def create(client, name="Zaonus", **extra):
    response = client.post("/api/campaigns", json={"name": name, **extra})
    assert response.status_code == 201, response.text
    return response.json()


def add_lore(client, campaign_id, count=1):
    """Lore entries straight into the database (their API arrives with step 2.3)."""
    connection = connect(client.app.state.db_path)
    try:
        for n in range(count):
            connection.execute(
                "INSERT INTO lore_entries (campaign_id, type, name, created_at, updated_at)"
                " VALUES (?, 'npc', ?, ?, ?)",
                (campaign_id, f"NPC {n}", utc_now(), utc_now()),
            )
        connection.commit()
    finally:
        connection.close()


# --- Create ----------------------------------------------------------------------------


def test_create_returns_the_new_campaign(client):
    campaign = create(client, "Zaonus", description="Low magic, grim.")

    assert campaign["id"] > 0
    assert campaign["name"] == "Zaonus"
    assert campaign["description"] == "Low magic, grim."
    assert campaign["lore_count"] == 0
    assert campaign["last_opened_at"] is None
    assert campaign["created_at"] == campaign["updated_at"]
    assert campaign["created_at"].endswith("Z")


def test_description_is_optional(client):
    assert create(client, "Zaonus")["description"] == ""


def test_names_and_descriptions_are_trimmed(client):
    campaign = create(client, "  Zaonus  ", description="  grim  ")

    assert campaign["name"] == "Zaonus"
    assert campaign["description"] == "grim"


@pytest.mark.parametrize(
    "body",
    [
        {},
        {"name": ""},
        {"name": "   "},
        {"name": "x" * (MAX_NAME + 1)},
        {"name": "Zaonus", "description": "x" * (MAX_DESCRIPTION + 1)},
        {"name": 5},
    ],
)
def test_invalid_campaigns_are_rejected(client, body):
    assert client.post("/api/campaigns", json=body).status_code == 422


def test_limits_are_inclusive(client):
    campaign = create(client, "x" * MAX_NAME, description="y" * MAX_DESCRIPTION)

    assert len(campaign["name"]) == MAX_NAME
    assert len(campaign["description"]) == MAX_DESCRIPTION


def test_names_are_capped_at_60_characters(client):
    """Long names filled the header and the list (#97)."""
    assert MAX_NAME == 60
    response = client.post("/api/campaigns", json={"name": "x" * 61})
    assert response.status_code == 422
    renamed = client.patch(f"/api/campaigns/{create(client)['id']}", json={"name": "y" * 61})
    assert renamed.status_code == 422


def test_a_longer_name_from_before_the_cap_is_kept(client):
    long = "z" * 100
    db = connect(client.app.state.db_path)
    db.execute(
        "INSERT INTO campaigns (name, created_at, updated_at) VALUES (?, ?, ?)",
        (long, utc_now(), utc_now()),
    )
    db.commit()
    db.close()
    (campaign,) = client.get("/api/campaigns").json()
    assert campaign["name"] == long

    response = client.patch(f"/api/campaigns/{campaign['id']}", json={"description": "Still here"})

    assert response.status_code == 200
    assert response.json()["name"] == long


@pytest.mark.parametrize("duplicate", ["Zaonus", "zaonus", "ZAONUS", " Zaonus "])
def test_a_name_already_in_use_is_a_409(client, duplicate):
    create(client, "Zaonus")

    response = client.post("/api/campaigns", json={"name": duplicate})

    assert response.status_code == 409
    assert response.json()["detail"] == {
        "code": "campaign_name_taken",
        "message": f'A campaign called "{duplicate.strip()}" already exists.',
    }


# --- Read ------------------------------------------------------------------------------


def test_get_returns_one_campaign_with_its_lore_count(client):
    campaign = create(client)
    add_lore(client, campaign["id"], count=3)

    response = client.get(f"/api/campaigns/{campaign['id']}")

    assert response.status_code == 200
    assert response.json()["lore_count"] == 3


def test_an_unknown_campaign_is_a_404(client):
    response = client.get("/api/campaigns/999")

    assert response.status_code == 404
    assert response.json()["detail"]["code"] == "campaign_not_found"


def test_the_list_is_empty_at_first(client):
    assert client.get("/api/campaigns").json() == []


def test_the_list_puts_the_most_recently_opened_first_then_the_newest(client):
    first, second, third = (create(client, name)["id"] for name in ["One", "Two", "Three"])
    client.post(f"/api/campaigns/{first}/open")
    client.post(f"/api/campaigns/{second}/open")

    names = [c["name"] for c in client.get("/api/campaigns").json()]

    assert names == ["Two", "One", "Three"]
    assert third  # never opened: after the opened ones


def test_the_list_counts_lore_per_campaign(client):
    first, second = create(client, "One")["id"], create(client, "Two")["id"]
    add_lore(client, first, count=2)

    counts = {c["id"]: c["lore_count"] for c in client.get("/api/campaigns").json()}

    assert counts == {first: 2, second: 0}


# --- Update ----------------------------------------------------------------------------


def test_update_survives_a_write_from_another_connection(client, monkeypatch):
    """Another device opening a campaign mid-request mustn't fail the edit. Every
    read the route makes is followed by a write from another connection; a route
    that read before writing would get SQLITE_BUSY_SNAPSHOT (a 500)."""
    import loreiq_core.campaigns as campaigns

    campaign = create(client, "Zaonus")
    other = create(client, "Tidewatch")
    real_fetch = campaigns.fetch

    def fetch_then_someone_writes(db, campaign_id):
        found = real_fetch(db, campaign_id)
        elsewhere = connect(client.app.state.db_path)
        try:
            elsewhere.execute(
                "UPDATE campaigns SET last_opened_at = ? WHERE id = ?", (utc_now(), other["id"])
            )
            elsewhere.commit()
        finally:
            elsewhere.close()
        return found

    monkeypatch.setattr(campaigns, "fetch", fetch_then_someone_writes)
    response = client.patch(f"/api/campaigns/{campaign['id']}", json={"name": "Zaonus II"})

    assert response.status_code == 200, response.text
    assert response.json()["name"] == "Zaonus II"


def test_rename_changes_only_the_name(client):
    campaign = create(client, "Zaonus", description="grim")

    response = client.patch(f"/api/campaigns/{campaign['id']}", json={"name": "Zaonus II"})

    assert response.status_code == 200
    updated = response.json()
    assert updated["name"] == "Zaonus II"
    assert updated["description"] == "grim"
    assert updated["updated_at"] >= campaign["updated_at"]
    assert updated["created_at"] == campaign["created_at"]


def test_the_description_can_be_changed_or_cleared(client):
    campaign_id = create(client, description="grim")["id"]

    response = client.patch(f"/api/campaigns/{campaign_id}", json={"description": ""})

    assert response.json()["description"] == ""


def test_renaming_to_the_same_name_in_another_case_is_allowed(client):
    campaign_id = create(client, "Zaonus")["id"]

    response = client.patch(f"/api/campaigns/{campaign_id}", json={"name": "ZAONUS"})

    assert response.json()["name"] == "ZAONUS"


def test_renaming_to_another_campaigns_name_is_a_409(client):
    create(client, "Zaonus")
    other = create(client, "Eberron")["id"]

    response = client.patch(f"/api/campaigns/{other}", json={"name": "zaonus"})

    assert response.status_code == 409
    assert response.json()["detail"]["code"] == "campaign_name_taken"
    assert client.get(f"/api/campaigns/{other}").json()["name"] == "Eberron"


@pytest.mark.parametrize("body", [{}, {"name": " "}, {"description": "x" * (MAX_DESCRIPTION + 1)}])
def test_invalid_updates_are_rejected(client, body):
    campaign_id = create(client)["id"]

    assert client.patch(f"/api/campaigns/{campaign_id}", json=body).status_code == 422


def test_updating_an_unknown_campaign_is_a_404(client):
    assert client.patch("/api/campaigns/999", json={"name": "x"}).status_code == 404


# --- Open ------------------------------------------------------------------------------


def test_open_records_when_the_campaign_was_opened(client):
    campaign = create(client)

    response = client.post(f"/api/campaigns/{campaign['id']}/open")

    assert response.status_code == 204
    opened = client.get(f"/api/campaigns/{campaign['id']}").json()
    assert opened["last_opened_at"] is not None
    assert opened["updated_at"] == campaign["updated_at"]  # opening isn't an edit


def test_opening_an_unknown_campaign_is_a_404(client):
    assert client.post("/api/campaigns/999/open").status_code == 404


# --- Delete ----------------------------------------------------------------------------


def test_delete_removes_the_campaign_and_its_lore(client):
    campaign_id = create(client)["id"]
    add_lore(client, campaign_id, count=2)

    response = client.delete(f"/api/campaigns/{campaign_id}")

    assert response.status_code == 204
    assert client.get(f"/api/campaigns/{campaign_id}").status_code == 404
    connection = sqlite3.connect(client.app.state.db_path)
    try:
        assert connection.execute("SELECT count(*) FROM lore_entries").fetchone()[0] == 0
    finally:
        connection.close()


def test_deleting_an_unknown_campaign_is_a_404(client):
    assert client.delete("/api/campaigns/999").status_code == 404


def test_a_deleted_campaigns_name_can_be_used_again(client):
    campaign_id = create(client, "Zaonus")["id"]
    client.delete(f"/api/campaigns/{campaign_id}")

    assert create(client, "Zaonus")["name"] == "Zaonus"


# --- Schema ----------------------------------------------------------------------------


def test_the_api_schema_lists_the_campaign_error_codes(client):
    schemas = client.get("/openapi.json").json()["components"]["schemas"]

    assert schemas["CampaignErrorDetail"]["properties"]["code"]["enum"] == [
        "campaign_not_found",
        "campaign_name_taken",
    ]
