"""What the server does for the Obsidian plugin (#108): CORS for Obsidian's origin on
this Mac only, chats marked as Obsidian's, the open note first in the lore
(focus_file), and each source's note path (vault_file)."""

import json
import shutil
import unicodedata

import pytest
from conftest import MAC_LAN_ADDRESS
from test_retrieve import import_into

from fixtures import vault_expected
from loreiq_core.access import OBSIDIAN_ORIGIN

OBSIDIAN = {"origin": OBSIDIAN_ORIGIN}
BORIN = "People/NPCs/Northreach/Borin Ironhand.md"


def new_campaign(client, name="Vellmark") -> int:
    return client.post("/api/campaigns", json={"name": name}).json()["id"]


def events(response) -> list[dict]:
    return [json.loads(line) for line in response.text.splitlines() if line]


def sources(response) -> list[dict]:
    [found] = [e for e in events(response) if e["type"] == "sources"]
    return found["entries"]


@pytest.fixture
def vellmark(client, tmp_path) -> int:
    """The fixture vault imported and embedded; the campaign's id."""
    cid = new_campaign(client)
    import_into(client, cid, shutil.copytree(vault_expected.VAULT, tmp_path / "Vellmark"))
    return cid


# --- CORS ---------------------------------------------------------------------------------


def test_obsidian_on_this_mac_may_make_changes_and_read_the_answer(client):
    response = client.post("/api/campaigns", json={"name": "Vellmark"}, headers=OBSIDIAN)

    assert response.status_code == 201
    assert response.headers["access-control-allow-origin"] == OBSIDIAN_ORIGIN
    assert "Origin" in response.headers["vary"]


def test_obsidian_gets_cors_headers_on_reads_and_errors_too(client):
    assert (
        client.get("/api/health", headers=OBSIDIAN).headers["access-control-allow-origin"]
        == OBSIDIAN_ORIGIN
    )
    missing = client.get("/api/campaigns/999", headers=OBSIDIAN)
    assert missing.status_code == 404
    assert missing.headers["access-control-allow-origin"] == OBSIDIAN_ORIGIN


def test_a_streamed_reply_reaches_obsidian(client):
    cid = new_campaign(client)

    response = client.post(f"/api/campaigns/{cid}/chat", json={"message": "Hi"}, headers=OBSIDIAN)

    assert response.status_code == 200
    assert response.headers["access-control-allow-origin"] == OBSIDIAN_ORIGIN
    assert events(response)[-1]["type"] == "done"


def test_obsidians_preflight_is_answered(client):
    response = client.options(
        "/api/campaigns/1/chat",
        headers={
            **OBSIDIAN,
            "access-control-request-method": "POST",
            "access-control-request-headers": "content-type",
        },
    )

    assert response.status_code == 204
    assert response.headers["access-control-allow-origin"] == OBSIDIAN_ORIGIN
    assert "POST" in response.headers["access-control-allow-methods"]
    assert response.headers["access-control-allow-headers"] == "content-type"
    assert "access-control-allow-private-network" not in response.headers


def test_a_private_network_preflight_is_allowed_for_obsidian(client):
    response = client.options(
        "/api/health",
        headers={
            **OBSIDIAN,
            "access-control-request-method": "GET",
            "access-control-request-private-network": "true",
        },
    )

    assert response.headers["access-control-allow-private-network"] == "true"


@pytest.mark.parametrize("origin", ["http://evil.example", "app://evil.md", "null"])
def test_other_origins_get_no_cors_headers_or_preflight(client, origin):
    read = client.get("/api/health", headers={"origin": origin})
    preflight = client.options(
        "/api/health", headers={"origin": origin, "access-control-request-method": "POST"}
    )
    change = client.post("/api/campaigns", json={"name": "x"}, headers={"origin": origin})

    assert "access-control-allow-origin" not in read.headers
    assert "access-control-allow-origin" not in preflight.headers
    assert change.status_code == 403


