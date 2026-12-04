"""Checks on the Python build itself, for features later phases rely on."""

import sqlite3


def test_sqlite_can_load_extensions():
    """Phase 3 loads sqlite-vec as a SQLite extension. Some Python builds
    (for example the python.org macOS installer) are compiled without
    extension loading; uv's managed Pythons have it."""
    connection = sqlite3.connect(":memory:")
    try:
        connection.enable_load_extension(True)
    finally:
        connection.close()
