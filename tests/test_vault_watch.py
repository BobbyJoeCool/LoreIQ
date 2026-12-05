"""The vault watcher: real file events on a copy of the fixture vault, re-imported
once the vault is quiet, plus its event filter and its retries."""

import asyncio
import shutil
import time
from pathlib import Path

import pytest
from watchfiles import Change

from fixtures import vault_expected
from loreiq_core import vault_watch
from loreiq_core.vault_watch import VaultWatcher, note_filter

SOUTHMARCH = "Locations/Southmarch.md"


@pytest.fixture
def vellmark(tmp_path) -> Path:
    return Path(shutil.copytree(vault_expected.VAULT, tmp_path / "Vellmark"))


@pytest.fixture
def watching(make_client):
    """An app that watches vaults."""
    return make_client(watch_vaults=True)


def connect(client, vault: Path) -> int:
    cid = client.post("/api/campaigns", json={"name": "Vellmark"}).json()["id"]
    assert client.put(f"/api/campaigns/{cid}/vault", json={"path": str(vault)}).status_code == 200
    client.app.state.vault_jobs.wait(cid, timeout=30)
    return cid


def entries(client, cid) -> dict[str, dict]:
    lore = client.get(f"/api/campaigns/{cid}/lore").json()
    return {e["vault_file"]: e for e in lore if e["source"] == "vault"}


def body(client, cid, path: str) -> str:
    entry = entries(client, cid)[path]
    return client.get(f"/api/campaigns/{cid}/lore/{entry['id']}").json()["body"]


def eventually(check, timeout: float = 15.0):
    """Wait for `check()` to be true: the watcher waits for quiet, then imports."""
    deadline = time.monotonic() + timeout
    while time.monotonic() < deadline:
        if check():
            return
        time.sleep(0.2)
    raise AssertionError("the watcher never caught up")


def count_imports(client) -> list[int]:
    """Record each import the watcher starts from now on."""
    started: list[int] = []
    jobs = client.app.state.vault_jobs
    real_start = jobs.start

    def start(campaign_id, path, excludes):
        started.append(campaign_id)
        return real_start(campaign_id, path, excludes)

    jobs.start = start
    return started


# --- Real file events ------------------------------------------------------------------


def test_a_saved_note_is_imported_again(watching, vellmark):
    cid = connect(watching, vellmark)
    (vellmark / SOUTHMARCH).write_text("The marsh has drained into farmland.\n")

    eventually(lambda: "drained into farmland" in body(watching, cid, SOUTHMARCH))


def test_a_new_note_is_imported(watching, vellmark):
    cid = connect(watching, vellmark)
    (vellmark / "Locations" / "Gullhaven.md").write_text("A fishing town.\n")

    eventually(lambda: "Locations/Gullhaven.md" in entries(watching, cid))


def test_a_renamed_note_keeps_its_entry(watching, vellmark):
    cid = connect(watching, vellmark)
    before = entries(watching, cid)[SOUTHMARCH]["id"]
    (vellmark / SOUTHMARCH).rename(vellmark / "Locations" / "Marshes.md")

    eventually(lambda: "Locations/Marshes.md" in entries(watching, cid))
    assert entries(watching, cid)["Locations/Marshes.md"]["id"] == before
    assert SOUTHMARCH not in entries(watching, cid)


def test_a_deleted_note_loses_its_entry(watching, vellmark):
    cid = connect(watching, vellmark)
    (vellmark / SOUTHMARCH).unlink()

    eventually(lambda: SOUTHMARCH not in entries(watching, cid))


def test_a_deleted_folder_takes_its_notes(watching, vellmark):
    cid = connect(watching, vellmark)
    shutil.rmtree(vellmark / "People" / "NPCs" / "Southmarch")

    eventually(lambda: not any("NPCs/Southmarch/" in path for path in entries(watching, cid)))


def test_a_burst_of_saves_is_imported_once(watching, vellmark):
    cid = connect(watching, vellmark)
    started = count_imports(watching)

    for n in range(5):
        (vellmark / SOUTHMARCH).write_text(f"Draft {n}.\n")
        time.sleep(0.2)

    eventually(lambda: "Draft 4." in body(watching, cid, SOUTHMARCH))
    time.sleep(vault_watch.QUIET_MS / 1000 + 1)  # nothing else is coming
    assert started == [cid]


def test_obsidian_settings_and_images_dont_start_an_import(watching, vellmark):
    connect(watching, vellmark)
    started = count_imports(watching)
    (vellmark / ".obsidian").mkdir(exist_ok=True)

    (vellmark / ".obsidian" / "workspace.json").write_text("{}")
    (vellmark / "Images" / "new.png").write_bytes(b"\x89PNG")

    time.sleep(vault_watch.QUIET_MS / 1000 + 1.5)
    assert started == []


def test_a_disconnected_vault_is_no_longer_watched(watching, vellmark):
    cid = connect(watching, vellmark)
    assert watching.delete(f"/api/campaigns/{cid}/vault").status_code == 200
    started = count_imports(watching)

    (vellmark / SOUTHMARCH).write_text("Edited after disconnecting.\n")

    time.sleep(vault_watch.QUIET_MS / 1000 + 1.5)
    assert started == []
    assert watching.app.state.vault_watcher.watches == {}


