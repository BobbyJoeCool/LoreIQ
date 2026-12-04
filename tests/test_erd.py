"""docs/ERD.mmd must match the schema the migrations build, and docs/ERD.md must
embed exactly that diagram."""

import re
import sqlite3
from pathlib import Path

import pytest

from loreiq_core import db

DOCS = Path(__file__).resolve().parents[1] / "docs"
ENTITY = re.compile(r"^\s{4}(\w+) \{\n(.*?)^\s{4}\}", re.MULTILINE | re.DOTALL)
RELATION = re.compile(r"^\s{4}(\w+) \|\|--o\{ (\w+) :", re.MULTILINE)


@pytest.fixture(scope="module")
def schema(tmp_path_factory) -> dict:
    """Tables, columns and foreign keys of a freshly migrated database."""
    path = tmp_path_factory.mktemp("erd") / "loreiq.db"
    db.migrate(path)
    connection = sqlite3.connect(path)
    try:
        names = [
            name
            for (name,) in connection.execute(
                "SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%'"
            )
        ]
        return {
            name: {
                "columns": [
                    (row[1], row[2]) for row in connection.execute(f"PRAGMA table_info({name})")
                ],
                "parents": {
                    row[2] for row in connection.execute(f"PRAGMA foreign_key_list({name})")
                },
            }
            for name in names
        }
    finally:
        connection.close()


@pytest.fixture(scope="module")
def diagram() -> str:
    return (DOCS / "ERD.mmd").read_text(encoding="utf-8")


def entities(diagram: str) -> dict[str, list[tuple[str, str]]]:
    found = {}
    for name, body in ENTITY.findall(diagram):
        found[name] = [tuple(line.split()[:2])[::-1] for line in body.strip().splitlines()]
    return found


def test_the_diagram_has_every_table_and_no_others(schema, diagram):
    assert set(entities(diagram)) == set(schema)


def test_every_column_is_in_the_diagram_with_its_type(schema, diagram):
    drawn = entities(diagram)

    for table, info in schema.items():
        assert drawn[table] == info["columns"], table


def test_every_foreign_key_is_a_relationship_in_the_diagram(schema, diagram):
    relationships = set(RELATION.findall(diagram))
    expected = {(parent, child) for child, info in schema.items() for parent in info["parents"]}

    assert relationships == expected


def test_erd_md_embeds_erd_mmd_exactly(diagram):
    document = (DOCS / "ERD.md").read_text(encoding="utf-8")
    blocks = re.findall(r"```mermaid\n(.*?)```", document, re.DOTALL)

    assert blocks == [diagram]


def test_erd_md_names_the_current_schema_version():
    document = (DOCS / "ERD.md").read_text(encoding="utf-8")

    assert f"**Schema version {db.load_migrations()[-1].version}**" in document
