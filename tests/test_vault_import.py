"""The vault API and its background import, against a copy of the fixture vault."""

import os
import shutil
from pathlib import Path

import pytest

from fixtures import vault_expected
from loreiq_core import vault_import
from loreiq_core.db import connect
from loreiq_core.vault_import import ImportJob, ImportJobs, Stopped

REMOTE = ("192.168.1.20", 50000)


@pytest.fixture
def vellmark(tmp_path) -> Path:
    """A copy of the fixture vault that a test may change."""
    return Path(shutil.copytree(vault_expected.VAULT, tmp_path / "Vellmark"))


@pytest.fixture
def cid(client) -> int:
    return client.post("/api/campaigns", json={"name": "Vellmark"}).json()["id"]


def vault_url(campaign_id) -> str:
    return f"/api/campaigns/{campaign_id}/vault"


def lore(client, campaign_id) -> list[dict]:
    return client.get(f"/api/campaigns/{campaign_id}/lore").json()


def by_file(client, campaign_id) -> dict[str, dict]:
    return {e["vault_file"]: e for e in lore(client, campaign_id) if e["source"] == "vault"}


def finish(client, campaign_id) -> dict:
    """Wait for the campaign's import to end, and return the vault status."""
    client.app.state.vault_jobs.wait(campaign_id, timeout=30)
    status = client.get(vault_url(campaign_id)).json()
    assert status["progress"]["state"] != "running"
    return status


def set_vault(client, campaign_id, path, **body) -> dict:
    response = client.put(vault_url(campaign_id), json={"path": str(path), **body})
    assert response.status_code == 200, response.text
    return finish(client, campaign_id)


def rescan(client, campaign_id) -> dict:
    response = client.post(f"{vault_url(campaign_id)}/import")
    assert response.status_code == 202, response.text
    return finish(client, campaign_id)


# --- A first import -----------------------------------------------------------------


def test_a_new_campaign_has_no_vault(client, cid):
    assert client.get(vault_url(cid)).json() == {
        "path": None,
        "excludes": [],
        "entry_count": 0,
        "last_import": None,
        "progress": None,
        "can_change": True,
        "search": {"chunks": 0, "embedded": 0, "state": "ready", "problem": None},
    }


def test_setting_the_vault_imports_every_note_with_its_type(client, cid, vellmark):
    status = set_vault(client, cid, vellmark)

    entries = by_file(client, cid)
    assert {path: (e["type"], e["dm_only"]) for path, e in entries.items()} == {
        path: expected for path, expected in vault_expected.NOTES.items()
    }
    assert status["path"] == str(vellmark.resolve())
    assert status["entry_count"] == len(vault_expected.NOTES)
    progress = status["progress"]
    assert progress["state"] == "done"
    assert progress["total"] == progress["read"] == progress["added"] == len(vault_expected.NOTES)
    assert (progress["updated"], progress["unchanged"], progress["removed"]) == (0, 0, 0)
    assert progress["waiting"] == ["People/NPCs/Northreach/Hollis Crane.md"]
    assert progress["error"] is None


def test_the_summary_is_saved_on_the_campaign(client, cid, vellmark):
    status = set_vault(client, cid, vellmark)

    summary = status["last_import"]
    assert summary["notes"] == len(vault_expected.NOTES)
    assert summary["skipped"] == len(status["progress"]["skipped"])
    assert summary["warnings"] == len({w["path"] for w in status["progress"]["warnings"]})
    assert summary["finished_at"] >= status["progress"]["started_at"]


def test_skipped_files_are_listed_with_reasons(client, cid, vellmark):
    status = set_vault(client, cid, vellmark)

    skipped = {item["path"]: item["reason"] for item in status["progress"]["skipped"]}
    assert skipped["Templates/"] == "skipped folder"
    assert skipped[".obsidian/"] == "hidden folder"
    assert skipped["Archive.zip"] == "not a Markdown note"


