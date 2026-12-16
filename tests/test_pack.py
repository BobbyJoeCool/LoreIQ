"""Edition packs: loading and checking a pack, finding installed ones, the active
pack, strict templates, and the pack's content reaching the API and the chat."""

import json
import shutil
from importlib.metadata import EntryPoint
from pathlib import Path
from typing import get_args

import pytest
from test_chat import RecordingModel

from fixtures import vault_expected
from loreiq_core import pack
from loreiq_core.chat import persona
from loreiq_core.classify import classify, default_classify_rules
from loreiq_core.db import connect
from loreiq_core.lore import LoreTypeName
from loreiq_core.pack import PackError, Template, load
from loreiq_core.vault import default_rules

MINIMAL = Path(__file__).parent / "fixtures" / "packs" / "minimal"
CORE_TYPES = list(get_args(LoreTypeName))


@pytest.fixture
def with_minimal(monkeypatch):
    """Install the minimal test pack beside the CoDM pack."""
    real = pack.entry_points

    def entry_points(group):
        found = list(real(group=group))
        return [*found, EntryPoint("minimal", "fixtures.packs.minimal", group)]

    monkeypatch.setattr(pack, "entry_points", entry_points)


@pytest.fixture
def broken(tmp_path):
    """A copy of the minimal pack to break, and a way to rewrite its pack.json."""
    folder = Path(shutil.copytree(MINIMAL, tmp_path / "minimal"))

    def manifest(**changes) -> Path:
        path = folder / "pack.json"
        data = json.loads(path.read_text())
        for key, value in changes.items():
            if value is None:
                data.pop(key, None)
            else:
                data[key] = value
        path.write_text(json.dumps(data))
        return folder

    manifest.folder = folder
    return manifest


def error_of(folder: Path, **options) -> str:
    with pytest.raises(PackError) as caught:
        load(folder, **options)
    return str(caught.value)


# --- The CoDM pack ---------------------------------------------------------------------


def test_the_codm_pack_is_installed_and_the_default(settings):
    assert "codm" in pack.installed()
    assert settings.pack == "codm"

    codm = pack.active_pack()

    assert (codm.id, codm.name) == ("codm", "CoDM")
    assert codm.persona("prep").startswith("You are the Co-DM")
    assert codm.persona("live").startswith("You are the Co-DM")


def test_the_codm_pack_has_the_five_quick_buttons_each_taking_the_dms_context():
    codm = pack.load_installed("codm")
    assert [(b.id, b.label) for b in codm.quick_buttons] == [
        ("npc", "NPC"),
        ("tavern", "Tavern"),
        ("rumor", "Rumor"),
        ("complication", "Complication"),
        ("name", "Name"),
    ]
    for button in codm.quick_buttons:
        assert button.icon
        names = {"names"} if button.id in NEW_NAMES else set()
        assert codm.template(button.template).slots == {"input", *names}


# The buttons whose suggestions must be names the campaign doesn't use yet (#100).
NEW_NAMES = {"npc", "name"}


def test_every_codm_button_has_a_fuller_prep_template():
    codm = pack.load_installed("codm")
    for button in codm.quick_buttons:
        assert button.prep_template == f"{button.id}-prep"
        prep = codm.template(button.template_for("prep"))
        names = {"names"} if button.id in NEW_NAMES else set()
        assert prep.slots == {"input", *names}
        assert "This is prep" in prep.text
        assert button.template_for("live") == button.template


def test_the_codm_pack_labels_every_core_type_in_order():
    types = pack.load_installed("codm").lore_types

    assert [t.type for t in types] == CORE_TYPES
    assert types[0].label == "NPC"
    assert types[0].suggested_fields[:3] == ["Race", "Gender", "Occupation"]
    assert next(t for t in types if t.type == "quest").suggested_fields == []


# --- Loading a pack --------------------------------------------------------------------