def test_the_web_app_gets_no_cors_headers(client):
    response = client.get("/api/health", headers={"origin": "http://127.0.0.1:8000"})

    assert "access-control-allow-origin" not in response.headers


def test_obsidian_on_another_device_is_another_site(make_device):
    device = make_device()

    change = device.post(
        "/api/campaigns",
        json={"name": "x"},
        headers={**OBSIDIAN, "host": f"{MAC_LAN_ADDRESS}:8000"},
    )
    read = device.get("/api/health", headers={**OBSIDIAN, "host": f"{MAC_LAN_ADDRESS}:8000"})

    assert change.status_code == 403
    assert change.json()["detail"]["code"] == "cross_origin"
    assert "access-control-allow-origin" not in read.headers


def test_obsidian_on_this_mac_counts_as_the_mac(client):
    assert client.get("/api/access", headers=OBSIDIAN).json()["device"] == "mac"
    assert client.get("/api/lan", headers=OBSIDIAN).status_code == 200


@pytest.mark.parametrize(
    ("path", "body"),
    [
        ("/api/hailiq-settings", {"paid_replies": "free-first"}),
        ("/api/model-settings/prep", {"alias": "fast"}),
    ],
)
def test_the_plugin_changes_hailiqs_settings_from_this_mac_only(client, make_device, path, body):
    """With Obsidian's origin or none (its requestUrl may send either), and the web app sees it."""
    for headers in (OBSIDIAN, {}):
        assert client.put(path, json=body, headers=headers).status_code == 200
    shown = client.get("/api/model-settings").json()
    assert body.items() <= {**shown["prep"], **shown["hailiq"]}.items()

    device = make_device()
    host = {"host": f"{MAC_LAN_ADDRESS}:8000"}
    for headers in (OBSIDIAN | host, host):
        assert device.put(path, json=body, headers=headers).status_code == 403


def test_the_ui_pages_get_no_cors_headers(client):
    response = client.get("/", headers=OBSIDIAN)

    assert "access-control-allow-origin" not in response.headers


# --- Which app a chat came from ------------------------------------------------------------


def chat_from(client, cid, headers=None, **body):
    response = client.post(
        f"/api/campaigns/{cid}/chat", json={"message": "Hi", **body}, headers=headers or {}
    )
    assert response.status_code == 200, response.text
    return events(response)[0]["id"]


def test_a_chat_started_in_obsidian_is_marked_obsidian(client):
    cid = new_campaign(client)

    chat_id = chat_from(client, cid, OBSIDIAN)

    [listed] = client.get(f"/api/campaigns/{cid}/conversations").json()["conversations"]
    assert listed["client"] == "obsidian"
    assert client.get(f"/api/campaigns/{cid}/conversations/{chat_id}").json()["client"] == (
        "obsidian"
    )


def test_a_chat_started_in_the_web_app_is_marked_web(client):
    cid = new_campaign(client)

    chat_from(client, cid, {"origin": "http://127.0.0.1:8000"})
    chat_from(client, cid)

    chats = client.get(f"/api/campaigns/{cid}/conversations").json()["conversations"]
    assert [c["client"] for c in chats] == ["web", "web"]


def test_a_chat_keeps_the_app_it_started_in(client):
    cid = new_campaign(client)
    chat_id = chat_from(client, cid)

    chat_from(client, cid, OBSIDIAN, conversation_id=chat_id)

    saved = client.get(f"/api/campaigns/{cid}/conversations/{chat_id}").json()
    assert saved["client"] == "web"
    assert len(saved["messages"]) == 4


def test_the_mark_survives_an_export_and_import(client):
    cid = new_campaign(client)
    chat_from(client, cid, OBSIDIAN)
    data = client.get(f"/api/campaigns/{cid}/export").json()
    assert data["chats"][0]["client"] == "obsidian"

    imported = client.post("/api/campaigns/import", json=data).json()["id"]

    [chat_] = client.get(f"/api/campaigns/{imported}/conversations").json()["conversations"]
    assert chat_["client"] == "obsidian"