def test_an_entry_holds_the_note_as_written(client, cid, vellmark):
    set_vault(client, cid, vellmark)
    summary = by_file(client, cid)["People/NPCs/Northreach/Borin Ironhand.md"]

    entry = client.get(f"/api/campaigns/{cid}/lore/{summary['id']}").json()

    assert entry["name"] == "Borin Ironhand"
    assert entry["source"] == "vault"
    assert entry["tags"] == ["NPC"]  # kept as written (D68)
    assert entry["fields"][:3] == [
        {"key": "Race", "value": "Dwarf"},
        {"key": "Gender", "value": "Male"},
        {"key": "Occupation", "value": "Blacksmith"},
    ]
    assert entry["body"].lstrip("\n").startswith("> [!infobox|right wikipedia]+")
    assert entry["file_modified_at"].endswith("Z")
    assert summary["excerpt"] == "Who He Is"  # the infobox isn't the preview


def test_frontmatter_aliases_become_aliases(client, cid, vellmark):
    set_vault(client, cid, vellmark)

    kestrel = by_file(client, cid)["People/Player Characters/Kestrel Ashdown.md"]

    assert kestrel["aliases"] == ["Kes"]
    assert kestrel["type"] == "pc"


def test_a_note_with_broken_frontmatter_is_imported_with_a_warning(client, cid, vellmark):
    (vellmark / "Locations" / "Broken.md").write_text("---\ntags: [unclosed\n---\nA place.\n")

    status = set_vault(client, cid, vellmark)

    assert "Locations/Broken.md" in by_file(client, cid)
    assert [w["path"] for w in status["progress"]["warnings"]] == ["Locations/Broken.md"]
    assert status["last_import"]["warnings"] == 1


def test_a_manual_entry_with_a_vault_notes_name_is_flagged(client, cid, vellmark):
    set_vault(client, cid, vellmark)

    manual = client.post(
        f"/api/campaigns/{cid}/lore", json={"type": "npc", "name": "borin ironhand"}
    ).json()

    assert manual["also_in_vault"] is True


# --- Importing again ---------------------------------------------------------------------


def test_a_rescan_skips_unchanged_notes_and_keeps_ids(client, cid, vellmark):
    set_vault(client, cid, vellmark)
    ids = {path: e["id"] for path, e in by_file(client, cid).items()}

    status = rescan(client, cid)

    assert status["progress"]["unchanged"] == len(vault_expected.NOTES)
    assert status["progress"]["added"] == status["progress"]["updated"] == 0
    assert {path: e["id"] for path, e in by_file(client, cid).items()} == ids


def test_a_changed_note_is_updated_in_place(client, cid, vellmark):
    set_vault(client, cid, vellmark)
    before = by_file(client, cid)["Locations/Southmarch.md"]
    (vellmark / "Locations" / "Southmarch.md").write_text("---\ntags: secret\n---\nRewritten.\n")

    status = rescan(client, cid)

    after = by_file(client, cid)["Locations/Southmarch.md"]
    assert status["progress"]["updated"] == 1
    assert after["id"] == before["id"]
    assert after["excerpt"] == "Rewritten."
    assert after["dm_only"] is True  # reclassified: tagged secret
    assert after["tags"] == ["secret"]


def test_a_deleted_note_loses_its_entry_and_unused_tags(client, cid, vellmark):
    set_vault(client, cid, vellmark)
    (vellmark / "Locations" / "The Rusty Anchor.md").unlink()  # the only `shop` tag

    status = rescan(client, cid)

    assert status["progress"]["removed"] == 1
    assert "Locations/The Rusty Anchor.md" not in by_file(client, cid)
    tags = {t["name"] for t in client.get(f"/api/campaigns/{cid}/tags").json()}
    assert "shop" not in tags
    assert "NPC" in tags


def test_a_note_waiting_on_icloud_keeps_its_entry(client, cid, vellmark):
    set_vault(client, cid, vellmark)
    note = vellmark / "Locations" / "Southmarch.md"
    note.rename(note.with_name(".Southmarch.md.icloud"))

    status = rescan(client, cid)

    assert "Locations/Southmarch.md" in by_file(client, cid)
    assert "Locations/Southmarch.md" in status["progress"]["waiting"]
    assert status["progress"]["removed"] == 0


