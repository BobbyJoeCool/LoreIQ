"""Answering the cases: each one the way the chat answers it, timed."""

import hashlib
import statistics
import subprocess
import time
from collections.abc import Callable
from dataclasses import dataclass, field
from datetime import UTC, datetime
from pathlib import Path
from typing import Protocol

from loreiq_core.campaigns import Campaign
from loreiq_core.chat import build_messages, chat_lore
from loreiq_core.db import connect
from loreiq_core.evals.cases import Case
from loreiq_core.evals.checks import CheckResult, run_checks
from loreiq_core.model_settings import ModeConfig, config_from
from loreiq_core.models import ChatModel, EmbedModel, Message, ModelError, is_installed
from loreiq_core.pack import Mode, active_pack
from loreiq_core.prep import Recap, action_lore, action_messages, find_action, recaps
from loreiq_core.quick import prep_quick_messages, quick_lore, quick_messages
from loreiq_core.retrieve import estimate_tokens
from loreiq_core.settings import Settings

WARM_UP = [Message("user", "Reply with the single word: ready.")]


class Model(ChatModel, EmbedModel, Protocol):
    """Ollama's client: it chats and embeds."""


class EvalError(RuntimeError):
    """The run can't start: Ollama is down, or a model isn't installed."""


@dataclass
class RunResult:
    reply: str
    error: str | None
    lore: list[str]
    lore_seconds: float
    first_token_seconds: float | None  # from the request, lore search included
    total_seconds: float
    prompt_tokens: int  # estimated, as the chat estimates them
    checks: list[CheckResult]

    @property
    def passed(self) -> int:
        """How many of the run's checks passed."""
        return sum(check.passed for check in self.checks)


@dataclass
class CaseResult:
    group: str
    id: str
    message: str
    runs: list[RunResult] = field(default_factory=list)


@dataclass
class EvalRun:
    started_at: str
    model: str  # one name, or each mode's: "gemma3:12b (prep), gemma3:4b (live)"
    embed_model: str
    num_ctx: int | str  # likewise, per mode when they differ
    pack: str  # "<id> <version>"
    prompts: str  # fingerprint of the pack's personas and templates
    cases: dict[str, str]  # group to its file's fingerprint
    commit: str
    repeat: int
    warm_up_seconds: float = 0.0
    finished_at: str = ""
    results: list[CaseResult] = field(default_factory=list)


def case_modes(cases: dict[str, list[Case]]) -> list[Mode]:
    """The modes the cases use, in the order they first appear."""
    return list(dict.fromkeys(case.mode for group in cases.values() for case in group))


def mode_configs(settings: Settings, modes: list[Mode]) -> dict[Mode, ModeConfig]:
    """Each mode's model and options, as the app runs them by default: the eval
    set never reads the Settings screen's choices."""
    return {mode: config_from(mode, settings, {}) for mode in modes}


def per_mode(configs: dict[Mode, ModeConfig], value: Callable[[ModeConfig], object]) -> str:
    """One value, or each mode's when they differ."""
    values = {mode: str(value(config)) for mode, config in configs.items()}
    if len(set(values.values())) == 1:
        return next(iter(values.values()))
    return ", ".join(f"{text} ({mode})" for mode, text in values.items())


async def check_models(model: Model, settings: Settings, modes: list[Mode]) -> None:
    """Stop with a clear message when Ollama is down or a model the cases need isn't installed."""
    try:
        installed = await model.list_models()
    except ModelError as error:
        raise EvalError(f"{error} Start Ollama, then run the eval set again.") from error
    chat_models = [config.model for config in mode_configs(settings, modes).values()]
    for name in dict.fromkeys([*chat_models, settings.embed_model]):
        if not is_installed(name, installed):
            raise EvalError(
                f'The model "{name}" isn\'t installed. Install it with: ollama pull {name}'
            )


async def warm_up(model: Model, configs: dict[Mode, ModeConfig]) -> float:
    """Load each mode's model with a tiny request, so no case is charged for
    loading it. The last one loaded is the first one run."""
    started = time.monotonic()
    for config in reversed(list(configs.values())):
        async for _ in model.chat_stream(config.model, WARM_UP, config.options()):
            pass
    return time.monotonic() - started


def picked_recap_named(db_path: Path, campaign_id: int, lore: str, name: str) -> Recap | None:
    """The recap a Recap to prep case reads: the one named, or the latest."""
    if lore != "recap":
        return None
    connection = connect(db_path)
    try:
        found = recaps(connection, campaign_id)
    finally:
        connection.close()
    match = (
        next((r for r in found if r.name == name), None) if name else found[-1] if found else None
    )
    if match is None:
        raise ValueError(f"the test vault has no recap {name!r}" if name else "no recaps")
    return match


