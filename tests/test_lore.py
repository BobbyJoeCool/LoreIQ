import json

import pytest

from loreiq_core import lore
from loreiq_core.db import connect
from loreiq_core.lore import (
    MAX_ALIASES,
    MAX_BODY,
    MAX_FIELD_KEY,
    MAX_FIELD_VALUE,
    MAX_FIELDS,
    MAX_LABEL,
    MAX_NAME,
    MAX_TAGS,
)


def campaign(client, name="Zaonus") -> int:
    response = client.post("/api/campaigns", json={"name": name})
    assert response.status_code == 201, response.text
    return response.json()["id"]


def create(client, campaign_id, **entry) -> dict:
    entry = {"type": "npc", "name": "Borin", **entry}
    response = client.post(f"/api/campaigns/{campaign_id}/lore", json=entry)
    assert response.status_code == 201, response.text
    return response.json()


def url(campaign_id, entry_id=None) -> str:
    base = f"/api/campaigns/{campaign_id}/lore"
    return base if entry_id is None else f"{base}/{entry_id}"


def names(entries) -> list[str]:
    return [entry["name"] for entry in entries]


@pytest.fixture
def cid(client) -> int:
    return campaign(client)


# --- Lore types ------------------------------------------------------------------------


def test_lore_types_come_from_the_pack_in_order(client):
    types = client.get("/api/lore-types").json()

    assert [t["type"] for t in types] == [
        "npc",
        "pc",
        "location",
        "faction",
        "item",
        "deity",
        "quest",
        "recap",
        "lore",
        "other",
    ]
    npc = types[0]
    assert npc["label"] == "NPC"
    assert npc["suggested_fields"][:3] == ["Race", "Gender", "Occupation"]
    assert next(t for t in types if t["type"] == "quest")["suggested_fields"] == []


def test_the_pack_covers_exactly_the_types_the_database_allows(settings):
    """lore_types.json and the schema's CHECK must agree, or an entry type would
    have no label, or the UI would offer a type the database refuses."""
    from typing import get_args

    assert [t.type for t in lore.lore_types()] == list(get_args(lore.LoreTypeName))


# --- Create and read ---------------------------------------------------------------


def test_create_returns_the_whole_entry(client, cid):
    entry = create(
        client,
        cid,
        name="  Borin Ironhand ",
        body="A dwarf smith.\n\nOwes the guild money.",
        aliases=["Borin", "the Smith"],
        tags=["dwarf", "Tavern"],
        fields=[{"key": "Race", "value": "Dwarf"}, {"key": "Occupation", "value": "Smith"}],
        dm_only=True,
    )

    assert entry["id"] > 0
    assert entry["campaign_id"] == cid
    assert entry["name"] == "Borin Ironhand"
    assert entry["body"] == "A dwarf smith.\n\nOwes the guild money."
    assert entry["aliases"] == ["Borin", "the Smith"]
    assert entry["tags"] == ["dwarf", "Tavern"]
    assert entry["fields"] == [
        {"key": "Race", "value": "Dwarf"},
        {"key": "Occupation", "value": "Smith"},
    ]
    assert entry["dm_only"] is True
    assert entry["source"] == "manual"
    assert entry["vault_file"] is None
    assert entry["file_modified_at"] is None
    assert entry["also_in_vault"] is False
    assert "content_hash" not in entry
    assert entry["created_at"] == entry["updated_at"]
    assert client.get(url(cid, entry["id"])).json() == entry


def test_only_type_and_name_are_required(client, cid):
    entry = create(client, cid, type="location", name="Stonehold")

    assert entry["body"] == ""
    assert entry["aliases"] == entry["tags"] == entry["fields"] == []
    assert entry["dm_only"] is False


def test_field_order_is_kept_as_sent(client, cid):
    order = ["Voice", "Age", "Race", "Demeanor"]
    entry = create(client, cid, fields=[{"key": key, "value": "x"} for key in order])

    assert [item["key"] for item in entry["fields"]] == order