def test_a_note_that_cant_be_read_keeps_its_entry(client, cid, vellmark, monkeypatch):
    set_vault(client, cid, vellmark)
    (vellmark / "Locations" / "Southmarch.md").write_text("Changed, but unreadable.\n")
    real = vault_import.read_note

    def failing(root, path, rules):
        if path == "Locations/Southmarch.md":
            raise PermissionError(13, "Permission denied")
        return real(root, path, rules)

    monkeypatch.setattr(vault_import, "read_note", failing)
    status = rescan(client, cid)

    assert status["progress"]["state"] == "done"
    assert status["progress"]["warnings"] == [
        {"path": "Locations/Southmarch.md", "message": "couldn't be read: Permission denied"}
    ]
    assert "Locations/Southmarch.md" in by_file(client, cid)


@pytest.fixture
def locked(vellmark):
    """Locations/ can't be listed (permissions), as after a sync or permissions problem."""
    if os.geteuid() == 0:
        pytest.skip("root can list any folder")
    folder = vellmark / "Locations"
    yield folder
    folder.chmod(0o755)


def test_a_folder_that_cant_be_listed_keeps_its_entries(client, cid, vellmark, locked):
    set_vault(client, cid, vellmark)
    locked.chmod(0o000)

    status = rescan(client, cid)

    assert status["progress"]["state"] == "done"
    assert status["progress"]["removed"] == 0
    assert len(by_file(client, cid)) == len(vault_expected.NOTES)
    assert status["progress"]["warnings"] == [
        {"path": "Locations/", "message": "couldn't be listed; its entries were kept"}
    ]
    assert status["last_import"]["warnings"] == 1


def test_a_vault_folder_that_disappeared_fails_without_deleting(client, cid, vellmark):
    set_vault(client, cid, vellmark)
    shutil.rmtree(vellmark)

    status = rescan(client, cid)

    assert status["progress"]["state"] == "failed"
    assert "isn't there" in status["progress"]["error"]
    assert len(by_file(client, cid)) == len(vault_expected.NOTES)
    assert status["last_import"]["notes"] == len(vault_expected.NOTES)  # the last good one


def test_a_vault_macos_hides_fails_as_not_allowed_without_deleting(client, cid, tmp_path, no_entry):
    outer = tmp_path / "iCloud"
    vault = shutil.copytree(vault_expected.VAULT, outer / "Vellmark")
    set_vault(client, cid, vault)
    no_entry(outer)

    status = rescan(client, cid)

    assert status["progress"]["state"] == "failed"
    assert "isn't allowed" in status["progress"]["error"]
    assert len(by_file(client, cid)) == len(vault_expected.NOTES)


def test_a_rescan_while_importing_returns_the_running_import(client, cid, vellmark):
    client.put(vault_url(cid), json={"path": str(vellmark)})
    first = client.app.state.vault_jobs.get(cid)

    client.post(f"{vault_url(cid)}/import")

    assert client.app.state.vault_jobs.get(cid) is first or first.state != "running"
    finish(client, cid)


def test_rescan_needs_a_vault(client, cid):
    response = client.post(f"{vault_url(cid)}/import")

    assert response.status_code == 409
    assert response.json()["detail"]["code"] == "vault_not_set"


# --- Excludes -------------------------------------------------------------------------------


def test_a_campaigns_excludes_leave_notes_out(client, cid, vellmark):
    status = set_vault(client, cid, vellmark, excludes=["Stories/*", " Stories/* ", "Magics/"])

    entries = by_file(client, cid)
    assert status["excludes"] == ["Stories/*", "Magics/"]
    assert "Stories/The Smith's Daughter.md" not in entries
    assert "Magics/Tidecalling.md" not in entries
    skipped = {item["path"]: item["reason"] for item in status["progress"]["skipped"]}
    assert skipped["Stories/"] == "excluded for this campaign"  # reported once, as a folder


