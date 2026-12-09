"""The OpenAPI schema: what it describes, that it doesn't depend on the environment, and writing
it."""

import json
import sqlite3

from loreiq_core import openapi


def test_schema_describes_the_streamed_chat_events():
    spec = json.loads(openapi.schema_json())

    chat = spec["paths"]["/api/campaigns/{campaign_id}/chat"]["post"]
    stream = chat["responses"]["200"]["content"]["application/jsonl"]
    refs = {item["$ref"] for item in stream["itemSchema"]["oneOf"]}
    assert refs == {
        "#/components/schemas/ConversationEvent",
        "#/components/schemas/SourcesEvent",
        "#/components/schemas/TokenEvent",
        "#/components/schemas/DoneEvent",
        "#/components/schemas/ErrorEvent",
    }


def test_schema_describes_the_503_error_and_the_status_report():
    spec = json.loads(openapi.schema_json())

    chat_503 = spec["paths"]["/api/campaigns/{campaign_id}/chat"]["post"]["responses"]["503"]
    assert chat_503["content"]["application/json"]["schema"]["$ref"].endswith("/ErrorResponse")
    assert {"Status", "OllamaStatus", "Health", "ChatRequest"} <= set(spec["components"]["schemas"])


def test_schema_does_not_depend_on_the_environment(monkeypatch):
    before = openapi.schema_json()
    monkeypatch.setenv("LOREIQ_CHAT_MODEL", "something-else")
    monkeypatch.setenv("LOREIQ_PORT", "9999")

    assert openapi.schema_json() == before


def test_main_writes_the_schema_file(tmp_path, capsys):
    path = tmp_path / "api" / "openapi.json"

    openapi.main([str(path)])

    assert path.read_text() == openapi.schema_json()
    assert str(path) in capsys.readouterr().out


def test_generating_the_schema_never_touches_a_database(monkeypatch, tmp_path):
    """The schema is generated during development; it must not create, migrate or
    depend on the developer's real database."""
    data_dir = tmp_path / "data"
    monkeypatch.setenv("LOREIQ_DATA_DIR", str(data_dir))
    data_dir.mkdir()
    newer = sqlite3.connect(data_dir / "loreiq.db")
    newer.execute("PRAGMA user_version = 99")  # a database this checkout couldn't open
    newer.close()

    openapi.schema_json()

    assert sorted(path.name for path in data_dir.iterdir()) == ["loreiq.db"]