def test_aliases_tags_and_field_keys_are_trimmed(client, cid):
    entry = create(
        client,
        cid,
        aliases=["  Bo "],
        tags=[" dwarf "],
        fields=[{"key": " Race ", "value": " Dwarf "}],
    )

    assert entry["aliases"] == ["Bo"]
    assert entry["tags"] == ["dwarf"]
    assert entry["fields"] == [{"key": "Race", "value": "Dwarf"}]


def test_repeated_aliases_and_tags_are_dropped_ignoring_case(client, cid):
    entry = create(client, cid, aliases=["Bo", "bo", "BO", "Smith"], tags=["Dwarf", "dwarf"])

    assert entry["aliases"] == ["Bo", "Smith"]
    assert entry["tags"] == ["Dwarf"]


def test_two_fields_with_the_same_key_are_rejected(client, cid):
    response = client.post(
        url(cid),
        json={
            "type": "npc",
            "name": "Borin",
            "fields": [{"key": "Race", "value": "Dwarf"}, {"key": "race", "value": "Elf"}],
        },
    )

    assert response.status_code == 422
    assert "Two fields are called" in response.text


def test_an_empty_field_value_is_allowed(client, cid):
    """The editor drops rows left empty, but the API stores what it's sent."""
    entry = create(client, cid, fields=[{"key": "Age", "value": ""}])

    assert entry["fields"] == [{"key": "Age", "value": ""}]


def test_lore_names_need_not_be_unique(client, cid):
    """D37: two NPCs can share a name."""
    create(client, cid, name="Borin")
    create(client, cid, name="Borin")

    assert names(client.get(url(cid)).json()) == ["Borin", "Borin"]


def test_creating_in_a_missing_campaign_is_a_404(client):
    response = client.post(url(999), json={"type": "npc", "name": "Borin"})

    assert response.status_code == 404
    assert response.json()["detail"]["code"] == "campaign_not_found"


def test_an_unknown_entry_is_a_404(client, cid):
    response = client.get(url(cid, 999))

    assert response.status_code == 404
    assert response.json()["detail"] == {
        "code": "lore_entry_not_found",
        "message": "That lore entry doesn't exist.",
    }


def test_an_entry_from_another_campaign_is_a_404_for_every_route(client, cid):
    other = campaign(client, "Tidewatch")
    entry = create(client, other)

    assert client.get(url(cid, entry["id"])).status_code == 404
    assert client.patch(url(cid, entry["id"]), json={"name": "x"}).status_code == 404
    assert client.delete(url(cid, entry["id"])).status_code == 404
    assert client.get(url(other, entry["id"])).json()["name"] == "Borin"


# --- Validation limits (D39) ------------------------------------------------------


def post(client, cid, **entry):
    return client.post(url(cid), json={"type": "npc", "name": "Borin", **entry})


@pytest.mark.parametrize(
    ("entry", "ok"),
    [
        ({"name": "x" * MAX_NAME}, True),
        ({"name": "x" * (MAX_NAME + 1)}, False),
        ({"name": "   "}, False),
        ({"body": "x" * MAX_BODY}, True),
        ({"body": "x" * (MAX_BODY + 1)}, False),
        ({"aliases": [f"a{n}" for n in range(MAX_ALIASES)]}, True),
        ({"aliases": [f"a{n}" for n in range(MAX_ALIASES + 1)]}, False),
        ({"aliases": ["x" * MAX_LABEL]}, True),
        ({"aliases": ["x" * (MAX_LABEL + 1)]}, False),
        ({"aliases": [" "]}, False),
        ({"tags": [f"t{n}" for n in range(MAX_TAGS)]}, True),
        ({"tags": [f"t{n}" for n in range(MAX_TAGS + 1)]}, False),
        ({"tags": ["x" * (MAX_LABEL + 1)]}, False),
        ({"fields": [{"key": f"k{n}", "value": "v"} for n in range(MAX_FIELDS)]}, True),
        ({"fields": [{"key": f"k{n}", "value": "v"} for n in range(MAX_FIELDS + 1)]}, False),
        ({"fields": [{"key": "k" * MAX_FIELD_KEY, "value": "v"}]}, True),
        ({"fields": [{"key": "k" * (MAX_FIELD_KEY + 1), "value": "v"}]}, False),
        ({"fields": [{"key": " ", "value": "v"}]}, False),
        ({"fields": [{"key": "k", "value": "v" * MAX_FIELD_VALUE}]}, True),
        ({"fields": [{"key": "k", "value": "v" * (MAX_FIELD_VALUE + 1)}]}, False),
        ({"type": "monster"}, False),
    ],
)
def test_limits(client, cid, entry, ok):
    response = post(client, cid, **entry)

    assert response.status_code == (201 if ok else 422), response.text