def test_a_pack_loads_with_everything_it_declares():
    minimal = load(MINIMAL)

    assert (minimal.id, minimal.name, minimal.version) == ("minimal", "Minimal", "0.1.0")
    assert minimal.description == "A test pack."
    assert minimal.persona("live") == "You are the Minimal pack's table helper. Be brief.\n"
    assert minimal.template("rumor").slots == {"campaign", "input", "lore"}
    # Its own order and labels.
    assert [t.type for t in minimal.lore_types] == CORE_TYPES[::-1]
    assert minimal.lore_types[-1].label == "Minimal npc"


def test_a_folder_without_pack_json_is_refused(tmp_path):
    assert "no pack.json in" in error_of(tmp_path)


def test_pack_json_that_isnt_json_is_refused(broken):
    (broken.folder / "pack.json").write_text("{not json")

    assert "pack.json isn't valid JSON" in error_of(broken.folder)


@pytest.mark.parametrize("key", ["id", "name", "version", "lore_types", "vault"])
def test_a_required_manifest_entry_is_missing(broken, key):
    assert f"pack.json needs '{key}'" in error_of(broken(**{key: None}))


def test_an_installed_pack_must_carry_its_own_id(broken):
    message = error_of(broken(), expected_id="other")

    assert "says id 'minimal', but it's installed as 'other'" in message


def test_a_file_the_manifest_names_must_exist(broken):
    (broken.folder / "personas" / "live.md").unlink()

    assert "personas/live.md is missing" in error_of(broken.folder)


@pytest.mark.parametrize("path", ["../outside.md", "/etc/passwd", "personas//prep.md", ""])
def test_a_file_must_be_inside_the_pack(broken, path):
    assert "must be a path inside the pack" in error_of(broken(personas={"prep": path}))


def test_every_pack_needs_a_prep_persona(broken):
    assert "needs a persona for prep" in error_of(broken(personas={"live": "personas/live.md"}))


def test_a_persona_for_an_unknown_mode_is_refused(broken):
    folder = broken(personas={"prep": "personas/prep.md", "combat": "personas/live.md"})

    assert "unknown persona mode combat" in error_of(folder)


def test_templates_and_quick_buttons_are_optional(broken):
    bare = load(broken(templates=None, quick_buttons=None))
    assert bare.templates == {} and bare.quick_buttons == ()


def test_every_pack_needs_a_live_persona(broken):
    assert "needs a persona for live" in error_of(broken(personas={"prep": "personas/prep.md"}))


def test_a_quick_button_names_its_label_icon_and_template():
    (rumor,) = load(MINIMAL).quick_buttons
    assert (rumor.id, rumor.label, rumor.icon, rumor.template) == ("rumor", "Rumor", "", "rumor")
    assert load(MINIMAL).quick_button("rumor") == rumor
    assert load(MINIMAL).quick_button("npc") is None


def test_a_button_without_a_prep_template_sends_its_live_one_in_prep():
    (rumor,) = load(MINIMAL).quick_buttons
    assert rumor.prep_template is None
    assert rumor.template_for("prep") == rumor.template_for("live") == "rumor"


RUMOR = {"id": "rumor", "label": "Rumor", "template": "rumor"}


@pytest.mark.parametrize(
    ("buttons", "expected"),
    [
        ({"id": "rumor"}, "'quick_buttons' must be a list"),
        ([{**RUMOR, "template": "tavern"}], "quick button rumor uses template 'tavern'"),
        (
            [{**RUMOR, "prep_template": "rumor-prep"}],
            "quick button rumor uses template 'rumor-prep'",
        ),
        ([RUMOR, RUMOR], "quick button rumor is listed twice"),
        ([{**RUMOR, "id": "Rumor Mill"}], "quick button Rumor Mill: id: String should match"),
        ([{"id": "rumor", "template": "rumor"}], "quick button rumor: label: missing"),
        ([{**RUMOR, "label": ""}], "quick button rumor: label: String should have at least"),
        ([{**RUMOR, "colour": "red"}], "quick button rumor: colour: Extra inputs"),
        (["rumor"], "quick button 1: the button: Input should be a valid dictionary"),
    ],
)
def test_a_bad_quick_button_is_refused(broken, buttons, expected):
    assert expected in error_of(broken(quick_buttons=buttons))