def test_adding_an_exclude_removes_entries_it_now_covers(client, cid, vellmark):
    set_vault(client, cid, vellmark)

    status = set_vault(client, cid, vellmark, excludes=["Stories/*"])

    assert status["progress"]["removed"] == 1
    assert "Stories/The Smith's Daughter.md" not in by_file(client, cid)


# --- Changing and clearing ------------------------------------------------------------------


def test_setting_the_same_folder_again_keeps_the_entries(client, cid, vellmark):
    set_vault(client, cid, vellmark)
    ids = {e["id"] for e in by_file(client, cid).values()}

    status = set_vault(client, cid, str(vellmark) + "/")

    assert {e["id"] for e in by_file(client, cid).values()} == ids
    assert status["progress"]["unchanged"] == len(vault_expected.NOTES)


def test_a_different_folder_replaces_the_old_vaults_entries(client, cid, vellmark, tmp_path):
    set_vault(client, cid, vellmark)
    other = tmp_path / "Other"
    other.mkdir()
    (other / "Only Note.md").write_text("---\ntags: town\n---\nA town.\n")

    status = set_vault(client, cid, other)

    assert list(by_file(client, cid)) == ["Only Note.md"]
    assert status["entry_count"] == 1
    assert status["last_import"]["notes"] == 1
    tags = {t["name"] for t in client.get(f"/api/campaigns/{cid}/tags").json()}
    assert tags == {"town"}


def test_clearing_the_vault_deletes_only_its_entries(client, cid, vellmark):
    manual = client.post(f"/api/campaigns/{cid}/lore", json={"type": "npc", "name": "Mara"})
    set_vault(client, cid, vellmark)

    response = client.delete(vault_url(cid))

    assert response.status_code == 200
    body = response.json()
    assert body.pop("search")["chunks"] == 1  # Mara's
    assert body == {
        "path": None,
        "excludes": [],
        "entry_count": 0,
        "last_import": None,
        "progress": None,
        "can_change": True,
    }
    assert [e["id"] for e in lore(client, cid)] == [manual.json()["id"]]
    assert client.get(f"/api/campaigns/{cid}/tags").json() == []


def test_two_campaigns_on_one_vault_each_get_their_own_copy(client, cid, vellmark):
    other = client.post("/api/campaigns", json={"name": "Copy"}).json()["id"]
    set_vault(client, cid, vellmark)
    set_vault(client, other, vellmark)

    client.delete(vault_url(cid))

    assert len(by_file(client, other)) == len(vault_expected.NOTES)


def test_deleting_the_campaign_deletes_its_vault_entries(client, cid, vellmark):
    set_vault(client, cid, vellmark)

    client.delete(f"/api/campaigns/{cid}")

    connection = connect(client.app.state.db_path)
    try:
        assert connection.execute("SELECT count(*) FROM lore_entries").fetchone()[0] == 0
    finally:
        connection.close()


# --- Who may set it, and what counts as a vault --------------------------------------------


def test_only_this_mac_may_set_or_clear_the_vault(make_client, vellmark):
    local = make_client()
    cid = local.post("/api/campaigns", json={"name": "Vellmark"}).json()["id"]
    remote = make_client(address=REMOTE)

    for response in (
        remote.put(vault_url(cid), json={"path": str(vellmark)}),
        remote.delete(vault_url(cid)),
    ):
        assert response.status_code == 403
        assert response.json()["detail"]["code"] == "vault_local_only"
    assert remote.get(vault_url(cid)).json()["can_change"] is False


def test_another_device_may_rescan_a_vault_already_set(make_client, vellmark):
    local = make_client()
    cid = local.post("/api/campaigns", json={"name": "Vellmark"}).json()["id"]
    set_vault(local, cid, vellmark)
    remote = make_client(address=REMOTE)

    assert remote.post(f"{vault_url(cid)}/import").status_code == 202
    remote.app.state.vault_jobs.wait(cid, timeout=30)


