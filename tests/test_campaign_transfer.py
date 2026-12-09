"""Campaign export and import (step 6.6, D157–D159): a round trip keeps everything,
ids are rewritten, vault entries match a vault set afterwards, and a bad file
writes nothing."""

import json
import shutil
from pathlib import Path

import pytest
from test_conversations import chat, conversation_id
from test_quick import tap
from test_vault_import import by_file, set_vault

from fixtures import vault_expected
from loreiq_core import campaign_transfer
from loreiq_core.campaign_transfer import export_campaign, file_name, free_name
from loreiq_core.campaigns import MAX_NAME
from loreiq_core.db import connect, utc_now


@pytest.fixture
def vellmark(tmp_path) -> Path:
    return Path(shutil.copytree(vault_expected.VAULT, tmp_path / "Vellmark"))


def new_campaign(client, name="Zaonus", description="") -> int:
    response = client.post("/api/campaigns", json={"name": name, "description": description})
    assert response.status_code == 201, response.text
    return response.json()["id"]


def add(client, cid, name, **entry) -> dict:
    body = {"type": "npc", "name": name, "body": f"About {name}.", **entry}
    response = client.post(f"/api/campaigns/{cid}/lore", json=body)
    assert response.status_code == 201, response.text
    return response.json()


def export(client, cid) -> dict:
    response = client.get(f"/api/campaigns/{cid}/export")
    assert response.status_code == 200, response.text
    return response.json()


def upload(client, data) -> dict:
    raw = data if isinstance(data, bytes) else json.dumps(data).encode()
    response = client.post(
        "/api/campaigns/import", content=raw, headers={"content-type": "application/json"}
    )
    assert response.status_code == 201, response.text
    return response.json()


def refused(client, raw: bytes, status=422, code="invalid_export") -> str:
    response = client.post(
        "/api/campaigns/import", content=raw, headers={"content-type": "application/json"}
    )
    assert response.status_code == status, response.text
    assert response.json()["detail"]["code"] == code
    return response.json()["detail"]["message"]


def campaign_names(client) -> list[str]:
    return sorted(c["name"] for c in client.get("/api/campaigns").json())


def set_sources(client, table, row_id, entry_ids):
    """Give a saved message or card sources naming these entries."""
    sources = {  # as the app stores them: without the event's "type"
        "entries": [
            {"id": i, "name": f"#{i}", "type": "npc", "dm_only": False, "score": 1.0, "reasons": []}
            for i in entry_ids
        ],
        "search_note": None,
    }
    db = connect(client.app.state.db_path)
    db.execute(f"UPDATE {table} SET sources = ? WHERE id = ?", (json.dumps(sources), row_id))
    db.commit()
    db.close()


def lore(client, cid) -> list[dict]:
    return client.get(f"/api/campaigns/{cid}/lore").json()


def full(client, cid, entry_id) -> dict:
    return client.get(f"/api/campaigns/{cid}/lore/{entry_id}").json()


@pytest.fixture
def filled(client) -> dict:
    """A campaign with lore, a chat with sources and a Live day with a card."""
    cid = new_campaign(client, "Zaonus", "The drowned coast")
    mara = add(
        client,
        cid,
        "Mara",
        aliases=["The Widow"],
        tags=["harbor", "Smugglers"],
        fields=[{"key": "Role", "value": "Fence"}],
    )
    secret = add(client, cid, "The Pact", type="faction", dm_only=True)
    first = chat(client, cid, "Who is Mara?")
    conversation = conversation_id(first)
    assert tap(client, cid, "npc", "a dockhand").status_code == 200
    db = connect(client.app.state.db_path)
    message = db.execute(
        "SELECT id FROM conversation_messages WHERE conversation_id = ? AND role = 'assistant'",
        (conversation,),
    ).fetchone()["id"]
    db.execute(
        "UPDATE conversation_messages SET label = 'Ask'"
        " WHERE conversation_id = ? AND role = 'user'",
        (conversation,),
    )
    db.commit()
    card = db.execute("SELECT id FROM live_cards WHERE campaign_id = ?", (cid,)).fetchone()["id"]
    db.close()
    set_sources(client, "conversation_messages", message, [mara["id"], secret["id"]])
    set_sources(client, "live_cards", card, [secret["id"]])
    return {"cid": cid, "mara": mara, "secret": secret, "conversation": conversation}


# --- Round trip ------------------------------------------------------------------------