def test_a_pack_may_recommend_models_per_mode(broken):
    pack = load(broken(models={"live": ["gemma3:4b", "llama3.2:3b"], "prep": ["gemma3:12b"]}))

    assert pack.recommends("live") == ("gemma3:4b", "llama3.2:3b")
    assert pack.recommends("prep") == ("gemma3:12b",)


def test_recommended_models_are_optional(broken):
    assert load(broken(models=None)).recommends("live") == ()


@pytest.mark.parametrize(
    ("models", "expected"),
    [
        (["gemma3:4b"], "'models' must be an object of modes"),
        ({"recap": ["gemma3:4b"]}, "'models' names unknown mode recap"),
        ({"live": "gemma3:4b"}, "'models.live' must be a list of model names"),
        ({"live": [""]}, "'models.live' must be a list of model names"),
        ({"live": [" gemma3:4b"]}, "'models.live' must be a list of model names"),
        ({"live": [4]}, "'models.live' must be a list of model names"),
        ({"live": ["gemma3:4b", "gemma3:4b"]}, "'models.live' lists a model twice"),
    ],
)
def test_bad_recommended_models_are_refused(broken, models, expected):
    assert expected in error_of(broken(models=models))


@pytest.mark.parametrize(
    ("types", "expected"),
    [
        (
            lambda t: [*t, {"type": "spell", "label": "Spell", "suggested_fields": []}],
            "unknown lore type 'spell'",
        ),
        (lambda t: t[1:], "no label for lore type"),
        (lambda t: [*t, t[0]], "lore type listed twice: other"),
        (lambda t: [{**t[0], "label": 5}, *t[1:]], "lore type other:"),
    ],
)
def test_lore_types_must_label_exactly_the_core_types(broken, types, expected):
    path = broken.folder / "lore_types.json"
    data = json.loads(path.read_text())
    path.write_text(json.dumps({"types": types(data["types"])}))

    assert expected in error_of(broken.folder)


def test_a_vault_mapping_naming_an_unknown_type_is_refused(broken):
    path = broken.folder / "vault.json"
    data = json.loads(path.read_text())
    path.write_text(json.dumps({**data, "folder_types": {"Spells": "spell"}}))

    message = error_of(broken.folder)

    assert "the vault mapping: folder_types.Spells: Input should be 'npc'" in message


def test_a_vault_mapping_missing_a_rule_is_refused(broken):
    path = broken.folder / "vault.json"
    data = json.loads(path.read_text())
    del data["skip_folders"]
    path.write_text(json.dumps(data))

    assert "the vault mapping: skip_folders: missing" in error_of(broken.folder)


@pytest.mark.parametrize(
    ("change", "expected"),
    [
        ({"max_note_bytes": "1048576"}, "max_note_bytes: Input should be a valid integer"),
        ({"max_note_bytes": True}, "max_note_bytes: Input should be a valid integer"),
        ({"max_note_bytes": 0}, "max_note_bytes: Input should be greater than 0"),
        ({"skip_folders": "Templates"}, "skip_folders: Input should be a valid list"),
        ({"plugin_blocks": ["leaflet", 3]}, "plugin_blocks.1: Input should be a valid string"),
        ({"dm_only_tags": {"secret": True}}, "dm_only_tags: Input should be a valid list"),
        ({"skip_folder": ["Templates"]}, "skip_folder: Extra inputs are not permitted"),
    ],
)
def test_vault_mapping_values_must_have_the_right_types(broken, change, expected):
    """Caught at startup: a string size would fail mid-import, and a string where a
    list belongs would quietly become a list of letters."""
    path = broken.folder / "vault.json"
    path.write_text(json.dumps({**json.loads(path.read_text()), **change}))

    assert f"the vault mapping: {expected}" in error_of(broken.folder)


def test_the_vault_fingerprint_follows_the_mapping(broken):
    before = load(broken.folder).vault_fingerprint
    path = broken.folder / "vault.json"
    data = json.loads(path.read_text())

    path.write_text(json.dumps(data, indent=4))  # same rules, other spacing
    assert load(broken.folder).vault_fingerprint == before

    path.write_text(json.dumps({**data, "dm_only_folders": ["People"]}))
    assert load(broken.folder).vault_fingerprint != before


