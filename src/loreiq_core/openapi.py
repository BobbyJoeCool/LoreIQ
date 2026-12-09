"""Write the API's OpenAPI schema, which the UI's TypeScript types are generated from.

    uv run python -m loreiq_core.openapi [path]

Defaults to web/src/api/openapi.json. CI regenerates it and fails if the
committed copy is out of date.
"""

import json
import sys
from pathlib import Path

from loreiq_core.app import create_app
from loreiq_core.settings import Settings

DEFAULT_PATH = Path("web/src/api/openapi.json")


def schema_json() -> str:
    # Fixed settings, so the schema never depends on the developer's environment.
    """The API's OpenAPI schema as JSON, built with fixed settings so it doesn't depend on the
    environment."""
    spec = create_app(Settings(_env_file=None)).openapi()
    return json.dumps(spec, indent=2, ensure_ascii=False) + "\n"


def main(argv: list[str] | None = None) -> None:
    """Write the schema to the given path (web/src/api/openapi.json by default)."""
    args = sys.argv[1:] if argv is None else argv
    path = Path(args[0]) if args else DEFAULT_PATH
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_text(schema_json(), encoding="utf-8")
    print(f"Wrote {path}")


if __name__ == "__main__":
    main()
