"""Starts LoreIQ for the Ollama on/off E2E tests (web/e2e/*.ollama.spec.ts).

Exactly `loreiq`, except that Start and Stop act on a fake Ollama: an `ollama`
on PATH runs fake_ollama_serve.py (which answers like `ollama serve`), the usual
install places are ignored so a real Ollama is never started, and LoreIQ treats
the machine as macOS, since CI runs on Linux and Start is macOS only (D156).

  uv run python ../tests/e2e_ollama_control.py
"""

import os
import stat
import sys
import tempfile
from pathlib import Path

from loreiq_core import ollama_control
from loreiq_core.__main__ import main

SERVE = Path(__file__).with_name("fake_ollama_serve.py")


def install_fake_ollama() -> None:
    folder = Path(tempfile.mkdtemp(prefix="loreiq-e2e-ollama-"))
    script = folder / "ollama"
    script.write_text(f'#!/bin/sh\nexec "{sys.executable}" "{SERVE}" "$@"\n')
    script.chmod(script.stat().st_mode | stat.S_IXUSR | stat.S_IXGRP | stat.S_IXOTH)
    os.environ["PATH"] = f"{folder}{os.pathsep}{os.environ.get('PATH', '')}"
    ollama_control.CANDIDATES = ()
    ollama_control.this_platform = lambda: "darwin"


if __name__ == "__main__":
    install_fake_ollama()
    main([])