def test_repeats_do_not_count_toward_the_alias_limit(client, cid):
    aliases = [f"a{n}" for n in range(MAX_ALIASES)] + ["A0", "a1"]

    assert post(client, cid, aliases=aliases).status_code == 201


# --- Listing and filtering ---------------------------------------------------------


@pytest.fixture
def world(client, cid):
    create(client, cid, name="Borin", aliases=["the Smith"], tags=["dwarf", "tavern"])
    create(
        client,
        cid,
        name="aelric",
        type="npc",
        tags=["Elf"],
        body="\n\n  Ranger of the north.\nMore.",
    )
    create(client, cid, name="Stonehold", type="location", tags=["dwarf"])
    create(client, cid, name="Ærin's Rest", type="location", aliases=["Old Inn"], tags=["tavern"])
    return cid


def test_the_list_is_sorted_by_name_ignoring_case(client, world):
    assert names(client.get(url(world)).json()) == ["aelric", "Borin", "Stonehold", "Ærin's Rest"]


def test_the_list_leaves_out_body_and_fields_but_gives_an_excerpt(client, world):
    aelric = next(e for e in client.get(url(world)).json() if e["name"] == "aelric")

    assert "body" not in aelric and "fields" not in aelric
    assert aelric["excerpt"] == "Ranger of the north."
    assert aelric["tags"] == ["Elf"]


@pytest.mark.parametrize(
    ("body", "expected"),
    [
        ("Runs the forge by the **east gate**.", "Runs the forge by the east gate."),
        ("# Borin Ironhand", "Borin Ironhand"),
        ("> *Never trust a smith.*", "Never trust a smith."),
        ("- Owes the `Guild` 300 gp", "Owes the Guild 300 gp"),
        ("1. Finds the __Tide Crown__", "Finds the Tide Crown"),
        ("Met at [the docks](https://example.com).", "Met at the docks."),
        ("See [[Highport]] and [[Tidewardens|the Wardens]].", "See Highport and the Wardens."),
        ("Keeps a snake_case ledger, 2 * 3 coins.", "Keeps a snake_case ledger, 2 * 3 coins."),
        ("**", ""),
    ],
)
def test_the_excerpt_is_plain_text(body, expected):
    assert lore.excerpt(body) == expected


def test_the_excerpt_skips_callouts():
    body = (
        "> [!infobox|right]+\n> # Borin Ironhand\n> **Race:** Dwarf\n>\n> more\n\n"
        "Borin runs the smithy."
    )

    assert lore.excerpt(body) == "Borin runs the smithy."


def test_the_excerpt_keeps_plain_quotes_and_text_right_after_a_callout():
    assert lore.excerpt("> A plain quote.") == "A plain quote."
    assert lore.excerpt(">[!NOTE] Rules\n> text\nRight after.") == "Right after."


def test_the_excerpt_skips_lines_that_are_only_markup():
    assert lore.excerpt("---\n\n## \nThe real first line.") == "The real first line."


def test_a_long_first_line_is_shortened(client, cid):
    create(client, cid, body="x" * 500)

    excerpt = client.get(url(cid)).json()[0]["excerpt"]
    assert len(excerpt) == lore.EXCERPT_LENGTH
    assert excerpt.endswith("…")


def test_filter_by_type(client, world):
    assert names(client.get(url(world), params={"type": "location"}).json()) == [
        "Stonehold",
        "Ærin's Rest",
    ]


def test_an_unknown_type_filter_is_a_422(client, world):
    assert client.get(url(world), params={"type": "monster"}).status_code == 422


