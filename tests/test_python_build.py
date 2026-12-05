"""Checks on the Python build itself, for features later phases rely on."""

import sqlite3
import subprocess
import zipfile
from pathlib import Path


def test_sqlite_can_load_extensions():
    """Phase 3 loads sqlite-vec as a SQLite extension. Some Python builds
    (for example the python.org macOS installer) are compiled without
    extension loading; uv's managed Pythons have it."""
    connection = sqlite3.connect(":memory:")
    try:
        connection.enable_load_extension(True)
    finally:
        connection.close()


def test_the_wheel_ships_the_package_data(tmp_path):
    """Non-Python files (prompts, migrations) must be inside the built package,
    or an install from the wheel starts without them."""
    subprocess.run(
        ["uv", "build", "--wheel", "--quiet", "--out-dir", str(tmp_path)],
        cwd=Path(__file__).resolve().parents[1],
        check=True,
    )
    (wheel,) = tmp_path.glob("*.whl")
    archive = zipfile.ZipFile(wheel)
    names = set(archive.namelist())

    assert "loreiq_core/packs/codm/pack.json" in names
    assert "loreiq_core/packs/codm/personas/prep.md" in names
    assert "loreiq_core/packs/codm/lore_types.json" in names
    assert "loreiq_core/packs/codm/vault.json" in names
    assert "loreiq_core/migrations/0001_campaigns_and_lore.sql" in names
    assert "loreiq_core/migrations/0002_ids_never_reused.sql" in names
    assert "loreiq_core/migrations/0003_obsidian_vault.sql" in names
    assert "loreiq_core/migrations/0004_lore_links.sql" in names
    assert "loreiq_core/migrations/0005_search_index.sql" in names
    # The CoDM pack is found through its entry point, so the wheel must declare it.
    (entry_points,) = [name for name in names if name.endswith(".dist-info/entry_points.txt")]
    declared = archive.read(entry_points).decode()
    assert "[loreiq.packs]\ncodm = loreiq_core.packs.codm" in declared