def test_an_export_from_before_the_mark_imports_as_web(client):
    cid = new_campaign(client)
    chat_from(client, cid)
    data = client.get(f"/api/campaigns/{cid}/export").json()
    del data["chats"][0]["client"]

    imported = client.post("/api/campaigns/import", json=data).json()["id"]

    [chat_] = client.get(f"/api/campaigns/{imported}/conversations").json()["conversations"]
    assert chat_["client"] == "web"


# --- The open note (focus_file) and note paths (vault_file) -------------------------------


def test_the_chat_puts_the_open_note_first(client, vellmark):
    response = client.post(
        f"/api/campaigns/{vellmark}/chat",
        json={"message": "Who guides ships through the shoals?", "focus_file": BORIN},
    )

    first = sources(response)[0]
    assert first["name"] == "Borin Ironhand"
    assert first["reasons"][0] == {"kind": "open", "via": None}
    assert first["vault_file"] == BORIN


def test_a_quick_button_puts_the_open_note_first(client, vellmark):
    response = client.post(f"/api/campaigns/{vellmark}/quick/rumor", json={"focus_file": BORIN})

    assert sources(response)[0]["name"] == "Borin Ironhand"


def test_a_quick_button_started_in_the_chat_puts_the_open_note_first(client, vellmark):
    response = client.post(
        f"/api/campaigns/{vellmark}/chat",
        json={"quick": {"button": "rumor"}, "focus_file": BORIN},
    )

    assert sources(response)[0]["name"] == "Borin Ironhand"


def test_a_prep_action_that_searches_puts_the_open_note_first(client, vellmark):
    response = client.post(
        f"/api/campaigns/{vellmark}/chat",
        json={
            "prep": {"action": "consequences", "input": "The party sank a guild ship."},
            "focus_file": BORIN,
        },
    )

    assert sources(response)[0]["name"] == "Borin Ironhand"


def test_an_unknown_open_note_is_ignored(client, vellmark):
    response = client.post(
        f"/api/campaigns/{vellmark}/chat",
        json={"message": "Who guides ships through the shoals?", "focus_file": "Not/here.md"},
    )

    assert response.status_code == 200
    assert all(r["kind"] != "open" for s in sources(response) for r in s["reasons"])


def test_a_too_long_open_note_path_is_refused(client, vellmark):
    response = client.post(
        f"/api/campaigns/{vellmark}/chat", json={"message": "Hi", "focus_file": "x" * 1025}
    )

    assert response.status_code == 422


def test_saved_replies_and_cards_keep_each_sources_note_path(client, vellmark):
    client.post(f"/api/campaigns/{vellmark}/chat", json={"message": "Tell me about Borin Ironhand"})
    client.post(f"/api/campaigns/{vellmark}/quick/npc", json={"input": "like Borin Ironhand"})

    reply = client.get(f"/api/campaigns/{vellmark}/conversations/latest").json()["messages"][1]
    [card] = client.get(f"/api/campaigns/{vellmark}/live-cards").json()["cards"]
    for saved in (reply["sources"]["entries"], card["sources"]["entries"]):
        borin = next(s for s in saved if s["name"] == "Borin Ironhand")
        assert borin["vault_file"] == BORIN


def test_a_hand_written_entrys_source_has_no_note_path(client):
    cid = new_campaign(client)
    client.post(f"/api/campaigns/{cid}/lore", json={"name": "Harl", "type": "npc", "body": "Eels."})
    assert client.app.state.indexer.settled.wait(30)

    response = client.post(f"/api/campaigns/{cid}/chat", json={"message": "Tell me about Harl"})

    [harl] = sources(response)
    assert harl["vault_file"] is None