# --- Templates ---------------------------------------------------------------------------


def test_a_template_fills_its_slots_and_keeps_doubled_braces():
    rumor = load(MINIMAL).template("rumor")

    text = rumor.fill(campaign="Vellmark", input="near the docks", lore="## Brinemoor")

    assert "three rumors heard in Vellmark" in text
    assert "Context from the DM: near the docks" in text
    assert "Keep {braces} as they are." in text


@pytest.mark.parametrize(
    ("text", "expected"),
    [
        ("Hello {player}", "unknown placeholder {player}"),
        ("Hello {0}", "unknown placeholder {0}"),
        ("Hello {}", "unknown placeholder {}"),
        ("Hello {lore.upper}", "unknown placeholder {lore.upper}"),
        ("Hello {lore!r}", "unknown placeholder {lore!r}"),
        ("Hello {lore:>10}", "unknown placeholder {lore:>10}"),
        ("Hello {lore", "write {{ or }} for a brace"),
        ("Hello }", "write {{ or }} for a brace"),
    ],
)
def test_a_template_may_only_use_the_core_slots(text, expected):
    with pytest.raises(PackError, match="template t: ") as caught:
        Template.parse("t", text)

    assert expected in str(caught.value)


def test_a_bad_template_in_a_pack_names_the_pack(broken):
    (broken.folder / "templates" / "rumor.md").write_text("Rumors for {player}")

    assert error_of(broken.folder).startswith(
        "the minimal pack: template rumor: unknown placeholder"
    )


def test_filling_a_template_needs_exactly_its_slots():
    rumor = load(MINIMAL).template("rumor")

    with pytest.raises(ValueError, match="needs lore"):
        rumor.fill(campaign="Vellmark", input="")
    with pytest.raises(ValueError, match="has no mood"):
        rumor.fill(campaign="Vellmark", input="", lore="", mood="grim")


def test_asking_for_a_template_the_pack_lacks_says_so():
    with pytest.raises(PackError, match="the minimal pack has no template 'tavern'"):
        load(MINIMAL).template("tavern")


# --- Installed packs and the active one ------------------------------------------------


def test_an_installed_pack_is_found_by_its_entry_point(with_minimal):
    assert pack.installed()["minimal"] == "fixtures.packs.minimal"
    assert pack.load_installed("minimal").name == "Minimal"


def test_an_unknown_pack_lists_the_installed_ones():
    with pytest.raises(PackError, match=r"no pack called 'nope' is installed \(installed: codm\)"):
        pack.load_installed("nope")


def test_an_entry_point_whose_package_is_gone_is_refused(monkeypatch):
    monkeypatch.setattr(
        pack, "entry_points", lambda group: [EntryPoint("ghost", "no_such_package", group)]
    )

    with pytest.raises(
        PackError, match="the ghost pack's package 'no_such_package' can't be imported"
    ):
        pack.load_installed("ghost")


def test_the_active_pack_drives_the_rules_persona_and_labels(with_minimal):
    pack.activate("minimal")

    assert persona() == "You are the Minimal pack's planning helper.\n"
    assert default_rules().skip_folders == ("Templates",)
    assert default_classify_rules().folder_types == {"People": "npc"}
    assert classify("People/Borin.md", []).type == "npc"


# --- The app -------------------------------------------------------------------------------


def test_the_api_serves_the_active_pack(client):
    info = client.get("/api/pack").json()

    assert (info["id"], info["name"], info["version"]) == ("codm", "CoDM", "1.0.0")
    assert info["description"].startswith("The Co-DM")
    assert [t["type"] for t in info["lore_types"]] == CORE_TYPES
    assert info["lore_types"][0] == pack.load_installed("codm").lore_types[0].model_dump()


def test_the_old_lore_types_route_is_gone(client):
    assert client.get("/api/lore-types").status_code == 404