@pytest.mark.parametrize("tag", ["dwarf", "DWARF", " dwarf "])
def test_filter_by_tag_ignoring_case(client, world, tag):
    assert names(client.get(url(world), params={"tag": tag}).json()) == ["Borin", "Stonehold"]


@pytest.mark.parametrize(
    ("q", "expected"),
    [
        ("bor", ["Borin"]),
        ("SMITH", ["Borin"]),  # an alias
        ("old inn", ["Ærin's Rest"]),
        ("ærin", ["Ærin's Rest"]),  # case folding beyond ASCII
        ("o", ["Borin", "Stonehold", "Ærin's Rest", "aelric"]),  # aelric: "of" in its text
        ("nobody", []),
        ("   ", ["aelric", "Borin", "Stonehold", "Ærin's Rest"]),
    ],
)
def test_search_matches_names_and_aliases_anywhere(client, world, q, expected):
    assert names(client.get(url(world), params={"q": q}).json()) == expected


def search(client, campaign_id, q, **params) -> list[dict]:
    response = client.get(url(campaign_id), params={"q": q, **params})
    assert response.status_code == 200, response.text
    return response.json()


def test_search_finds_entries_by_their_text_after_those_it_names(client, cid):
    create(client, cid, name="Brinemoor", type="location", body="A port. The smith lives here.")
    create(client, cid, name="Borin", body="He runs the forge.", aliases=["the Smith"])
    create(client, cid, name="Tobble", body="Sells eels.")

    found = search(client, cid, "smith")

    assert names(found) == ["Borin", "Brinemoor"]
    assert found[0]["text_match"] is None  # found by its alias
    assert found[1]["text_match"] == [
        {"text": "A port. The ", "hit": False},
        {"text": "smith", "hit": True},
        {"text": " lives here.", "hit": False},
    ]


def test_every_word_must_be_in_the_entry_in_any_order(client, cid):
    create(client, cid, name="Wenna", body="Captain of the harbour watch. Fears the sea.")

    assert names(search(client, cid, "sea captain")) == ["Wenna"]
    assert names(search(client, cid, "captain desert")) == []


def test_the_words_may_be_in_different_sections(client, cid):
    create(
        client, cid, name="Wenna", body="## Duty\nShe keeps the harbour.\n## Fear\nThe deep sea."
    )
    create(client, cid, name="Orrin", body="The harbour and the sea, both.")

    assert names(search(client, cid, "harbour sea")) == ["Orrin", "Wenna"]  # one section first


def test_entries_with_their_words_spread_out_keep_their_relevance_order(client, cid):
    filler = " ".join(["Plenty of other things happen here."] * 6)
    create(client, cid, name="Weak", body=f"## A\nThe harbour. {filler}\n## B\nThe sea. {filler}")
    create(client, cid, name="Strong", body="## A\nHarbour harbour harbour.\n## B\nSea sea sea.")
    create(client, cid, name="Together", body="The harbour and the sea.")

    assert names(search(client, cid, "harbour sea")) == ["Together", "Strong", "Weak"]


def test_a_search_typed_with_combining_accents_still_matches(client, cid):
    create(client, cid, name="Tobble", body="He sails to Brève.")

    assert names(search(client, cid, "bre\u0300ve")) == ["Tobble"]  # "e" + combining grave


def test_the_last_word_matches_while_still_being_typed(client, cid):
    create(client, cid, name="Wenna", body="She keeps the harbour watch.")

    assert names(search(client, cid, "harbour wat")) == ["Wenna"]
    assert names(search(client, cid, "harb watch")) == []  # only the last word is a prefix


def test_better_text_matches_come_first(client, cid):
    create(client, cid, name="Aldo", body="Mentions eels once, among many other things to sell.")
    create(client, cid, name="Zed", body="Eels. Eels. Eels.")

    assert names(search(client, cid, "eels")) == ["Zed", "Aldo"]


def test_text_search_matches_without_accents(client, cid):
    create(client, cid, name="Tobble", body="He sails to Brève.")

    assert names(search(client, cid, "breve")) == ["Tobble"]


