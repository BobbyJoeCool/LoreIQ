"""Reports: a Markdown file to read and a JSON file to compare, side by side in
evals/reports/. Comparing reads only the JSON."""

import json
import re
from dataclasses import asdict
from datetime import datetime
from pathlib import Path
from typing import Any

from loreiq_core.evals.runner import EvalRun, median

PASS, FAIL = "✅", "❌"


def save(run: EvalRun, folder: Path) -> tuple[Path, Path]:
    """Write the run's Markdown and JSON reports; returns their paths."""
    folder.mkdir(parents=True, exist_ok=True)
    started = datetime.fromisoformat(run.started_at)
    stem = f"{started:%Y-%m-%d-%H%M%S}-{re.sub(r'[^A-Za-z0-9._]+', '-', run.model).strip('-')}"
    data = asdict(run)
    markdown = folder / f"{stem}.md"
    markdown.write_text(render(data), encoding="utf-8")
    raw = folder / f"{stem}.json"
    raw.write_text(json.dumps(data, indent=2, ensure_ascii=False) + "\n", encoding="utf-8")
    return markdown, raw


# --- Totals, from the JSON form ---------------------------------------------------


def checks_passed(case: dict[str, Any]) -> tuple[int, int]:
    """A case's passed checks and all its checks, across its runs."""
    passed = sum(c["passed"] for run in case["runs"] for c in run["checks"])
    return passed, sum(len(run["checks"]) for run in case["runs"])


def first_tokens(case: dict[str, Any]) -> list[float]:
    """A case's time to first token in each run that got one."""
    return [r["first_token_seconds"] for r in case["runs"] if r["first_token_seconds"] is not None]


def totals(case: dict[str, Any]) -> list[float]:
    """A case's total time in each run."""
    return [r["total_seconds"] for r in case["runs"]]


def run_totals(data: dict[str, Any]) -> dict[str, Any]:
    """A run's passed and total checks, and its median first-token and total times."""
    cases = data["results"]
    passed = sum(checks_passed(c)[0] for c in cases)
    count = sum(checks_passed(c)[1] for c in cases)
    return {
        "passed": passed,
        "count": count,
        "first_token": median([t for c in cases for t in first_tokens(c)]),
        "total": median([t for c in cases for t in totals(c)]),
    }


def seconds(value: float | None) -> str:
    """A time for the report, or a dash when there is none."""
    return "—" if value is None else f"{value:.1f} s"


def score(passed: int, count: int) -> str:
    """Checks passed as "n/m (p%)"."""
    return f"{passed}/{count}" + (f" ({round(100 * passed / count)}%)" if count else "")


def quoted(text: str) -> list[str]:
    """The reply as a block quote, so its own headings can't break the report's."""
    return [f"> {line}" if line.strip() else ">" for line in text.splitlines()]


def cell(text: str) -> str:
    """Text made safe for a Markdown table cell."""
    return text.replace("|", "\\|").replace("\n", " ")


# --- The Markdown report ------------------------------------------------------------


def render(data: dict[str, Any]) -> str:
    """A run as a Markdown report: its settings, totals, each case's checks and times, and every
    reply."""
    overall = run_totals(data)
    groups = ", ".join(f"{g} ({h})" for g, h in data["cases"].items())
    lines = [
        f"# Eval run: {data['model']}, {data['started_at']}",
        "",
        "| Setting | Value |",
        "| --- | --- |",
        f"| Model | {data['model']} |",
        f"| Embedding model | {data['embed_model']} |",
        f"| Context window | {data['num_ctx']} tokens |",
        f"| Pack | {data['pack']} (prompts {data['prompts']}) |",
        f"| Cases | {groups} |",
        f"| Commit | {data['commit']} |",
        f"| Runs per case | {data['repeat']} |",
        f"| Model load (warm-up) | {seconds(data['warm_up_seconds'])} |",
        f"| Checks passed | {score(overall['passed'], overall['count'])} |",
        f"| Median first token | {seconds(overall['first_token'])} |",
        f"| Median total | {seconds(overall['total'])} |",
        "",
        "First token counts from the request, lore search included: the DM's wait.",
        "",
        "## Summary",
        "",
        "| Case | Checks | First token | Total | Failed |",
        "| --- | --- | --- | --- | --- |",
    ]
    for case in data["results"]:
        failed = sorted(
            {c["name"] for run in case["runs"] for c in run["checks"] if not c["passed"]}
        )
        lines.append(
            f"| [{case['id']}](#{case['id']}) | {score(*checks_passed(case))}"
            f" | {seconds(median(first_tokens(case)))} | {seconds(median(totals(case)))}"
            f" | {', '.join(failed) or '—'} |"
        )
    lines += ["", "## Cases"]
    for case in data["results"]:
        lines += ["", f"### {case['id']}", "", f"**Asked:** {case['message']}"]
        for number, run in enumerate(case["runs"], start=1):
            heading = f"#### Run {number}" if len(case["runs"]) > 1 else "#### Reply"
            lore = ", ".join(run["lore"]) or "none"
            lines += [
                "",
                f"{heading}: {seconds(run['first_token_seconds'])} to first token,"
                f" {seconds(run['total_seconds'])} total,"
                f" about {run['prompt_tokens']:,} prompt tokens",
                "",
                f"**Lore found** (search {seconds(run['lore_seconds'])}): {lore}",
                "",
                *quoted(run["reply"] or "(no reply)"),
                "",
                *[
                    f"- {PASS if c['passed'] else FAIL} {c['name']}: {c['detail']}"
                    for c in run["checks"]
                ],
            ]
    return "\n".join(lines) + "\n"


