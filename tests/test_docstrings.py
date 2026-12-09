"""Every module and function in loreiq_core says what it does (#103)."""

import ast
from pathlib import Path

import loreiq_core

PACKAGE = Path(loreiq_core.__file__).parent


def undocumented() -> list[str]:
    """Each module and function in the package without a docstring, as "file:line name"."""
    missing = []
    for path in sorted(PACKAGE.rglob("*.py")):
        tree = ast.parse(path.read_text(encoding="utf-8"))
        where = path.relative_to(PACKAGE).as_posix()
        if ast.get_docstring(tree) is None:
            missing.append(f"{where}: module")
        for node in ast.walk(tree):
            is_function = isinstance(node, (ast.FunctionDef, ast.AsyncFunctionDef))
            if is_function and ast.get_docstring(node) is None:
                missing.append(f"{where}:{node.lineno} {node.name}")
    return missing


def test_every_module_and_function_has_a_docstring():
    assert undocumented() == []