def test_the_file_holds_the_campaign_and_comes_back_whole(client, filled):
    cid = filled["cid"]
    data = export(client, cid)
    assert data["format"] == "loreiq-campaign"
    assert data["version"] == 1
    assert data["campaign"]["description"] == "The drowned coast"

    imported = upload(client, data)
    assert imported["name"] == "Zaonus (imported)"
    assert imported["description"] == "The drowned coast"
    new = imported["id"]
    assert new != cid

    def shape(campaign):
        return sorted(
            (
                e["name"],
                e["type"],
                e["body"],
                e["dm_only"],
                tuple(e["aliases"]),
                tuple(e["tags"]),
                json.dumps(e["fields"]),
            )
            for e in (full(client, campaign, x["id"]) for x in lore(client, campaign))
        )

    assert shape(new) == shape(cid)
    new_ids = {e["name"]: e["id"] for e in lore(client, new)}
    assert set(new_ids.values()).isdisjoint({filled["mara"]["id"], filled["secret"]["id"]})

    chats = client.get(f"/api/campaigns/{new}/conversations").json()["conversations"]
    assert len(chats) == 1
    saved = client.get(f"/api/campaigns/{new}/conversations/{chats[0]['id']}").json()
    original = client.get(f"/api/campaigns/{cid}/conversations/{filled['conversation']}").json()
    assert [(m["role"], m["content"], m["label"], m["state"]) for m in saved["messages"]] == [
        (m["role"], m["content"], m["label"], m["state"]) for m in original["messages"]
    ]
    assert saved["title"] == original["title"]
    reply = saved["messages"][-1]
    assert [s["id"] for s in reply["sources"]["entries"]] == [
        new_ids["Mara"],
        new_ids["The Pact"],
    ]

    days = client.get(f"/api/campaigns/{new}/live-days").json()["days"]
    assert len(days) == 1 and days[0]["card_count"] == 1
    day = client.get(f"/api/campaigns/{new}/live-days/{days[0]['id']}").json()
    assert day["cards"][0]["input"] == "a dockhand"
    assert [s["id"] for s in day["cards"][0]["sources"]["entries"]] == [new_ids["The Pact"]]


def test_the_original_campaign_is_left_as_it_was(client, filled):
    cid = filled["cid"]
    before = export(client, cid)
    upload(client, before)
    after = export(client, cid)
    before.pop("exported_at"), after.pop("exported_at")
    assert after == before


def test_an_export_of_an_import_matches_the_first_export(client, filled):
    data = export(client, filled["cid"])
    again = export(client, upload(client, data)["id"])
    for each in (data, again):
        each.pop("exported_at")
        each["campaign"].pop("name")
        each["campaign"].pop("updated_at")
        for entry in each["lore"]:
            entry.pop("id")
        for chat_ in each["chats"]:
            for message in chat_["messages"]:
                for source in (message["sources"] or {}).get("entries", []):
                    source.pop("id")
        for day in each["live_days"]:
            for card in day["cards"]:
                for source in card["sources"]["entries"]:
                    source.pop("id")
    assert again == data


def test_an_empty_campaign_round_trips(client):
    cid = new_campaign(client, "Empty")
    data = export(client, cid)
    assert (data["lore"], data["chats"], data["live_days"]) == ([], [], [])
    imported = upload(client, data)
    assert imported["name"] == "Empty (imported)"
    assert lore(client, imported["id"]) == []


def test_the_import_asks_the_indexer_for_the_new_lore(client, filled, monkeypatch):
    pokes = []
    monkeypatch.setattr(client.app.state.indexer, "poke", lambda: pokes.append(True))
    upload(client, export(client, filled["cid"]))
    assert pokes == [True]


# --- The download ----------------------------------------------------------------------


def test_the_download_is_named_for_the_campaign_and_the_day(client):
    cid = new_campaign(client, "The Drowned Coast!")
    response = client.get(f"/api/campaigns/{cid}/export")
    disposition = response.headers["content-disposition"]
    assert disposition.startswith('attachment; filename="loreiq-the-drowned-coast-')
    assert disposition.endswith('.json"')
    assert response.headers["content-type"].startswith("application/json")


def test_file_names_keep_only_safe_characters():
    assert file_name("Zaonus", "2026-12-07") == "loreiq-zaonus-2026-12-07.json"
    assert file_name("Ünïcødé / ../ x", "2026-12-07") == "loreiq-n-c-d-x-2026-12-07.json"
    assert file_name("!!!", "2026-12-07") == "loreiq-campaign-2026-12-07.json"
    assert len(file_name("a" * 100, "2026-12-07")) == len("loreiq--2026-12-07.json") + 60