# --- Comparing two runs ---------------------------------------------------------------


def load(path: Path) -> dict[str, Any]:
    """A saved run. A Markdown report's path finds the JSON beside it."""
    if path.suffix == ".md":
        path = path.with_suffix(".json")
    try:
        data = json.loads(path.read_text(encoding="utf-8"))
    except FileNotFoundError:
        raise ValueError(f"no report at {path}") from None
    except json.JSONDecodeError as error:
        raise ValueError(f"{path} isn't a saved run ({error})") from None
    if not isinstance(data, dict) or "results" not in data:
        raise ValueError(f"{path} isn't a saved run")
    return data


def compare(a: dict[str, Any], b: dict[str, Any], a_file: str = "", b_file: str = "") -> str:
    """A Markdown table of what changed between two runs, case by case. Columns are
    headed A and B; the files they came from are listed above."""
    a_name, b_name = "A", "B"

    def setting(label: str, a_value: str, b_value: str) -> str:
        """A settings row of the comparison, marked when the two runs differ."""
        changed = " (changed)" if a_value != b_value else ""
        return f"| {label} | {cell(a_value)} | {cell(b_value)}{changed} |"

    def groups(data: dict[str, Any]) -> str:
        """A run's case groups with their file digests."""
        return ", ".join(f"{g} ({h})" for g, h in data["cases"].items())

    ta, tb = run_totals(a), run_totals(b)
    lines = [
        "# Eval runs compared",
        "",
        f"- **A:** {a_file or a['started_at']}",
        f"- **B:** {b_file or b['started_at']}",
        "",
        f"| | {a_name} | {b_name} |",
        "| --- | --- | --- |",
        f"| Started | {a['started_at']} | {b['started_at']} |",
        setting("Model", a["model"], b["model"]),
        setting("Embedding model", a["embed_model"], b["embed_model"]),
        setting("Context window", str(a["num_ctx"]), str(b["num_ctx"])),
        setting("Pack", a["pack"], b["pack"]),
        setting("Prompts", a["prompts"], b["prompts"]),
        setting("Cases", groups(a), groups(b)),
        setting("Commit", a["commit"], b["commit"]),
        setting("Runs per case", str(a["repeat"]), str(b["repeat"])),
        f"| Checks passed | {score(ta['passed'], ta['count'])}"
        f" | {score(tb['passed'], tb['count'])} |",
        f"| Median first token | {seconds(ta['first_token'])} | {seconds(tb['first_token'])} |",
        f"| Median total | {seconds(ta['total'])} | {seconds(tb['total'])} |",
        "",
        f"| Case | Checks {a_name} | Checks {b_name} | First token {a_name} | First token {b_name}"
        f" | Total {a_name} | Total {b_name} |",
        "| --- | --- | --- | --- | --- | --- | --- |",
    ]
    a_cases = {c["id"]: c for c in a["results"]}
    b_cases = {c["id"]: c for c in b["results"]}
    for case_id in [*a_cases, *(i for i in b_cases if i not in a_cases)]:
        row = [case_id]
        for side in ("checks", "first", "total"):
            for cases in (a_cases, b_cases):
                case = cases.get(case_id)
                if case is None:
                    row.append("—")
                elif side == "checks":
                    row.append(score(*checks_passed(case)))
                elif side == "first":
                    row.append(seconds(median(first_tokens(case))))
                else:
                    row.append(seconds(median(totals(case))))
        lines.append("| " + " | ".join(row) + " |")
    return "\n".join(lines) + "\n"