@pytest.mark.parametrize(
    "q",
    [
        '"',
        'eels"',
        "eels OR",
        "NOT eels",
        "*",
        "(eels",
        "eels AND",
        "name:",
        "^eels",
        "-",
        "eels -",
    ],
)
def test_search_text_is_never_an_fts_operator(client, cid, q):
    create(client, cid, name="Tobble", body="Sells eels.")

    found = search(client, cid, q)

    assert all(entry["name"] == "Tobble" for entry in found)


def test_text_search_stays_in_its_campaign(client, cid):
    other = client.post("/api/campaigns", json={"name": "Elsewhere"}).json()["id"]
    create(client, other, name="Tobble", body="Sells eels.")

    assert search(client, cid, "eels") == []


def test_text_search_combines_with_filters(client, cid):
    create(client, cid, name="Tobble", body="Sells eels.", tags=["market"])
    create(client, cid, name="Eel Market", type="location", body="Eels everywhere.")

    assert names(search(client, cid, "sells", type="npc")) == ["Tobble"]
    assert names(search(client, cid, "eels", type="location")) == ["Eel Market"]
    assert names(search(client, cid, "eels", tag="market")) == ["Tobble"]


def test_filters_combine(client, world):
    response = client.get(url(world), params={"type": "location", "tag": "tavern", "q": "rest"})

    assert names(response.json()) == ["Ærin's Rest"]


def test_listing_a_missing_campaign_is_a_404(client):
    assert client.get(url(999)).status_code == 404


def test_the_list_only_holds_the_campaigns_own_entries(client, world):
    other = campaign(client, "Tidewatch")
    create(client, other, name="Harbormaster")

    assert names(client.get(url(other)).json()) == ["Harbormaster"]
    assert "Harbormaster" not in names(client.get(url(world)).json())


# --- Tags --------------------------------------------------------------------------


def test_tags_are_shared_and_counted(client, world):
    response = client.get(f"/api/campaigns/{world}/tags")

    assert response.json() == [
        {"name": "dwarf", "count": 2},
        {"name": "Elf", "count": 1},
        {"name": "tavern", "count": 2},
    ]


def test_an_existing_tag_keeps_its_spelling(client, cid):
    create(client, cid, tags=["Tavern"])
    second = create(client, cid, name="Mira", tags=["tavern"])

    assert second["tags"] == ["Tavern"]
    assert client.get(f"/api/campaigns/{cid}/tags").json() == [{"name": "Tavern", "count": 2}]


def test_a_tag_no_entry_uses_is_removed(client, cid):
    borin = create(client, cid, tags=["dwarf", "smith"])
    mira = create(client, cid, name="Mira", tags=["dwarf"])

    client.patch(url(cid, borin["id"]), json={"tags": ["dwarf"]})
    assert [t["name"] for t in client.get(f"/api/campaigns/{cid}/tags").json()] == ["dwarf"]

    client.delete(url(cid, borin["id"]))
    client.delete(url(cid, mira["id"]))
    assert client.get(f"/api/campaigns/{cid}/tags").json() == []


def test_tags_belong_to_their_campaign(client, cid):
    other = campaign(client, "Tidewatch")
    create(client, cid, tags=["dwarf"])
    create(client, other, tags=["pirate"])

    assert client.get(f"/api/campaigns/{other}/tags").json() == [{"name": "pirate", "count": 1}]


def test_tags_of_a_missing_campaign_is_a_404(client):
    response = client.get("/api/campaigns/999/tags")

    assert response.status_code == 404
    assert response.json()["detail"]["code"] == "campaign_not_found"


# --- Update ------------------------------------------------------------------------


def test_update_changes_only_what_is_sent(client, cid):
    entry = create(
        client,
        cid,
        body="Old.",
        aliases=["Bo"],
        tags=["dwarf"],
        dm_only=True,
        fields=[{"key": "Race", "value": "Dwarf"}],
    )

    updated = client.patch(url(cid, entry["id"]), json={"name": "Borin the Bold"}).json()

    assert updated["name"] == "Borin the Bold"
    for unchanged in ("type", "body", "aliases", "tags", "fields", "dm_only", "created_at"):
        assert updated[unchanged] == entry[unchanged]
    assert updated["updated_at"] >= entry["updated_at"]