def test_the_pack_setting_picks_the_pack(make_client, with_minimal):
    client = make_client(pack="minimal")

    info = client.get("/api/pack").json()

    assert info["id"] == "minimal"
    assert info["lore_types"][0]["label"] == "Minimal other"


def test_the_chat_uses_the_active_packs_persona(make_client, with_minimal):
    model = RecordingModel()
    client = make_client(model=model, pack="minimal")
    cid = client.post("/api/campaigns", json={"name": "Vellmark"}).json()["id"]

    response = client.post(f"/api/campaigns/{cid}/chat", json={"message": "Hi"})

    assert response.status_code == 200
    assert model.sent[0].content.startswith("You are the Minimal pack's planning helper.")


def test_a_broken_pack_stops_the_app_at_startup(make_client):
    with pytest.raises(PackError, match="no pack called 'nope'"):
        make_client(pack="nope")


def test_switching_packs_reapplies_the_new_rules_to_unchanged_notes(
    make_client, with_minimal, tmp_path
):
    """The minimal pack maps only People/, so Southmarch stops being a location the
    first time the vault is imported under it, though its file never changed."""
    vellmark = Path(shutil.copytree(vault_expected.VAULT, tmp_path / "Vellmark"))
    first = make_client()
    cid = first.post("/api/campaigns", json={"name": "Vellmark"}).json()["id"]
    assert first.put(f"/api/campaigns/{cid}/vault", json={"path": str(vellmark)}).status_code == 200
    first.app.state.vault_jobs.wait(cid, timeout=30)

    second = make_client(pack="minimal")
    assert second.post(f"/api/campaigns/{cid}/vault/import").status_code == 202
    second.app.state.vault_jobs.wait(cid, timeout=30)

    lore = second.get(f"/api/campaigns/{cid}/lore").json()
    southmarch = next(e for e in lore if e["vault_file"] == "Locations/Southmarch.md")
    assert southmarch["type"] == "other"


DATAVIEW_BODY = 'The quarry master.\n\n```dataview\nLIST FROM "Granite Ledger"\n```\n'


def chunk_texts(client) -> str:
    connection = connect(client.app.state.db_path)
    try:
        return " ".join(text for (text,) in connection.execute("SELECT text FROM lore_chunks"))
    finally:
        connection.close()


def test_switching_packs_rechunks_hand_written_entries(make_client, with_minimal, caplog):
    """CoDM leaves dataview blocks out of search; the minimal pack keeps them. A
    hand-written entry's chunks follow the pack once LoreIQ starts with it."""
    first = make_client()
    cid = first.post("/api/campaigns", json={"name": "Vellmark"}).json()["id"]
    created = first.post(
        f"/api/campaigns/{cid}/lore", json={"type": "npc", "name": "Orla", "body": DATAVIEW_BODY}
    )
    assert created.status_code == 201
    assert first.app.state.indexer.settled.wait(30)
    assert "Granite Ledger" not in chunk_texts(first)

    second = make_client(pack="minimal")
    assert second.app.state.indexer.settled.wait(30)

    assert "Granite Ledger" in chunk_texts(second)
    assert "the pack changed, 1 entries chunked again" in caplog.text


def test_the_same_pack_doesnt_rechunk_at_startup(make_client, caplog):
    first = make_client()
    cid = first.post("/api/campaigns", json={"name": "Vellmark"}).json()["id"]
    first.post(f"/api/campaigns/{cid}/lore", json={"type": "npc", "name": "Orla", "body": "Hi."})
    assert first.app.state.indexer.settled.wait(30)

    second = make_client()
    assert second.app.state.indexer.settled.wait(30)

    assert "chunked again" not in caplog.text


# --- Prep actions (step 6.1) --------------------------------------------------------------

ASK = {"label": "What happened?"}
GOSSIP = {"id": "gossip", "label": "Gossip", "template": "rumor", "lore": "search", "input": ASK}