async def run_case(
    case: Case, campaign: Campaign, db_path: Path, model: Model, settings: Settings
) -> RunResult:
    """Answer one case exactly as the app would (chat, quick button or Prep action), timing it, then
    check the reply."""
    config = config_from(case.mode, settings, {})
    started = time.monotonic()
    if case.action:
        # A Prep action starting a chat, checked and answered as the chat does it.
        pack = active_pack()
        start = case.start()
        action = find_action(pack, start)
        recap = picked_recap_named(db_path, campaign.id, action.lore, case.recap)
        retrieval = await action_lore(
            db_path, pack, action, campaign, start, recap, model, settings, config.num_ctx
        )
        lore_seconds = time.monotonic() - started
        _, messages = action_messages(pack, action, campaign, start, retrieval, config.num_ctx)
    elif case.button:
        # A quick button: on the Live screen, or starting a chat (Prep).
        pack = active_pack()
        button = pack.quick_button(case.button)
        assert button is not None  # checked when the case loaded
        retrieval = await quick_lore(
            db_path, pack, button, campaign, case.input, model, settings, config.num_ctx, case.mode
        )
        lore_seconds = time.monotonic() - started
        if case.mode == "prep":
            _, messages = prep_quick_messages(
                pack, button, campaign, case.input, retrieval, config.num_ctx
            )
        else:
            messages = quick_messages(pack, button, campaign, case.input, retrieval)
    else:
        history = case.conversation()
        retrieval = await chat_lore(db_path, campaign, history, model, settings, config.num_ctx)
        lore_seconds = time.monotonic() - started
        messages = build_messages(history, campaign, retrieval, config.num_ctx)
    pieces: list[str] = []
    first: float | None = None
    error: str | None = None
    try:
        async for piece in model.chat_stream(config.model, messages, config.options()):
            if first is None:
                first = time.monotonic() - started
            pieces.append(piece)
    except ModelError as failure:
        error = str(failure)
    reply = "".join(pieces)
    checks = run_checks(reply, case.checks)
    if error is not None:
        checks.insert(0, CheckResult("reply", False, f"stopped: {error}"))
    return RunResult(
        reply=reply,
        error=error,
        lore=[entry.name for entry in retrieval.entries],
        lore_seconds=round(lore_seconds, 2),
        first_token_seconds=None if first is None else round(first, 2),
        total_seconds=round(time.monotonic() - started, 2),
        prompt_tokens=sum(estimate_tokens(m.content) for m in messages),
        checks=checks,
    )


async def run_cases(
    cases: dict[str, list[Case]],
    campaign: Campaign,
    db_path: Path,
    model: Model,
    settings: Settings,
    run: EvalRun,
    progress: Callable[[str], None] = lambda _: None,
) -> EvalRun:
    """Warm the models up, then run every case the given number of times, reporting progress."""
    configs = mode_configs(settings, case_modes(cases))
    run.warm_up_seconds = round(await warm_up(model, configs), 2)
    total = sum(len(group) for group in cases.values()) * run.repeat
    done = 0
    for group, group_cases in cases.items():
        for case in group_cases:
            result = CaseResult(group, case.id, case.asked())
            for _ in range(run.repeat):
                outcome = await run_case(case, campaign, db_path, model, settings)
                result.runs.append(outcome)
                done += 1
                progress(
                    f"[{done}/{total}] {case.id}: {outcome.passed}/{len(outcome.checks)} checks,"
                    f" {outcome.total_seconds:.1f} s"
                )
            run.results.append(result)
    run.finished_at = now()
    return run


def new_run(
    settings: Settings, cases_dir: Path, cases: dict[str, list[Case]], repeat: int
) -> EvalRun:
    """A new run's record: models, context window, pack, digests of the prompts and cases, and the
    commit."""
    pack = active_pack()
    configs = mode_configs(settings, case_modes(cases))
    num_ctx = per_mode(configs, lambda config: config.num_ctx)
    texts = [*pack.personas.values(), *(t.text for t in pack.templates.values())]
    return EvalRun(
        started_at=now(),
        model=per_mode(configs, lambda config: config.model),
        embed_model=settings.embed_model,
        num_ctx=int(num_ctx) if num_ctx.isdigit() else num_ctx,
        pack=f"{pack.id} {pack.version}",
        prompts=digest("\n\0".join(texts).encode()),
        cases={g: digest((cases_dir / f"{g}.yaml").read_bytes()) for g in cases},
        commit=commit(cases_dir),
        repeat=repeat,
    )


def digest(data: bytes) -> str:
    """A short SHA-256 digest, to tell whether prompts or cases changed between runs."""
    return hashlib.sha256(data).hexdigest()[:12]


def commit(folder: Path) -> str:
    """The checked-out commit, "+dirty" when files have changed since it."""
    try:
        head = git(folder, "rev-parse", "--short", "HEAD")
        dirty = git(folder, "status", "--porcelain", "--untracked-files=no")
    except (OSError, subprocess.CalledProcessError):
        return "unknown"
    return head + ("+dirty" if dirty else "")


def git(folder: Path, *args: str) -> str:
    """Run a git command in the folder and return its output."""
    done = subprocess.run(
        ["git", "-C", str(folder), *args], capture_output=True, text=True, check=True
    )
    return done.stdout.strip()


def now() -> str:
    """The current UTC time, to the second."""
    return datetime.now(UTC).isoformat(timespec="seconds")


def median(values: list[float]) -> float | None:
    """The median of the values, rounded to hundredths, or None for none."""
    return round(statistics.median(values), 2) if values else None