@pytest.mark.parametrize(
    ("make_path", "code"),
    [
        (lambda tmp: "Documents/Vellmark", "vault_path_not_absolute"),
        (lambda tmp: str(tmp / "nowhere"), "vault_folder_not_found"),
        (lambda tmp: str(tmp / "Vellmark" / "Locations" / "Southmarch.md"), "vault_not_a_folder"),
        (lambda tmp: str(tmp / "Vellmark" / "Images"), "vault_has_no_notes"),
        (lambda tmp: str(tmp / "Vellmark" / ".obsidian"), "vault_has_no_notes"),
    ],
)
def test_a_path_that_isnt_a_vault_is_refused(client, cid, vellmark, tmp_path, make_path, code):
    response = client.put(vault_url(cid), json={"path": make_path(tmp_path)})

    assert response.status_code == 400
    assert response.json()["detail"]["code"] == code
    assert client.get(vault_url(cid)).json()["path"] is None


def shell_escaped(path: Path) -> str:
    """A path as Finder's Copy as Pathname can give it: spaces and tildes escaped."""
    return str(path).replace(" ", "\\ ").replace("~", "\\~")


@pytest.fixture
def icloud_vellmark(tmp_path) -> Path:
    """The fixture vault where Obsidian keeps iCloud vaults: spaces and tildes."""
    folder = tmp_path / "Mobile Documents" / "iCloud~md~obsidian" / "Vellmark"
    return Path(shutil.copytree(vault_expected.VAULT, folder))


def test_a_shell_escaped_path_connects_the_vault(client, cid, icloud_vellmark):
    status = set_vault(client, cid, shell_escaped(icloud_vellmark))

    assert status["path"] == str(icloud_vellmark.resolve())


def test_a_folder_whose_name_holds_a_backslash_is_used_as_typed(client, cid, tmp_path):
    """Both a folder `A\\ B` and `A B` exist: the path as pasted wins."""
    typed = tmp_path / "A\\ B"
    shutil.copytree(vault_expected.VAULT, typed)
    shutil.copytree(vault_expected.VAULT, tmp_path / "A B")

    status = set_vault(client, cid, str(typed))

    assert status["path"] == str(typed.resolve())


def test_a_shell_escaped_path_to_no_folder_is_still_not_found(client, cid, tmp_path):
    response = client.put(
        vault_url(cid), json={"path": shell_escaped(tmp_path / "Mobile Documents" / "Gone")}
    )

    assert response.status_code == 400
    assert response.json()["detail"]["code"] == "vault_folder_not_found"


@pytest.fixture
def no_entry(tmp_path):
    """Lock a folder the way macOS privacy settings or permissions do; unlock it after."""
    if os.geteuid() == 0:
        pytest.skip("root can read any folder")
    locked = []

    def lock(folder: Path) -> Path:
        folder.chmod(0o000)
        locked.append(folder)
        return folder

    yield lock
    for folder in locked:
        folder.chmod(0o755)


def test_a_vault_inside_a_folder_loreiq_cant_open_is_refused_as_not_allowed(
    client, cid, tmp_path, vellmark, no_entry
):
    """macOS can hide a whole folder (iCloud Drive, Documents) from an app it hasn't
    allowed: then LoreIQ can't even see the vault is there."""
    outer = tmp_path / "iCloud"
    outer.mkdir()
    vault = vellmark.rename(outer / "Vellmark")
    no_entry(outer)

    response = client.put(vault_url(cid), json={"path": str(vault)})

    assert response.status_code == 400
    assert response.json()["detail"]["code"] == "vault_not_allowed"
    assert "Privacy & Security" in response.json()["detail"]["message"]


def test_a_vault_loreiq_cant_list_is_refused_as_not_allowed(client, cid, vellmark, no_entry):
    no_entry(vellmark)

    response = client.put(vault_url(cid), json={"path": str(vellmark)})

    assert response.status_code == 400
    assert response.json()["detail"]["code"] == "vault_not_allowed"


def test_a_blank_path_is_a_validation_error(client, cid):
    assert client.put(vault_url(cid), json={"path": "  "}).status_code == 422