def test_an_unknown_campaign_is_a_404(client):
    response = client.get("/api/campaigns/999/export")
    assert response.status_code == 404
    assert response.json()["detail"]["code"] == "campaign_not_found"


def test_a_phone_can_neither_download_nor_import(client, make_device):
    cid = new_campaign(client, "Zaonus")
    data = export(client, cid)
    phone = make_device()
    response = phone.get(f"/api/campaigns/{cid}/export")
    assert response.status_code == 403
    assert response.json()["detail"]["code"] == "mac_only"
    response = phone.post("/api/campaigns/import", json=data)
    assert response.status_code == 403
    assert response.json()["detail"]["code"] == "mac_only"


# --- Names -----------------------------------------------------------------------------


def test_a_name_clash_gets_a_numbered_suffix(client):
    cid = new_campaign(client, "Zaonus")
    data = export(client, cid)
    assert upload(client, data)["name"] == "Zaonus (imported)"
    assert upload(client, data)["name"] == "Zaonus (imported 2)"
    data["campaign"]["name"] = "ZAONUS"
    assert upload(client, data)["name"] == "ZAONUS (imported 3)"


def test_a_free_name_is_kept(client):
    cid = new_campaign(client, "Zaonus")
    data = export(client, cid)
    client.delete(f"/api/campaigns/{cid}")
    assert upload(client, data)["name"] == "Zaonus"


def test_a_long_name_is_cut_to_fit_the_suffix(client):
    long = "x" * MAX_NAME
    data = export(client, new_campaign(client, long))
    name = upload(client, data)["name"]
    assert name == "x" * (MAX_NAME - len(" (imported)")) + " (imported)"
    assert len(name) == MAX_NAME


def test_a_name_longer_than_the_cap_is_cut_on_import(client, good):
    good["campaign"]["name"] = "Long " * 20  # 100 characters, from before the cap
    name = upload(client, good)["name"]
    assert len(name) <= MAX_NAME == 60
    assert name.startswith("Long Long")


def test_a_blank_name_becomes_imported_campaign(client):
    db = connect(client.app.state.db_path)
    assert free_name(db, "   ") == "Imported campaign"
    db.close()


# --- Vault entries ---------------------------------------------------------------------


def test_vault_entries_come_without_the_folder_and_keep_their_links(client, vellmark):
    cid = new_campaign(client, "Vellmark")
    set_vault(client, cid, vellmark)
    data = export(client, cid)
    assert str(vellmark) not in json.dumps(data)
    assert any(e["links"] for e in data["lore"])

    new = upload(client, data)["id"]
    status = client.get(f"/api/campaigns/{new}/vault").json()
    assert status["path"] is None
    assert status["entry_count"] == len(by_file(client, cid))

    old_names = {e["id"]: e["name"] for e in lore(client, cid)}
    new_names = {e["id"]: e["name"] for e in lore(client, new)}
    db = connect(client.app.state.db_path)

    def links(campaign, names):
        return sorted(
            (names[r["from_entry"]], r["target"], names.get(r["to_entry"]))
            for r in db.execute(
                "SELECT l.from_entry, l.target, l.to_entry FROM lore_links l"
                " JOIN lore_entries e ON e.id = l.from_entry WHERE e.campaign_id = ?",
                (campaign,),
            )
        )

    try:
        assert links(new, new_names) == links(cid, old_names)
        assert links(new, new_names)
    finally:
        db.close()


def test_setting_the_vault_on_an_import_matches_its_entries(client, vellmark):
    cid = new_campaign(client, "Vellmark")
    set_vault(client, cid, vellmark)
    new = upload(client, export(client, cid))["id"]
    before = {path: e["id"] for path, e in by_file(client, new).items()}
    response = chat(client, new, "Who rules Vellmark?")
    assert response.status_code == 200

    set_vault(client, new, vellmark)

    after = {path: e["id"] for path, e in by_file(client, new).items()}
    assert after == before
    assert len(lore(client, new)) == len(lore(client, cid))


def test_a_vault_entry_without_its_file_is_removed_when_the_vault_is_set(client, vellmark):
    cid = new_campaign(client, "Vellmark")
    set_vault(client, cid, vellmark)
    data = export(client, cid)
    gone = sorted(by_file(client, cid))[0]
    (vellmark / gone).unlink()
    new = upload(client, data)["id"]
    assert gone in by_file(client, new)

    set_vault(client, new, vellmark)

    assert gone not in by_file(client, new)