@pytest.mark.parametrize("action", ["loose-threads", "recap-to-prep"])
def test_recap_sources_carry_their_notes_vault_path(client, vellmark, action):
    response = client.post(f"/api/campaigns/{vellmark}/chat", json={"prep": {"action": action}})

    found = sources(response)
    assert found
    assert all(s["reasons"] == [{"kind": "recap", "via": None}] for s in found)
    assert all(s["vault_file"] and s["vault_file"].endswith(".md") for s in found)
    saved = client.get(f"/api/campaigns/{vellmark}/conversations/latest").json()["messages"][1]
    paths = [s["vault_file"] for s in found]
    assert [s["vault_file"] for s in saved["sources"]["entries"]] == paths


# --- Which campaign uses this vault (for-vault) ---------------------------------------------


def set_vault(client, cid, folder) -> None:
    response = client.put(f"/api/campaigns/{cid}/vault", json={"path": str(folder)})
    assert response.status_code == 200, response.text
    client.app.state.vault_jobs.wait(cid, timeout=30)


def for_vault(client, path):
    return client.get("/api/campaigns/for-vault", params={"path": str(path)})


@pytest.fixture
def notes(tmp_path):
    """A small vault folder."""
    folder = tmp_path / "Zaonus Vault"
    folder.mkdir()
    (folder / "Borin.md").write_text("A smith.\n")
    return folder


def test_the_campaign_using_a_vault_is_found(client, notes):
    cid = new_campaign(client)
    new_campaign(client, "Other")
    set_vault(client, cid, notes)

    response = for_vault(client, notes)

    assert response.status_code == 200
    assert [(c["id"], c["name"]) for c in response.json()] == [(cid, "Vellmark")]


def test_no_campaign_using_the_vault_is_an_empty_list(client, notes):
    new_campaign(client)

    assert for_vault(client, notes).json() == []


def test_every_campaign_using_the_vault_is_listed_most_recently_opened_first(client, notes):
    first, second = new_campaign(client, "First"), new_campaign(client, "Second")
    set_vault(client, first, notes)
    set_vault(client, second, notes)
    client.post(f"/api/campaigns/{first}/open")

    assert [c["name"] for c in for_vault(client, notes).json()] == ["First", "Second"]


def test_a_trailing_slash_a_link_or_dots_still_match(client, notes, tmp_path):
    cid = new_campaign(client)
    set_vault(client, cid, notes)
    link = tmp_path / "Linked Vault"
    link.symlink_to(notes)

    for spelling in (f"{notes}/", link, notes / "sub" / ".."):
        assert [c["id"] for c in for_vault(client, spelling).json()] == [cid], spelling


def test_a_decomposed_accent_still_matches(client, tmp_path):
    folder = tmp_path / "Café Vault"
    folder.mkdir()
    (folder / "Note.md").write_text("Hi.\n")
    cid = new_campaign(client)
    set_vault(client, cid, folder)

    decomposed = unicodedata.normalize("NFD", str(folder))

    assert [c["id"] for c in for_vault(client, decomposed).json()] == [cid]


def test_a_relative_path_is_refused(client):
    response = for_vault(client, "Zaonus Vault")

    assert response.status_code == 400
    assert response.json()["detail"]["code"] == "vault_path_not_absolute"


def test_an_empty_path_is_refused(client):
    assert for_vault(client, "").status_code == 422


def test_a_phone_cant_ask_which_campaign_uses_a_folder(make_device, notes):
    response = make_device().get(
        "/api/campaigns/for-vault",
        params={"path": str(notes)},
        headers={"host": f"{MAC_LAN_ADDRESS}:8000"},
    )

    assert response.status_code == 403


def test_obsidian_on_this_mac_can_ask(client, notes):
    cid = new_campaign(client)
    set_vault(client, cid, notes)

    response = client.get("/api/campaigns/for-vault", params={"path": str(notes)}, headers=OBSIDIAN)

    assert [c["id"] for c in response.json()] == [cid]
    assert response.headers["access-control-allow-origin"] == OBSIDIAN_ORIGIN