def test_the_codm_pack_has_the_five_prep_actions():
    codm = pack.load_installed("codm")
    assert [(a.id, a.label, a.lore) for a in codm.prep_actions] == [
        ("consequences", "Consequences", "search"),
        ("loose-threads", "Loose threads", "recaps"),
        ("stress-test", "Stress test", "search"),
        ("generate", "Generate", "search"),
        ("recap-to-prep", "Recap to prep", "recap"),
    ]
    assert codm.prep_action("generate").choices == ["NPC", "Rumor", "Encounter", "Loot"]
    assert codm.prep_action("nope") is None


def test_prep_actions_are_optional():
    assert load(MINIMAL).prep_actions == ()


def test_a_good_prep_action_loads(broken):
    (gossip,) = load(broken(prep_actions=[GOSSIP])).prep_actions
    assert (gossip.id, gossip.lore, gossip.input.required, gossip.choices) == (
        "gossip",
        "search",
        True,
        [],
    )


@pytest.mark.parametrize(
    ("actions", "expected"),
    [
        ({"id": "gossip"}, "'prep_actions' must be a list"),
        ([{**GOSSIP, "template": "tavern"}], "prep action gossip uses template 'tavern'"),
        ([GOSSIP, GOSSIP], "prep action gossip is listed twice"),
        ([{**GOSSIP, "lore": "dreams"}], "prep action gossip: lore: Input should be"),
        ([{k: v for k, v in GOSSIP.items() if k != "input"}], "needs an input exactly when"),
        ([{**GOSSIP, "choices": ["A"]}], "needs choices exactly when its template uses {choice}"),
        ([{**GOSSIP, "lore": "recaps"}], "reads recaps, so it takes no input"),
        ([{**GOSSIP, "input": {"label": ""}}], "prep action gossip: input.label"),
        ([{**GOSSIP, "colour": "red"}], "prep action gossip: colour: Extra inputs"),
    ],
)
def test_a_bad_prep_action_is_refused(broken, actions, expected):
    assert expected in error_of(broken(prep_actions=actions))


def test_a_prep_action_cant_ask_for_the_names_in_use(broken):
    (broken.folder / "templates" / "named.md").write_text("Names in use: {names}\n{input}")
    templates = {"rumor": "templates/rumor.md", "named": "templates/named.md"}
    folder = broken(templates=templates, prep_actions=[{**GOSSIP, "template": "named"}])
    assert "uses {names}, which only a quick button's template gets" in error_of(folder)


# --- {note}, {guide} and {open}: only the edit templates -----------------------------------


def test_only_the_suggest_edit_template_may_use_note(broken):
    (broken.folder / "templates" / "edit.md").write_text("Edit: {note}\n{input}")
    (broken.folder / "templates" / "other.md").write_text("Also {note}")

    rumor = "templates/rumor.md"
    allowed = broken(templates={"rumor": rumor, "suggest-edit": "templates/edit.md"})
    assert load(allowed).template("suggest-edit").slots == {"note", "input"}
    message = error_of(broken(templates={"rumor": "templates/other.md"}))
    assert (
        "template rumor uses {note}, which only the suggest-edit and fill-template templates get"
        in message
    )


@pytest.mark.parametrize("slot", ["guide", "open"])
def test_only_the_fill_template_template_may_use_guide_and_open(broken, slot):
    (broken.folder / "templates" / "fill.md").write_text("{note}\n{guide}\n{open}")
    (broken.folder / "templates" / "edit.md").write_text(f"{{note}} {{{slot}}}")

    rumor = "templates/rumor.md"
    allowed = broken(templates={"rumor": rumor, "fill-template": "templates/fill.md"})
    assert load(allowed).template("fill-template").slots == {"note", "guide", "open"}
    message = error_of(broken(templates={"rumor": rumor, "suggest-edit": "templates/edit.md"}))
    assert (
        f"template suggest-edit uses {{{slot}}}, which only the fill-template template gets"
        in message
    )


def test_the_codm_pack_offers_continue_and_suggest_edit():
    codm = pack.active_pack()

    assert "continue" in codm.templates
    assert codm.template("suggest-edit").slots == {"note", "input"}
    assert codm.template("fill-template").slots == {"note", "guide", "open", "input"}
