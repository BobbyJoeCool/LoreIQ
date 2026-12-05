"""uv run python -m loreiq_core.evals: run the eval set, or compare two runs."""

import argparse
import asyncio
import sys
from pathlib import Path

from loreiq_core.evals.campaign import SetupError, prepare
from loreiq_core.evals.cases import CaseError, load_cases
from loreiq_core.evals.report import compare, load, save
from loreiq_core.evals.runner import EvalError, check_models, new_run, run_cases
from loreiq_core.ollama import OllamaClient
from loreiq_core.pack import PackError, activate
from loreiq_core.settings import Settings

REPO = Path(__file__).resolve().parents[3]
EVALS = REPO / "evals"
VAULT = REPO / "tests" / "fixtures" / "vault"


def parser() -> argparse.ArgumentParser:
    defaults = Settings()
    p = argparse.ArgumentParser(
        prog="python -m loreiq_core.evals",
        description="Run the prompt eval set against a real Ollama model, or compare two runs.",
    )
    p.add_argument("--model", default=defaults.chat_model, help="chat model (default: %(default)s)")
    p.add_argument(
        "--cases", nargs="+", metavar="GROUP", help="case files to run, e.g. prep (default: all)"
    )
    p.add_argument("--repeat", type=int, default=1, help="runs per case (default: 1)")
    p.add_argument(
        "--num-ctx",
        type=int,
        default=defaults.num_ctx,
        help="context window, in tokens (default: %(default)s)",
    )
    p.add_argument(
        "--compare", nargs=2, type=Path, metavar=("A", "B"), help="compare two saved runs instead"
    )
    p.add_argument("--evals-dir", type=Path, default=EVALS, help=argparse.SUPPRESS)
    p.add_argument("--vault", type=Path, default=VAULT, help=argparse.SUPPRESS)
    return p


def main(argv: list[str] | None = None) -> int:
    args = parser().parse_args(argv)
    if args.compare:
        try:
            a, b = (load(path) for path in args.compare)
        except ValueError as error:
            return fail(str(error))
        print(compare(a, b, args.compare[0].name, args.compare[1].name), end="")
        return 0
    if args.repeat < 1:
        return fail("--repeat must be 1 or more")
    try:
        return asyncio.run(run(args))
    except (CaseError, EvalError, PackError, SetupError) as error:
        return fail(str(error))


async def run(args: argparse.Namespace) -> int:
    evals: Path = args.evals_dir
    cases = load_cases(evals / "cases", args.cases)
    settings = Settings(chat_model=args.model, num_ctx=args.num_ctx, data_dir=evals / ".cache")
    activate(settings.pack)
    model = OllamaClient(settings.ollama_url, num_ctx=settings.num_ctx)
    try:
        await check_models(model, settings)
        print(f"Preparing the fixture campaign ({settings.embed_model})...", file=sys.stderr)
        db_path, campaign = await prepare(
            settings.data_dir, args.vault, model, settings.embed_model
        )
        eval_run = new_run(settings, evals / "cases", list(cases), args.repeat)
        count = sum(map(len, cases.values()))
        print(f"Running {count} cases on {settings.chat_model}...", file=sys.stderr)
        await run_cases(
            cases,
            campaign,
            db_path,
            model,
            settings,
            eval_run,
            progress=lambda line: print(line, file=sys.stderr),
        )
    finally:
        await model.aclose()
    markdown, _ = save(eval_run, evals / "reports")
    print(markdown)
    return 0


def fail(message: str) -> int:
    print(f"error: {message}", file=sys.stderr)
    return 1


if __name__ == "__main__":
    sys.exit(main())