def test_a_deleted_campaigns_vault_is_no_longer_watched(watching, vellmark):
    cid = connect(watching, vellmark)

    assert watching.delete(f"/api/campaigns/{cid}").status_code == 204

    eventually(lambda: watching.app.state.vault_watcher.watches == {}, timeout=5)


def test_startup_catches_up_on_changes_made_while_loreiq_was_off(make_client, vellmark):
    first = make_client()  # not watching
    cid = connect(first, vellmark)
    (vellmark / SOUTHMARCH).write_text("Changed while LoreIQ was off.\n")

    second = make_client(watch_vaults=True)

    eventually(lambda: "while LoreIQ was off" in body(second, cid, SOUTHMARCH))


# --- The event filter --------------------------------------------------------------------


@pytest.mark.parametrize(
    ("change", "path", "counts"),
    [
        (Change.modified, "Locations/Southmarch.md", True),
        (Change.added, "People/New.MD", True),
        (Change.deleted, "Locations/Gone.md", True),
        (Change.modified, ".obsidian/workspace.json", False),
        (Change.added, ".trash/Old.md", False),
        (Change.added, "Locations/.Southmarch.md.icloud", False),
        (Change.added, "Locations/.Southmarch.md.sb-1234", False),
        (Change.added, "Images/new.png", False),
        (Change.deleted, "Images/old.png", True),  # might have been a folder
    ],
)
def test_note_filter(tmp_path, change, path, counts):
    assert note_filter(tmp_path)(change, str(tmp_path / path)) is counts


def test_note_filter_counts_a_new_folder(tmp_path):
    (tmp_path / "Factions").mkdir()

    assert note_filter(tmp_path)(Change.added, str(tmp_path / "Factions")) is True


def test_note_filter_works_for_a_vault_inside_a_hidden_folder(tmp_path):
    root = tmp_path / ".vaults" / "Vellmark"

    assert note_filter(root)(Change.modified, str(root / "Note.md")) is True
    assert note_filter(root)(Change.modified, str(tmp_path / "elsewhere.md")) is False


# --- A watch that fails ------------------------------------------------------------------


@pytest.mark.anyio
async def test_a_failed_watch_is_tried_again(make_client, vellmark, monkeypatch):
    client = make_client()
    connect(client, vellmark)
    monkeypatch.setattr(vault_watch, "RETRY_SECONDS", 0.05)
    calls = []
    watching_again = asyncio.Event()

    async def flaky(root, stop_event, **options):
        calls.append(root)
        if len(calls) == 1:
            raise FileNotFoundError("the drive was unplugged")
        watching_again.set()
        yield {(Change.modified, str(root / SOUTHMARCH))}
        await stop_event.wait()

    watcher = VaultWatcher(client.app.state.db_path, client.app.state.vault_jobs, watch=flaky)
    reimported = asyncio.Event()
    loop = asyncio.get_running_loop()
    # reimport runs in a worker thread: hand the news back to the loop.
    watcher.reimport = lambda campaign_id, path: loop.call_soon_threadsafe(reimported.set)
    watcher.loop = loop
    watcher.sync()

    await asyncio.wait_for(reimported.wait(), 5)
    await asyncio.wait_for(watching_again.wait(), 5)
    await watcher.stop()

    assert calls == [vellmark, vellmark]


@pytest.mark.anyio
async def test_a_recovered_watch_imports_what_it_missed(make_client, vellmark, monkeypatch):
    """Notes changed while the watch was down send no events later: import on recovery."""
    client = make_client()
    connect(client, vellmark)
    monkeypatch.setattr(vault_watch, "RETRY_SECONDS", 0.05)
    calls = []
    watching_again = asyncio.Event()

    async def unplugged_once(root, stop_event, **options):
        calls.append(root)
        if len(calls) == 1:
            raise FileNotFoundError("the drive was unplugged")
        watching_again.set()
        await stop_event.wait()  # back, but quiet: no events
        yield set()

    watcher = VaultWatcher(
        client.app.state.db_path, client.app.state.vault_jobs, watch=unplugged_once
    )
    reimported = asyncio.Event()
    loop = asyncio.get_running_loop()
    watcher.reimport = lambda campaign_id, path: loop.call_soon_threadsafe(reimported.set)
    watcher.loop = loop
    watcher.sync()

    await asyncio.wait_for(reimported.wait(), 5)
    await asyncio.wait_for(watching_again.wait(), 5)
    await watcher.stop()

    assert calls == [vellmark, vellmark]


@pytest.mark.anyio
async def test_a_watch_that_never_failed_doesnt_import_without_changes(make_client, vellmark):
    client = make_client()
    connect(client, vellmark)
    started = asyncio.Event()

    async def quiet(root, stop_event, **options):
        started.set()
        await stop_event.wait()
        yield set()

    watcher = VaultWatcher(client.app.state.db_path, client.app.state.vault_jobs, watch=quiet)
    reimports = []
    watcher.reimport = lambda campaign_id, path: reimports.append(campaign_id)
    watcher.loop = asyncio.get_running_loop()
    watcher.sync()

    await asyncio.wait_for(started.wait(), 5)
    await asyncio.sleep(0.1)
    await watcher.stop()

    assert reimports == []