def test_a_home_relative_path_is_expanded(client, cid, vellmark, monkeypatch):
    monkeypatch.setenv("HOME", str(vellmark.parent))

    status = set_vault(client, cid, "~/Vellmark")

    assert status["path"] == str(vellmark.resolve())


def test_the_note_search_gives_up_on_a_huge_folder(client, cid, tmp_path, monkeypatch):
    from loreiq_core import vault_api

    folder = tmp_path / "Huge"
    for n in range(5):
        (folder / f"d{n}").mkdir(parents=True)
    (folder / "d4" / "late.md").write_text("Found too late.")
    monkeypatch.setattr(vault_api, "NOTE_SEARCH_LIMIT", 2)

    response = client.put(vault_url(cid), json={"path": str(folder)})

    assert response.json()["detail"]["code"] == "vault_has_no_notes"


@pytest.mark.parametrize("method", ["get", "put", "delete", "post"])
def test_a_missing_campaign_is_a_404(client, vellmark, method):
    url = vault_url(999) + ("/import" if method == "post" else "")
    kwargs = {"json": {"path": str(vellmark)}} if method == "put" else {}

    response = getattr(client, method)(url, **kwargs)

    assert response.status_code == 404
    assert response.json()["detail"]["code"] == "campaign_not_found"


# --- The job stops when the campaign no longer wants it ------------------------------------


@pytest.fixture
def jobs(client) -> ImportJobs:
    return client.app.state.vault_jobs


def run_directly(jobs: ImportJobs, job: ImportJob) -> None:
    connection = connect(jobs.db_path)
    connection.autocommit = True
    try:
        vault_import.import_vault(jobs, job, connection)
    finally:
        connection.close()


def vault_entry_count(jobs: ImportJobs) -> int:
    connection = connect(jobs.db_path)
    try:
        return connection.execute(
            "SELECT count(*) FROM lore_entries WHERE source = 'vault'"
        ).fetchone()[0]
    finally:
        connection.close()


def point_campaign_at(jobs: ImportJobs, campaign_id: int, path: str | None) -> None:
    connection = connect(jobs.db_path)
    try:
        connection.execute("UPDATE campaigns SET vault_path = ? WHERE id = ?", (path, campaign_id))
        connection.commit()
    finally:
        connection.close()


def test_a_job_for_a_vault_the_campaign_left_writes_nothing(jobs, cid, vellmark):
    point_campaign_at(jobs, cid, "/somewhere/else")
    job = ImportJob(cid, str(vellmark), ())
    jobs.jobs[cid] = job

    with pytest.raises(Stopped):
        run_directly(jobs, job)

    assert vault_entry_count(jobs) == 0


def test_a_job_replaced_by_a_newer_one_writes_nothing(jobs, cid, vellmark):
    point_campaign_at(jobs, cid, str(vellmark))
    job = ImportJob(cid, str(vellmark), ())
    jobs.jobs[cid] = ImportJob(cid, str(vellmark), ())  # the newer one

    with pytest.raises(Stopped):
        run_directly(jobs, job)

    assert vault_entry_count(jobs) == 0


def test_a_job_for_a_deleted_campaign_writes_nothing(jobs, client, cid, vellmark):
    job = ImportJob(cid, str(vellmark), ())
    jobs.jobs[cid] = job
    client.delete(f"/api/campaigns/{cid}")

    with pytest.raises(Stopped):
        run_directly(jobs, job)


def test_a_stop_request_ends_the_job_between_notes(jobs, cid, vellmark):
    point_campaign_at(jobs, cid, str(vellmark))
    job = ImportJob(cid, str(vellmark), ())
    jobs.jobs[cid] = job
    job.stop_requested.set()

    with pytest.raises(Stopped):
        run_directly(jobs, job)

    assert vault_entry_count(jobs) == 0