def test_removing_an_imports_vault_notes_keeps_its_own_lore(client, vellmark):
    cid = new_campaign(client, "Vellmark")
    set_vault(client, cid, vellmark)
    add(client, cid, "Mara")
    new = upload(client, export(client, cid))["id"]

    response = client.delete(f"/api/campaigns/{new}/vault")

    assert response.status_code == 200
    assert response.json()["entry_count"] == 0
    assert [e["name"] for e in lore(client, new)] == ["Mara"]
    assert len(by_file(client, cid)) == len(vault_expected.NOTES)


# --- Sources ---------------------------------------------------------------------------


def test_a_source_naming_an_entry_not_in_the_file_is_dropped(client, filled):
    data = export(client, filled["cid"])
    data["lore"] = [e for e in data["lore"] if e["name"] != "The Pact"]
    new = upload(client, data)["id"]
    chats = client.get(f"/api/campaigns/{new}/conversations").json()["conversations"]
    saved = client.get(f"/api/campaigns/{new}/conversations/{chats[0]['id']}").json()
    mara = next(e["id"] for e in lore(client, new) if e["name"] == "Mara")
    assert [s["id"] for s in saved["messages"][-1]["sources"]["entries"]] == [mara]
    day = client.get(f"/api/campaigns/{new}/live-days").json()["days"][0]
    cards = client.get(f"/api/campaigns/{new}/live-days/{day['id']}").json()["cards"]
    assert cards[0]["sources"]["entries"] == []


# --- Bad files -------------------------------------------------------------------------


@pytest.fixture
def good(client) -> dict:
    return export(client, new_campaign(client, "Zaonus"))


def test_a_file_that_isnt_json_is_refused(client):
    assert "isn't JSON" in refused(client, b"not json at all")
    assert "isn't JSON" in refused(client, b"\xff\xfe\x00")


def test_json_that_isnt_an_export_is_refused(client, good):
    assert "isn't a LoreIQ campaign export" in refused(client, b"[1, 2]")
    wrong = json.dumps({**good, "format": "x"}).encode()
    assert "isn't a LoreIQ campaign export" in refused(client, wrong)


def test_a_newer_format_asks_for_an_update(client, good):
    message = refused(client, json.dumps({**good, "version": 99}).encode())
    assert "newer LoreIQ (format 99)" in message
    assert "Update LoreIQ" in message


def test_a_missing_version_is_refused(client, good):
    good.pop("version")
    assert "no format version" in refused(client, json.dumps(good).encode())


def test_damaged_data_says_where(client, good):
    good["lore"] = [{"name": "No type"}]
    message = refused(client, json.dumps(good).encode())
    assert message.startswith("That export is damaged: lore.0.")


def test_a_bad_value_the_database_refuses_writes_nothing(client, filled):
    data = export(client, filled["cid"])
    data["lore"][-1]["type"] = "dragon-that-no-pack-has"
    before = campaign_names(client)
    assert "damaged" in refused(client, json.dumps(data).encode())
    assert campaign_names(client) == before


def test_two_entries_with_one_id_write_nothing(client, filled):
    data = export(client, filled["cid"])
    data["lore"][1]["id"] = data["lore"][0]["id"]
    before = campaign_names(client)
    assert "two lore entries have the id" in refused(client, json.dumps(data).encode())
    assert campaign_names(client) == before
    db = connect(client.app.state.db_path)
    try:
        assert db.execute("SELECT COUNT(*) FROM campaigns").fetchone()[0] == 1
    finally:
        db.close()


def test_a_file_over_the_limit_is_refused(client, good, monkeypatch):
    monkeypatch.setattr(campaign_transfer, "MAX_BYTES", 100)
    assert "over" in refused(client, json.dumps(good).encode(), 413, "export_too_large")
    assert campaign_names(client) == ["Zaonus"]


@pytest.mark.parametrize("fields", [[{}], [{"key": "Role"}], [{"key": 1, "value": "x"}], ["Role"]])
def test_a_field_without_a_key_and_value_writes_nothing(client, filled, fields):
    data = export(client, filled["cid"])
    data["lore"][0]["fields"] = fields
    before = campaign_names(client)
    assert "damaged: lore.0.fields.0" in refused(client, json.dumps(data).encode())
    assert campaign_names(client) == before


# --- A consistent download -------------------------------------------------------------


