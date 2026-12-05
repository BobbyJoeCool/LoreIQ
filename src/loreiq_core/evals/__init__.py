"""The prompt eval set: fixed requests about the fixture vault, run on a real model.

Each case in evals/cases/*.yaml is a request (a chat message, with any earlier
turns) and the checks a good reply must pass. The runner answers every case the
way the chat does (the same lore search, the same prompt) against the real
Ollama, times each reply, runs the checks and writes a report to evals/reports/.
Comparing two reports shows what a prompt or model change did.

It needs a real model, so it runs on Bob's Mac, never in CI:

    uv run python -m loreiq_core.evals --model gemma3:12b
    uv run python -m loreiq_core.evals --compare evals/reports/A.json evals/reports/B.json
"""