def test_clearing_the_vault_mid_import_stops_the_job(client, cid, vellmark, monkeypatch):
    """The clear lands between two notes: the job stops and no entry survives."""
    real = vault_import.read_note
    cleared = []

    def clear_then_read(root, path, rules):
        if not cleared:
            cleared.append(client.delete(vault_url(cid)).status_code)
        return real(root, path, rules)

    monkeypatch.setattr(vault_import, "read_note", clear_then_read)
    client.put(vault_url(cid), json={"path": str(vellmark)})
    job = client.app.state.vault_jobs.jobs.get(cid) or None
    client.app.state.vault_jobs.wait(cid, timeout=30)

    assert cleared == [200]
    assert job is None or job.state == "stopped"
    assert by_file(client, cid) == {}


def test_an_unexpected_error_fails_the_job_with_a_message(client, cid, vellmark, monkeypatch):
    def broken(root, path, rules):
        raise RuntimeError("boom")

    monkeypatch.setattr(vault_import, "read_note", broken)

    status = set_vault(client, cid, vellmark)

    assert status["progress"]["state"] == "failed"
    assert "server log" in status["progress"]["error"]
    assert status["last_import"] is None


def test_a_vault_that_cant_be_listed_keeps_every_entry(client, cid, vellmark):
    if os.geteuid() == 0:
        pytest.skip("root can list any folder")
    set_vault(client, cid, vellmark)
    vellmark.chmod(0o000)
    try:
        status = rescan(client, cid)
    finally:
        vellmark.chmod(0o755)

    assert status["progress"]["removed"] == 0
    assert len(by_file(client, cid)) == len(vault_expected.NOTES)
    assert status["progress"]["warnings"][0]["path"] == "The vault folder"


def test_a_long_infobox_field_is_imported_and_readable(client, cid, vellmark):
    long_value = "A very long description. " * 40
    (vellmark / "Locations" / "Long.md").write_text(
        f"> [!infobox]\n> **History:** {long_value}\n> **{'K' * 60}:** short\n\nText.\n"
    )
    set_vault(client, cid, vellmark)
    entry_id = by_file(client, cid)["Locations/Long.md"]["id"]

    response = client.get(f"/api/campaigns/{cid}/lore/{entry_id}")

    assert response.status_code == 200
    assert response.json()["fields"] == [
        {"key": "History", "value": long_value.strip()},
        {"key": "K" * 60, "value": "short"},
    ]


def test_a_decomposed_folder_name_is_stored_as_spelled(client, cid, tmp_path):
    decomposed = tmp_path / "Cafe\u0301"
    decomposed.mkdir()
    (decomposed / "Note.md").write_text("A note.\n")

    status = set_vault(client, cid, decomposed)

    assert status["path"] == str(decomposed.resolve())
    assert status["progress"]["state"] == "done"
    assert list(by_file(client, cid)) == ["Note.md"]


def test_the_same_folder_in_another_unicode_form_keeps_its_entries(client, cid, tmp_path):
    decomposed = tmp_path / "Cafe\u0301"
    decomposed.mkdir()
    (decomposed / "Note.md").write_text("A note.\n")
    composed = tmp_path / "Caf\u00e9"
    if not composed.exists():
        pytest.skip("this disk tells Unicode forms apart, so they are different folders")
    set_vault(client, cid, decomposed)
    ids = [e["id"] for e in by_file(client, cid).values()]

    status = set_vault(client, cid, composed)

    assert [e["id"] for e in by_file(client, cid).values()] == ids
    assert status["last_import"] is not None


def test_overlapping_vault_changes_leave_the_newest_folders_import(client, cid, tmp_path):
    """PUT A pauses after saving, just before starting its job; PUT B runs meanwhile.
    Whatever order they finish in, the job left matches the folder the campaign has."""
    import threading

    first, second = tmp_path / "A", tmp_path / "B"
    for folder in (first, second):
        folder.mkdir()
        (folder / f"{folder.name}.md").write_text("A note.\n")
    jobs = client.app.state.vault_jobs
    real_start = jobs.start
    paused, release = threading.Event(), threading.Event()

    def slow_start(campaign_id, vault_path, excludes):
        if vault_path == str(first.resolve()):
            paused.set()
            release.wait(5)
        return real_start(campaign_id, vault_path, excludes)

    jobs.start = slow_start
    put_a = threading.Thread(
        target=client.put, args=(vault_url(cid),), kwargs={"json": {"path": str(first)}}
    )
    put_b = threading.Thread(
        target=client.put, args=(vault_url(cid),), kwargs={"json": {"path": str(second)}}
    )
    put_a.start()
    assert paused.wait(5)
    put_b.start()
    put_b.join(0.5)  # finishes at once without the lock; waits for A with it
    release.set()
    put_a.join(5)
    put_b.join(5)

    jobs.wait(cid, timeout=30)
    status = client.get(vault_url(cid)).json()
    assert status["progress"] is not None, "the job left is for a folder the campaign left"
    assert status["progress"]["state"] == "done"
    assert list(by_file(client, cid)) == [f"{Path(status['path']).name}.md"]