def test_update_replaces_lists_and_can_empty_them(client, cid):
    entry = create(
        client, cid, aliases=["Bo"], tags=["dwarf"], fields=[{"key": "Race", "value": "Dwarf"}]
    )

    updated = client.patch(
        url(cid, entry["id"]),
        json={
            "aliases": ["Smith"],
            "tags": [],
            "fields": [],
            "body": "",
            "dm_only": True,
            "type": "pc",
        },
    ).json()

    assert updated["aliases"] == ["Smith"]
    assert updated["tags"] == []
    assert updated["fields"] == []
    assert updated["body"] == ""
    assert updated["dm_only"] is True
    assert updated["type"] == "pc"


@pytest.mark.parametrize(
    "body",
    [
        {},
        {"name": None},
        {"tags": None},
        {"name": " "},
        {"type": "monster"},
        {"fields": [{"key": "A", "value": "1"}, {"key": "a", "value": "2"}]},
    ],
    ids=["nothing", "null-name", "null-tags", "blank-name", "bad-type", "repeated-key"],
)
def test_bad_updates_are_rejected(client, cid, body):
    entry = create(client, cid)

    assert client.patch(url(cid, entry["id"]), json=body).status_code == 422


def test_updating_an_unknown_entry_is_a_404(client, cid):
    response = client.patch(url(cid, 999), json={"name": "x"})

    assert response.status_code == 404
    assert response.json()["detail"]["code"] == "lore_entry_not_found"


def test_update_survives_a_write_from_another_connection(client, cid, monkeypatch):
    """Like the campaign PATCH: no read before the first write, so another
    connection committing mid-request can't cause SQLITE_BUSY_SNAPSHOT (a 500)."""
    entry = create(client, cid)
    real_fetch = lore.fetch_entry

    def fetch_then_someone_writes(db, campaign_id, entry_id):
        found = real_fetch(db, campaign_id, entry_id)
        elsewhere = connect(client.app.state.db_path)
        try:
            elsewhere.execute("UPDATE campaigns SET last_opened_at = 'x'")
            elsewhere.commit()
        finally:
            elsewhere.close()
        return found

    monkeypatch.setattr(lore, "fetch_entry", fetch_then_someone_writes)

    assert client.patch(url(cid, entry["id"]), json={"tags": ["new"]}).status_code == 200
    assert client.post(url(cid), json={"type": "npc", "name": "Mira"}).status_code == 201
    assert client.delete(url(cid, entry["id"])).status_code == 204


# --- Delete ------------------------------------------------------------------------


def test_delete_removes_the_entry_with_its_aliases_and_tags(client, cid):
    entry = create(client, cid, aliases=["Bo"], tags=["dwarf"])

    assert client.delete(url(cid, entry["id"])).status_code == 204
    assert client.get(url(cid, entry["id"])).status_code == 404

    connection = connect(client.app.state.db_path)
    try:
        for table in ("lore_aliases", "lore_entry_tags", "tags"):
            assert connection.execute(f"SELECT count(*) FROM {table}").fetchone()[0] == 0
    finally:
        connection.close()


def test_deleting_an_unknown_entry_is_a_404(client, cid):
    assert client.delete(url(cid, 999)).status_code == 404


def test_deleting_a_campaign_deletes_its_entries_and_tags(client, cid):
    create(client, cid, aliases=["Bo"], tags=["dwarf"])

    client.delete(f"/api/campaigns/{cid}")

    connection = connect(client.app.state.db_path)
    try:
        for table in ("lore_entries", "lore_aliases", "lore_entry_tags", "tags"):
            assert connection.execute(f"SELECT count(*) FROM {table}").fetchone()[0] == 0
    finally:
        connection.close()


def test_the_campaign_counts_its_entries(client, cid):
    create(client, cid)
    create(client, cid, name="Mira")

    assert client.get(f"/api/campaigns/{cid}").json()["lore_count"] == 2


