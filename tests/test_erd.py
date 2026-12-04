"""docs/ERD.mmd must match the schema the migrations build (plus the vector table
the app builds), and docs/ERD.md must embed exactly that diagram."""

import re
from pathlib import Path

import pytest

from loreiq_core import db, search_index

DOCS = Path(__file__).resolve().parents[1] / "docs"
ENTITY = re.compile(r"^\s{4}(\w+) \{\n(.*?)^\s{4}\}", re.MULTILINE | re.DOTALL)
RELATION = re.compile(r"^\s{4}(\w+) \|\|--o\{ (\w+) :", re.MULTILINE)


@pytest.fixture(scope="module")
def schema(tmp_path_factory) -> dict:
    """Tables, columns and foreign keys of a freshly migrated database, with the
    vector table the app creates once it knows the embedding model. Virtual tables
    (FTS5, sqlite-vec) count; the tables they keep their data in don't."""
    path = tmp_path_factory.mktemp("erd") / "loreiq.db"
    db.migrate(path)
    connection = db.connect(path)
    try:
        search_index.reset_vectors(connection, "any-model", 8)
        connection.commit()
        listed = connection.execute(
            "SELECT name, type FROM pragma_table_list WHERE schema = 'main'"
            " AND type IN ('table', 'virtual') AND name NOT LIKE 'sqlite_%'"
        ).fetchall()
        virtual = {name for name, kind in listed if kind == "virtual"}
        names = [
            name for name, _ in listed if not any(name.startswith(f"{owner}_") for owner in virtual)
        ]
        return {
            name: {
                "virtual": name in virtual,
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
        if info["virtual"]:  # their columns have no declared types
            assert [name for name, _ in drawn[table]] == [n for n, _ in info["columns"]], table
        else:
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