# --- Renamed notes and iCloud (3.6) -----------------------------------------------------


def test_a_renamed_note_keeps_its_entry(client, cid, vellmark):
    set_vault(client, cid, vellmark)
    before = by_file(client, cid)["Locations/Southmarch.md"]
    (vellmark / "Locations" / "Southmarch.md").rename(vellmark / "Locations" / "The Southmarch.md")

    status = rescan(client, cid)

    after = by_file(client, cid)
    assert "Locations/Southmarch.md" not in after
    assert after["Locations/The Southmarch.md"]["id"] == before["id"]
    assert after["Locations/The Southmarch.md"]["name"] == "The Southmarch"
    assert (status["progress"]["added"], status["progress"]["removed"]) == (0, 0)


def test_a_note_moved_to_another_folder_keeps_its_entry(client, cid, vellmark):
    set_vault(client, cid, vellmark)
    before = by_file(client, cid)["Locations/Southmarch.md"]
    (vellmark / "Locations" / "Northreach" / "Southmarch.md").write_bytes(
        (vellmark / "Locations" / "Southmarch.md").read_bytes()
    )
    (vellmark / "Locations" / "Southmarch.md").unlink()

    rescan(client, cid)

    assert by_file(client, cid)["Locations/Northreach/Southmarch.md"]["id"] == before["id"]


def test_a_copied_note_gets_an_entry_of_its_own(client, cid, vellmark):
    set_vault(client, cid, vellmark)
    before = by_file(client, cid)["Locations/Southmarch.md"]
    shutil.copy(vellmark / "Locations" / "Southmarch.md", vellmark / "Locations" / "Copy.md")

    rescan(client, cid)

    after = by_file(client, cid)
    assert after["Locations/Southmarch.md"]["id"] == before["id"]
    assert after["Locations/Copy.md"]["id"] != before["id"]


def test_notes_only_in_icloud_are_counted_and_read(client, cid, vellmark, monkeypatch):
    from loreiq_core import vault

    cloud = vellmark / "Locations" / "Southmarch.md"
    monkeypatch.setattr(vault, "cloud_only", lambda full: full == cloud)

    status = set_vault(client, cid, vellmark)

    assert status["progress"]["downloading"] == 1
    assert "Locations/Southmarch.md" in by_file(client, cid)  # macOS downloads it on read


def test_a_note_icloud_cant_download_keeps_its_entry_and_says_why(
    client, cid, vellmark, monkeypatch
):
    from loreiq_core import vault

    set_vault(client, cid, vellmark)
    cloud = vellmark / "Locations" / "Southmarch.md"
    monkeypatch.setattr(vault, "cloud_only", lambda full: full == cloud)
    real_read = vault_import.read_note

    def offline(root, path, rules):
        if path == "Locations/Southmarch.md":
            raise OSError(5, "Input/output error")
        return real_read(root, path, rules)

    monkeypatch.setattr(vault_import, "read_note", offline)
    (cloud).write_text("Changed while offline.\n")

    status = rescan(client, cid)

    assert {
        "path": "Locations/Southmarch.md",
        "message": "is only in iCloud and couldn't be downloaded; its entry was kept",
    } in status["progress"]["warnings"]
    assert "Locations/Southmarch.md" in by_file(client, cid)