def test_fields_are_stored_as_a_json_list(client, cid):
    entry = create(client, cid, fields=[{"key": "Race", "value": "Dwarf"}])

    connection = connect(client.app.state.db_path)
    try:
        stored = connection.execute(
            "SELECT fields FROM lore_entries WHERE id = ?", (entry["id"],)
        ).fetchone()[0]
    finally:
        connection.close()
    assert json.loads(stored) == [{"key": "Race", "value": "Dwarf"}]


def test_openapi_lists_the_lore_error_codes(client):
    schema = client.get("/openapi.json").json()["components"]["schemas"]

    assert schema["LoreErrorDetail"]["properties"]["code"]["enum"] == [
        "campaign_not_found",
        "lore_entry_not_found",
        "lore_entry_read_only",
    ]


def test_saving_a_deleted_entry_never_reaches_its_replacement(client, cid):
    """An editor left open on an entry that's since been deleted and replaced (in
    another tab) gets a 404 on save, instead of overwriting the new entry."""
    old = create(client, cid, name="Borin")
    client.delete(url(cid, old["id"]))
    replacement = create(client, cid, name="Mara")

    response = client.patch(url(cid, old["id"]), json={"name": "Borin", "body": "Stale draft."})

    assert response.status_code == 404
    assert replacement["id"] != old["id"]
    assert client.get(url(cid, replacement["id"])).json()["name"] == "Mara"


def test_a_deleted_campaigns_url_never_opens_a_new_campaign(client):
    old = campaign(client, "Old")
    client.delete(f"/api/campaigns/{old}")

    assert campaign(client, "New") != old
    assert client.get(f"/api/campaigns/{old}").status_code == 404


# --- Vault entries ----------------------------------------------------------------------


def add_vault_entry(client, campaign_id, name="Borin Ironhand", path=None) -> int:
    """A vault entry as the importer stores it (the API can't create one)."""
    connection = connect(client.app.state.db_path)
    try:
        cursor = connection.execute(
            "INSERT INTO lore_entries (campaign_id, type, name, body, source, vault_file,"
            " content_hash, file_modified_at, created_at, updated_at)"
            " VALUES (?, 'npc', ?, 'From the vault.', 'vault', ?, 'abc', ?, ?, ?)",
            (campaign_id, name, path or f"People/{name}.md", NOW, NOW, NOW),
        )
        connection.commit()
        return cursor.lastrowid
    finally:
        connection.close()


NOW = "2026-12-04T12:00:00.000Z"


def test_a_vault_entry_reads_with_its_file(client, cid):
    entry_id = add_vault_entry(client, cid)

    entry = client.get(url(cid, entry_id)).json()
    (listed,) = client.get(url(cid)).json()

    assert entry["source"] == listed["source"] == "vault"
    assert entry["vault_file"] == listed["vault_file"] == "People/Borin Ironhand.md"
    assert entry["file_modified_at"] == NOW
    assert entry["also_in_vault"] is False
    assert "content_hash" not in entry and "content_hash" not in listed


def test_a_vault_entry_is_read_only(client, cid):
    entry_id = add_vault_entry(client, cid)

    edited = client.patch(url(cid, entry_id), json={"name": "Someone else"})
    deleted = client.delete(url(cid, entry_id))

    for response in (edited, deleted):
        assert response.status_code == 409
        assert response.json()["detail"]["code"] == "lore_entry_read_only"
    assert client.get(url(cid, entry_id)).json()["name"] == "Borin Ironhand"


def test_a_missing_entry_is_still_a_404_not_read_only(client, cid):
    assert client.patch(url(cid, 999), json={"name": "X"}).status_code == 404
    assert client.delete(url(cid, 999)).status_code == 404


def test_a_manual_entry_named_like_a_vault_entry_is_flagged(client, cid):
    add_vault_entry(client, cid, name="Ælfric Thane")
    flagged = create(client, cid, name="ælfric thane")
    other = create(client, cid, name="Mara")
    elsewhere = create(client, campaign(client, "Other world"), name="Ælfric Thane")

    listed = {e["id"]: e["also_in_vault"] for e in client.get(url(cid)).json()}

    assert flagged["also_in_vault"] is True
    assert listed[flagged["id"]] is True
    assert listed[other["id"]] is False
    assert elsewhere["also_in_vault"] is False