class WritesMidway:
    """A connection that, right after the aliases are read, lets another
    connection add an entry with an alias and commit, as a vault import might."""

    def __init__(self, db, path, campaign_id):
        self.db, self.path, self.campaign_id, self.done = db, path, campaign_id, False

    def execute(self, sql, *args):
        cursor = self.db.execute(sql, *args)
        if "lore_aliases" in sql and not self.done:
            self.done = True
            other = connect(self.path)
            entry = other.execute(
                "INSERT INTO lore_entries (campaign_id, type, name, created_at, updated_at)"
                " VALUES (?, 'npc', 'Late', ?, ?)",
                (self.campaign_id, utc_now(), utc_now()),
            ).lastrowid
            other.execute(
                "INSERT INTO lore_aliases (entry_id, alias) VALUES (?, 'Tardy')", (entry,)
            )
            other.commit()
            other.close()
        return cursor

    def __getattr__(self, name):
        return getattr(self.db, name)


def test_the_download_is_read_in_one_snapshot(client, filled):
    path = client.app.state.db_path
    db = connect(path)
    try:
        data = export_campaign(WritesMidway(db, path, filled["cid"]), filled["cid"])
    finally:
        db.close()
    assert "Late" not in [e["name"] for e in data["lore"]]
    assert "Late" in [e["name"] for e in export(client, filled["cid"])["lore"]]


def damage_card(data, card):
    data["live_days"][0]["cards"][0].update(card)


def damage_reply(data, message):
    data["chats"][0]["messages"][-1].update(message)


@pytest.mark.parametrize(
    ("damage", "where"),
    [
        (lambda d: damage_card(d, {"sources": {"entries": [{"id": 1}]}}), "live_days.0.cards.0"),
        (lambda d: damage_card(d, {"sources": {"entries": "x"}}), "live_days.0.cards.0"),
        (lambda d: damage_card(d, {"state": "exploded"}), "live_days.0.cards.0.state"),
        (lambda d: damage_reply(d, {"sources": {"entries": [{"id": 1}]}}), "chats.0.messages.1"),
        (lambda d: damage_reply(d, {"state": "exploded"}), "chats.0.messages.1.state"),
    ],
)
def test_damaged_sources_or_states_write_nothing(client, filled, damage, where):
    """Saved sources and states are checked as the history screens read them back,
    so a bad file can't leave a chat or Live day that fails to load (Codex on #94)."""
    data = export(client, filled["cid"])
    damage(data)
    before = campaign_names(client)
    assert f"damaged: {where}" in refused(client, json.dumps(data).encode())
    assert campaign_names(client) == before


@pytest.mark.parametrize("when", ["not-a-date", "2026-12-07T09:00:00", "2026-12-07"])
def test_a_time_without_a_timezone_writes_nothing(client, filled, when):
    """Live days and day titles do arithmetic on these times (Codex on #94)."""
    data = export(client, filled["cid"])
    data["live_days"][0]["updated_at"] = when
    before = campaign_names(client)
    assert "damaged: live_days.0.updated_at" in refused(client, json.dumps(data).encode())
    assert campaign_names(client) == before


def test_times_are_stored_as_the_app_stores_them(client, filled):
    data = export(client, filled["cid"])
    data["live_days"][0]["updated_at"] = "2026-12-07T11:30:00+02:00"
    data["lore"][0]["created_at"] = "2026-12-07T09:30:00.123456Z"
    new = upload(client, data)["id"]

    again = export(client, new)
    assert again["live_days"][0]["updated_at"] == "2026-12-07T09:30:00.000Z"
    assert again["lore"][0]["created_at"] == "2026-12-07T09:30:00.123Z"
    assert client.get(f"/api/campaigns/{new}/live-days").status_code == 200


def test_a_download_import_would_refuse_is_refused_too(client, filled, monkeypatch):
    """Every file Download makes can be imported (Codex on #94; Bob: 500 MB both ways)."""
    size = len(client.get(f"/api/campaigns/{filled['cid']}/export").content)
    monkeypatch.setattr(campaign_transfer, "MAX_BYTES", size - 1)

    response = client.get(f"/api/campaigns/{filled['cid']}/export")

    assert response.status_code == 413
    assert response.json()["detail"]["code"] == "export_too_large"
    assert "more than Import can read back" in response.json()["detail"]["message"]
    monkeypatch.setattr(campaign_transfer, "MAX_BYTES", size)
    assert client.get(f"/api/campaigns/{filled['cid']}/export").status_code == 200


def test_the_limit_is_500_mb():
    assert campaign_transfer.MAX_BYTES == 500 * 1024 * 1024
