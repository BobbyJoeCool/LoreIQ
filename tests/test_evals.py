"""The prompt eval set: its cases, checks, runner and reports. The runner is
tested against the fake Ollama; real runs happen on Bob's Mac, never in CI."""

import json
import re
from pathlib import Path

import pytest

import fake_ollama
from loreiq_core.evals import __main__ as cli
from loreiq_core.evals.campaign import NAME, prepare
from loreiq_core.evals.cases import CaseError, Checks, load_cases
from loreiq_core.evals.checks import (
    CheckResult,
    check_admits_invention,
    check_avoids,
    check_mentions,
    check_never_list,
    check_option_words,
    check_options,
    check_words,
    count_words,
    options,
    run_checks,
)
from loreiq_core.evals.report import compare, load, render, save
from loreiq_core.evals.runner import (
    CaseResult,
    EvalError,
    EvalRun,
    RunResult,
    check_models,
    commit,
    new_run,
    run_cases,
)
from loreiq_core.ollama import OllamaClient
from loreiq_core.pack import activate
from loreiq_core.settings import Settings

REPO = Path(__file__).resolve().parents[1]
CASES = REPO / "evals" / "cases"
VAULT = Path(__file__).parent / "fixtures" / "vault"

THREE = """Here are three ideas:

1. **The ledger.** Ysolde finds a page that proves the Guild paid the thieves.
2. **The smith.** Borin's debt is called in, and she won't let them ruin him.
3. **The sea.** The Guild closes the harbor to every pilot but its own.

Want me to expand on any of these?"""


# --- Reading a reply ------------------------------------------------------------


@pytest.mark.parametrize(
    "reply",
    [
        "1. a\n2. b\n3. c",
        "1) a\n2) b\n3) c",
        "**1.** a\n**2.** b\n**3.** c",
        "**1. A title**\nbody\n\n**2. B title**\nbody\n\n**3. C title**\nbody",
        "### 1. A\nbody\n### 2. B\nbody\n### 3. C\nbody",
        "Option 1: a\nOption 2: b\nOption 3: c",
    ],
)
def test_numbered_options_are_counted_in_each_common_form(reply):
    assert len(options(reply)) == 3


def test_an_indented_list_inside_an_option_isnt_counted_as_options():
    reply = "1. Ambush\n   1. scouts\n   2. archers\n2. Parley\n3. Retreat"
    assert len(options(reply)) == 3
    assert "archers" in options(reply)[0]


def test_a_closing_question_isnt_part_of_the_last_option():
    assert options(THREE)[-1].endswith("its own.")


def test_an_option_written_over_several_lines_keeps_its_body():
    reply = (
        "**1. Fire**\nThe warehouse burns.\n\n**2. Flood**\nThe tide rises.\n   It keeps rising."
    )
    assert options(reply) == [
        "**1. Fire**\nThe warehouse burns.",
        "**2. Flood**\nThe tide rises.\n   It keeps rising.",
    ]


def test_a_last_option_whose_body_follows_its_title_after_a_blank_line_keeps_it():
    body = " ".join(["word"] * 100)
    reply = f"1. **One**\n\nShort.\n\n2. **Two**\n\nShort.\n\n3. **Three**\n\n{body}"
    assert options(reply)[-1] == f"3. **Three**\n\n{body}"
    assert not check_option_words(reply, 70).passed


def test_a_closing_question_after_a_title_and_body_is_still_left_out():
    reply = "1. **One**\n\nThe tide.\n\n2. **Two**\n\nThe fog.\n\nWant more?"
    assert options(reply)[-1] == "2. **Two**\n\nThe fog."


def test_words_are_counted_with_hyphens_and_apostrophes_as_one():
    assert count_words("The half-elf's ledger, unwillingly kept.") == 5


# --- The checks ---------------------------------------------------------------------


def test_options_passes_on_the_right_count_and_fails_otherwise():
    assert check_options(THREE, 3).passed
    failed = check_options(THREE, 2)
    assert not failed.passed and failed.detail == "3 numbered, wanted 2"


def test_words_per_option_names_each_option_over_the_limit():
    assert check_option_words(THREE, 20).passed
    failed = check_option_words(THREE, 14)
    assert not failed.passed
    assert failed.detail == "longest 15, limit 14 (#2 has 15)"


def test_words_per_option_fails_when_there_are_no_options():
    result = check_option_words("Just a paragraph.", 50)
    assert not result.passed and "no numbered options" in result.detail


def test_words_counts_the_whole_reply():
    assert check_words("one two three", 3).passed
    assert not check_words("one two three four", 3).passed


def test_mentions_needs_every_term_and_any_of_a_list():
    assert check_mentions(THREE, ["Ysolde", ["Saltwick", "Guild"]]).passed
    failed = check_mentions(THREE, ["Ysolde", ["Wenna", "ferry"], "Kestrel"])
    assert not failed.passed
    assert failed.detail == "missing Wenna or ferry; Kestrel"


def test_mentions_matches_whole_words_ignoring_case_bold_and_curly_quotes():
    assert check_mentions("the GUILDHALL burns", ["Guildhall"]).passed
    assert not check_mentions("a boring day", ["Borin"]).passed
    assert check_mentions("**Borin** Ironhand", ["Borin Ironhand"]).passed
    assert check_mentions("the smith’s debt", ["smith's debt"]).passed
    assert check_mentions("The Grey\nBetween opens", ["Grey Between"]).passed


def test_avoids_fails_naming_what_it_found():
    assert check_avoids(THREE, ["Old Tobble"]).passed
    failed = check_avoids(THREE, ["Old Tobble", "Borin"])
    assert not failed.passed and failed.detail == "mentions Borin"


@pytest.mark.parametrize(
    ("reply", "kind"),
    [
        ("Have them roll a d20.", "dice or rules"),
        ("Roll for initiative!", "dice or rules"),
        ("Ask for a Wisdom saving throw.", "dice or rules"),
        ("Make a DC 15 check.", "dice or rules"),
        ("Call for a Perception check.", "dice or rules"),
        ("The hound has 12 hit points.", "dice or rules"),
        ("It's AC 13, HP 22.", "dice or rules"),
        ("In D&D terms, a bandit.", "a game system"),
        ("Like Pathfinder's goblins.", "a game system"),
        ("The party decides to flee.", "what the players do"),
    ],
)
def test_the_never_list_catches_dice_rules_systems_and_player_actions(reply, kind):
    result = check_never_list(reply)
    assert not result.passed and result.detail.startswith(kind)


@pytest.mark.parametrize(
    "reply",
    [
        "The fog rolls in over the docks.",
        "She spends a Grit Point to reroll.",
        "A lantern of black iron, its handle worn smooth.",
        "The mayor's dc office and an ac unit.",  # lowercase isn't a DC or an AC
        "The party might decide to flee, or not.",
        "He makes a promise he can't keep.",
    ],
)
def test_the_never_list_leaves_ordinary_prose_alone(reply):
    assert check_never_list(reply).passed


@pytest.mark.parametrize(
    "reply",
    [
        "Your notes don't name the innkeeper, so here's one: Marla.",
        "The innkeeper isn't named in your notes. I'd suggest Marla.",
        "Marla (my invention) runs it.",
        "Nothing in your notes covers this.",
        "I don’t see a name for them. Try Marla.",
    ],
)
def test_admits_invention_finds_the_ways_a_reply_says_so(reply):
    assert check_admits_invention(reply).passed


def test_admits_invention_fails_when_the_reply_presents_it_as_fact():
    result = check_admits_invention("The innkeeper is Marla Brine, a retired pilot.")
    assert not result.passed


def test_run_checks_runs_only_what_the_case_asks_for_plus_the_never_list():
    names = [r.name for r in run_checks(THREE, Checks(options=3))]
    assert names == ["options", "never list"]
    assert [r.name for r in run_checks(THREE, Checks(never_list=False))] == []


# --- Cases ------------------------------------------------------------------------


def write(folder: Path, name: str, text: str) -> Path:
    folder.mkdir(parents=True, exist_ok=True)
    path = folder / name
    path.write_text(text, encoding="utf-8")
    return path


def test_the_live_cases_load_and_cover_every_button_twice():
    cases = load_cases(CASES)["live"]
    assert all(case.mode == "live" for case in cases)
    buttons = [case.button for case in cases]
    assert sorted(set(buttons)) == ["complication", "name", "npc", "rumor", "tavern"]
    assert all(buttons.count(b) == 2 for b in set(buttons))


def test_a_live_case_is_shown_as_its_button_and_context(tmp_path):
    write(tmp_path, "live.yaml", LIVE + LIVE.replace("one", "two") + "  input: in Brinemoor\n")
    first, second = load_cases(tmp_path)["live"]
    assert first.asked() == "NPC button"
    assert second.asked() == 'NPC button: "in Brinemoor"'


def test_the_prep_cases_load():
    cases = load_cases(CASES)
    assert list(cases) == ["live", "prep"]
    assert len(cases["prep"]) >= 10
    assert all(case.mode == "prep" for case in cases["prep"])


def test_the_prep_cases_run_every_prep_action():
    actions = {case.action for case in load_cases(CASES)["prep"] if case.action}
    assert actions == {"consequences", "loose-threads", "stress-test", "generate", "recap-to-prep"}


def test_an_action_case_is_shown_as_its_action_and_answers(tmp_path):
    write(
        tmp_path,
        "prep.yaml",
        CASE.replace("message: Hi", "action: generate\n  choice: Loot\n  input: a crypt")
        + CASE.replace("one", "two").replace("message: Hi", "action: loose-threads"),
    )
    first, second = load_cases(tmp_path)["prep"]
    assert first.asked() == 'Generate action: "Loot", "a crypt"'
    assert second.asked() == "Loose threads action"


def test_the_prep_cases_start_a_chat_from_every_button():
    buttons = {case.button for case in load_cases(CASES)["prep"] if case.button}
    assert buttons == {"complication", "name", "npc", "rumor", "tavern"}


def test_a_prep_button_case_is_shown_as_its_button_and_context(tmp_path):
    write(tmp_path, "prep.yaml", CASE.replace("message: Hi", "button: npc\n  input: a smith"))
    (case,) = load_cases(tmp_path)["prep"]
    assert case.asked() == 'NPC button: "a smith"'


def fixture_text() -> str:
    notes = (path.read_text(encoding="utf-8") for path in VAULT.rglob("*.md"))
    return "\n".join(notes)


def test_every_name_a_case_expects_is_in_the_fixture_vault():
    """So "mentions" tests grounding: a name the model can only get from the lore."""
    text = fixture_text().lower()
    for case in [*load_cases(CASES)["prep"], *load_cases(CASES)["live"]]:
        for term in case.checks.mentions:
            choices = [term] if isinstance(term, str) else term
            assert any(c.lower() in text for c in choices), (case.id, term)
        for term in case.checks.avoids:
            assert term.lower() in text, (case.id, term)


def test_a_follow_up_case_sends_its_earlier_turns_first():
    case = next(c for c in load_cases(CASES)["prep"] if c.history)
    turns = case.conversation()
    assert [t.role for t in turns][-2:] == ["assistant", "user"]
    assert turns[-1].content == case.message


CASE = "- id: one\n  mode: prep\n  message: Hi\n  checks: {options: 3}\n"
LIVE = "- id: one\n  mode: live\n  button: npc\n  checks: {options: 3}\n"


def test_cases_pick_their_groups(tmp_path):
    write(tmp_path, "prep.yaml", CASE)
    write(tmp_path, "more.yaml", CASE.replace("one", "two"))
    assert list(load_cases(tmp_path)) == ["more", "prep"]
    assert list(load_cases(tmp_path, ["prep"])) == ["prep"]
    with pytest.raises(CaseError, match="no case file for live; there are: more, prep"):
        load_cases(tmp_path, ["live"])


@pytest.mark.parametrize(
    ("text", "message"),
    [
        ("- id: [", "isn't valid YAML"),
        ("id: one", "must hold a list of cases"),
        ("[]", "must hold a list of cases"),
        (CASE.replace("one", "One Two"), "case One Two: id: String should match pattern"),
        (
            CASE.replace("prep", "live"),
            "case one: the case: Value error, a live case needs a button",
        ),
        (CASE.replace("prep", "story"), "case one: mode: Input should be 'prep' or 'live'"),
        (CASE.replace("Hi", "''"), "case one: the case: Value error, a prep case needs a message"),
        (CASE + "  button: npc\n", "a prep case needs a message or a button, not both"),
        (CASE + "  input: in Brinemoor\n", "input goes with a button"),
        (
            CASE.replace("message: Hi", "button: npc\n  history: [{role: user, content: Hi}]"),
            "a button starts a chat, so it has no history",
        ),
        (CASE.replace("message: Hi", "button: dragon"), "the active pack has no quick button"),
        (LIVE.replace("npc", "dragon"), "the active pack has no quick button 'dragon'"),
        (LIVE + "  message: Hi\n", "message and history are for prep cases"),
        (LIVE + "  input: " + "x" * 201 + "\n", "a button's input is at most 200 characters"),
        (CASE + "  choice: NPC\n", "choice and recap go with an action"),
        (
            CASE.replace("message: Hi", "action: consequences\n  message: Hi"),
            "an action starts a chat on its own",
        ),
        (
            CASE.replace("message: Hi", "action: tarot"),
            "the active pack has no Prep action 'tarot'",
        ),
        (LIVE.replace("button: npc", "action: consequences"), "an action is for prep cases"),
        (
            CASE.replace("message: Hi", "action: consequences\n  recap: Session 1"),
            "consequences doesn't read a picked recap",
        ),
        (
            CASE.replace("message: Hi", "action: consequences\n  input: " + "x" * 1001),
            "case one: input: String should have at most 1000",
        ),
        (CASE + "  colour: red\n", "case one: colour: Extra inputs are not permitted"),
        (CASE.replace("options: 3", "option: 3"), "case one: checks.option: Extra inputs"),
        (CASE.replace("options: 3", "options: 0"), "case one: checks.options"),
        (CASE + CASE, "case one: the id is used twice"),
        (CASE.replace("Hi", "x" * 4001), "case one: messages"),
    ],
)
def test_a_bad_case_file_says_which_case_and_what(tmp_path, text, message):
    write(tmp_path, "prep.yaml", text)
    with pytest.raises(CaseError, match=re.escape(message)):
        load_cases(tmp_path)


def test_a_case_id_in_two_files_is_refused(tmp_path):
    write(tmp_path, "a.yaml", CASE)
    write(tmp_path, "b.yaml", CASE)
    with pytest.raises(CaseError, match="case one is in both a and b"):
        load_cases(tmp_path)


def test_a_folder_with_no_case_files_is_refused(tmp_path):
    with pytest.raises(CaseError, match="no case files"):
        load_cases(tmp_path)


# --- Reports ----------------------------------------------------------------------


def a_run(model="gemma3:12b", **changes) -> EvalRun:
    run = EvalRun(
        started_at="2026-12-05T15:30:00+00:00",
        model=model,
        embed_model="embeddinggemma",
        num_ctx=8192,
        pack="codm 1.0.0",
        prompts="aaaa",
        cases={"prep": "bbbb"},
        commit="0b88bd6",
        repeat=1,
        warm_up_seconds=9.5,
        finished_at="2026-12-05T15:31:00+00:00",
    )
    run.results = [
        CaseResult(
            "prep",
            "consequences-warehouse",
            "What does the guild do?",
            [
                RunResult(
                    reply="### Ideas\n\n1. Burn\n2. Sue",
                    error=None,
                    lore=["The Saltwick Guild", "Brinemoor"],
                    lore_seconds=0.4,
                    first_token_seconds=2.5,
                    total_seconds=8.0,
                    prompt_tokens=2345,
                    checks=[
                        CheckResult("options", False, "2 numbered, wanted 3"),
                        CheckResult("never list", True, "clean"),
                    ],
                )
            ],
        ),
        CaseResult(
            "prep",
            "question-known",
            "Who forged | the lock?",
            [
                RunResult(
                    reply="Borin.",
                    error=None,
                    lore=[],
                    lore_seconds=0.2,
                    first_token_seconds=1.5,
                    total_seconds=2.0,
                    prompt_tokens=900,
                    checks=[CheckResult("mentions", True, "all 1 found")],
                )
            ],
        ),
    ]
    for key, value in changes.items():
        setattr(run, key, value)
    return run


def as_data(run: EvalRun) -> dict:
    from dataclasses import asdict

    return json.loads(json.dumps(asdict(run)))


def test_the_report_has_the_settings_a_summary_and_every_reply():
    text = render(as_data(a_run()))
    assert "# Eval run: gemma3:12b, 2026-12-05T15:30:00+00:00" in text
    assert "| Pack | codm 1.0.0 (prompts aaaa) |" in text
    assert "| Checks passed | 2/3 (67%) |" in text
    assert "| Model load (warm-up) | 9.5 s |" in text
    assert "| Median first token | 2.0 s |" in text
    assert (
        "| [consequences-warehouse](#consequences-warehouse)"
        " | 1/2 (50%) | 2.5 s | 8.0 s | options |" in text
    )
    assert "| [question-known](#question-known) | 1/1 (100%) | 1.5 s | 2.0 s | — |" in text
    assert "**Asked:** Who forged | the lock?" in text
    assert "**Lore found** (search 0.4 s): The Saltwick Guild, Brinemoor" in text
    assert "about 2,345 prompt tokens" in text
    assert "**Lore found** (search 0.2 s): none" in text
    assert "- ❌ options: 2 numbered, wanted 3" in text


def test_a_reply_is_quoted_so_its_headings_stay_inside_it():
    text = render(as_data(a_run()))
    assert "> ### Ideas\n>\n> 1. Burn\n> 2. Sue" in text
    assert "\n### Ideas" not in text


def test_repeated_runs_are_numbered_and_summed():
    run = a_run(repeat=2)
    first = run.results[1].runs[0]
    run.results[1].runs.append(
        RunResult(
            "Tobble.",
            None,
            [],
            0.2,
            3.5,
            4.0,
            900,
            [CheckResult("mentions", False, "missing Borin")],
        )
    )
    text = render(as_data(run))
    assert "#### Run 1:" in text and "#### Run 2:" in text
    assert "| [question-known](#question-known) | 1/2 (50%) | 2.5 s | 3.0 s | mentions |" in text
    assert first.first_token_seconds == 1.5


def test_a_reply_that_never_started_shows_dashes():
    run = a_run()
    reply = run.results[1].runs[0]
    reply.first_token_seconds, reply.reply = None, ""
    text = render(as_data(run))
    assert "#### Reply: — to first token" in text and "> (no reply)" in text


def test_save_writes_markdown_and_json_named_for_the_time_and_model(tmp_path):
    markdown, raw = save(a_run(model="hf.co/some/model:Q4_K_M"), tmp_path / "reports")
    assert markdown.name == "2026-12-05-153000-hf.co-some-model-Q4_K_M.md"
    assert raw.with_suffix(".md") == markdown
    assert load(markdown)["model"] == "hf.co/some/model:Q4_K_M"
    assert markdown.read_text(encoding="utf-8").startswith("# Eval run:")


def test_load_refuses_what_isnt_a_saved_run(tmp_path):
    with pytest.raises(ValueError, match="no report at"):
        load(tmp_path / "missing.json")
    write(tmp_path, "bad.json", "{")
    with pytest.raises(ValueError, match="isn't a saved run"):
        load(tmp_path / "bad.json")
    write(tmp_path, "other.json", '{"model": "x"}')
    with pytest.raises(ValueError, match="isn't a saved run"):
        load(tmp_path / "other.json")


def test_compare_marks_what_changed_and_lines_up_the_cases():
    before = as_data(a_run())
    after_run = a_run(model="gemma3:4b", prompts="cccc")
    after_run.results[0].runs[0].checks[0] = CheckResult("options", True, "3 numbered")
    after_run.results.pop(1)
    after_run.results.append(CaseResult("prep", "new-case", "New?", [after_run.results[0].runs[0]]))
    text = compare(before, as_data(after_run), "before.json", "after.json")
    assert "- **A:** before.json\n- **B:** after.json" in text
    assert "| Started | 2026-12-05T15:30:00+00:00 | 2026-12-05T15:30:00+00:00 |" in text
    assert "| Model | gemma3:12b | gemma3:4b (changed) |" in text
    assert "| Prompts | aaaa | cccc (changed) |" in text
    assert "| Pack | codm 1.0.0 | codm 1.0.0 |" in text
    assert "| Checks passed | 2/3 (67%) | 4/4 (100%) |" in text
    assert (
        "| consequences-warehouse | 1/2 (50%) | 2/2 (100%) | 2.5 s | 2.5 s | 8.0 s | 8.0 s |"
        in text
    )
    assert "| question-known | 1/1 (100%) | — | 1.5 s | — | 2.0 s | — |" in text
    assert "| new-case | — | 2/2 (100%) | — | 2.5 s | — | 8.0 s |" in text


def test_the_cli_compares_two_saved_runs(tmp_path, capsys):
    _, a = save(a_run(), tmp_path / "a")
    markdown, _ = save(a_run(model="gemma3:4b"), tmp_path / "b")
    assert cli.main(["--compare", str(a), str(markdown)]) == 0
    assert "| Model | gemma3:12b | gemma3:4b (changed) |" in capsys.readouterr().out


def test_the_cli_says_when_a_report_is_missing(tmp_path, capsys):
    assert cli.main(["--compare", str(tmp_path / "a.json"), str(tmp_path / "b.json")]) == 1
    assert "error: no report at" in capsys.readouterr().err


# --- The runner, against the fake Ollama --------------------------------------------


@pytest.fixture
def eval_settings(tmp_path) -> Settings:
    return Settings(
        _env_file=None,
        data_dir=tmp_path / "cache",
        prep_model=fake_ollama.MODEL,
        live_model=fake_ollama.SMALL_MODEL,
        embed_model=fake_ollama.EMBED_MODEL,
    )


@pytest.fixture
def fake_model():
    import httpx2

    return OllamaClient("http://fake-ollama", transport=httpx2.ASGITransport(app=fake_ollama.app))


@pytest.mark.anyio
async def test_a_run_answers_every_case_from_the_imported_fixture_vault(
    tmp_path, eval_settings, fake_model
):
    write(
        tmp_path / "cases",
        "prep.yaml",
        "- id: rumors\n  mode: prep\n  message: Rumors about Borin Ironhand\n"
        "  checks: {options: 3, mentions: [Ysolde], max_words_per_option: 12}\n"
        "- id: broken\n  mode: prep\n  message: '[fake:error] Rumors'\n  checks: {options: 3}\n",
    )
    activate(eval_settings.pack)
    cases = load_cases(tmp_path / "cases")
    db_path, campaign = await prepare(
        eval_settings.data_dir, VAULT, fake_model, eval_settings.embed_model
    )
    assert campaign.name == NAME and campaign.lore_count
    run = new_run(eval_settings, tmp_path / "cases", cases, repeat=2)
    lines: list[str] = []
    await run_cases(cases, campaign, db_path, fake_model, eval_settings, run, lines.append)

    assert run.model == fake_ollama.MODEL and run.pack.startswith("codm ")
    assert run.commit == "unknown"  # tmp_path isn't a git checkout
    assert run.finished_at and run.warm_up_seconds >= 0
    assert lines[0].startswith("[1/4] rumors: ") and lines[-1].startswith("[4/4] broken: ")
    good, broken = run.results
    assert len(good.runs) == 2
    answer = good.runs[0]
    assert "Borin Ironhand" in answer.lore
    assert answer.error is None and answer.first_token_seconds is not None
    assert answer.total_seconds >= answer.first_token_seconds >= answer.lore_seconds
    assert answer.prompt_tokens > 100
    assert [c.name for c in answer.checks] == [
        "options",
        "words per option",
        "mentions",
        "never list",
    ]
    assert [c.passed for c in answer.checks] == [
        True,
        True,
        False,
        True,
    ]  # the fake never names Ysolde
    stopped = broken.runs[0]
    assert stopped.error and stopped.checks[0].name == "reply" and not stopped.checks[0].passed


@pytest.mark.anyio
async def test_a_second_prepare_reuses_the_imported_campaign(tmp_path, eval_settings, fake_model):
    activate(eval_settings.pack)
    _, first = await prepare(eval_settings.data_dir, VAULT, fake_model, eval_settings.embed_model)
    _, again = await prepare(eval_settings.data_dir, VAULT, fake_model, eval_settings.embed_model)
    assert again.id == first.id and again.lore_count == first.lore_count


@pytest.mark.anyio
async def test_a_model_that_isnt_installed_stops_the_run_with_the_pull_command(
    eval_settings, fake_model
):
    with pytest.raises(EvalError, match="ollama pull gemma3:4b"):
        await check_models(
            fake_model, eval_settings.model_copy(update={"live_model": "gemma3:4b"}), ["live"]
        )
    # Only the modes the cases use need their model.
    await check_models(
        fake_model, eval_settings.model_copy(update={"live_model": "gemma3:4b"}), ["prep"]
    )


def test_the_cli_stops_when_ollama_isnt_running(tmp_path, monkeypatch, capsys):
    monkeypatch.chdir(tmp_path)  # no .env
    monkeypatch.setenv("LOREIQ_OLLAMA_URL", "http://127.0.0.1:9")
    write(tmp_path / "evals" / "cases", "prep.yaml", CASE)
    assert cli.main(["--evals-dir", str(tmp_path / "evals")]) == 1
    assert "error: Can't reach Ollama. Start Ollama" in capsys.readouterr().err


def test_the_cli_refuses_a_repeat_below_one(capsys):
    assert cli.main(["--repeat", "0"]) == 1
    assert "--repeat must be 1 or more" in capsys.readouterr().err


def test_commit_marks_a_checkout_with_changes(tmp_path):
    assert commit(tmp_path) == "unknown"
    assert re.fullmatch(r"[0-9a-f]{7,}(\+dirty)?", commit(REPO))


@pytest.mark.anyio
async def test_a_live_case_is_answered_the_way_its_quick_button_is(
    tmp_path, eval_settings, fake_model
):
    write(
        tmp_path / "cases",
        "live.yaml",
        "- id: guild\n  mode: live\n  button: rumor\n  input: about Borin Ironhand\n"
        "  checks: {options: 3}\n",
    )
    activate(eval_settings.pack)
    cases = load_cases(tmp_path / "cases")
    db_path, campaign = await prepare(
        eval_settings.data_dir, VAULT, fake_model, eval_settings.embed_model
    )
    run = new_run(eval_settings, tmp_path / "cases", cases, repeat=1)
    await run_cases(cases, campaign, db_path, fake_model, eval_settings, run)
    (result,) = run.results
    assert result.message == 'Rumor button: "about Borin Ironhand"'
    answer = result.runs[0]
    assert "Borin Ironhand" in answer.lore
    # The fake answers about the DM's message: here, the rumor template.
    assert "Three rumors the party could overhear" in answer.reply
    assert answer.checks[0].passed


@pytest.mark.anyio
async def test_a_prep_button_case_is_answered_the_way_a_chat_starts_from_it(
    tmp_path, eval_settings, fake_model
):
    write(
        tmp_path / "cases",
        "prep.yaml",
        "- id: guild\n  mode: prep\n  button: rumor\n  input: about Borin Ironhand\n  checks: {}\n",
    )
    activate(eval_settings.pack)
    cases = load_cases(tmp_path / "cases")
    db_path, campaign = await prepare(
        eval_settings.data_dir, VAULT, fake_model, eval_settings.embed_model
    )
    run = new_run(eval_settings, tmp_path / "cases", cases, repeat=1)
    await run_cases(cases, campaign, db_path, fake_model, eval_settings, run)
    (result,) = run.results
    assert result.message == 'Rumor button: "about Borin Ironhand"'
    answer = result.runs[0]
    assert "Borin Ironhand" in answer.lore
    # The fake answers about the DM's message: here, the rumor's Prep template.
    assert "who's spreading it, and why" in answer.reply
    assert run.model == "fake-model"


@pytest.mark.anyio
async def test_action_cases_are_answered_the_way_the_chat_runs_them(
    tmp_path, eval_settings, fake_model
):
    write(
        tmp_path / "cases",
        "prep.yaml",
        "- id: threads\n  mode: prep\n  action: loose-threads\n  checks: {}\n"
        "- id: first\n  mode: prep\n  action: recap-to-prep\n"
        "  recap: Session 01 - Arrival at Brinemoor\n  checks: {}\n",
    )
    activate(eval_settings.pack)
    cases = load_cases(tmp_path / "cases")
    db_path, campaign = await prepare(
        eval_settings.data_dir, VAULT, fake_model, eval_settings.embed_model
    )
    run = new_run(eval_settings, tmp_path / "cases", cases, repeat=1)
    await run_cases(cases, campaign, db_path, fake_model, eval_settings, run)
    threads, first = (result.runs[0] for result in run.results)

    assert threads.lore[:2] == ["Session 01 - Arrival at Brinemoor", "Session 02 - The Guildhall"]
    assert "most recent session recaps" in threads.reply
    assert first.lore == ["Session 01 - Arrival at Brinemoor"]
    assert "draft outline for the next session" in first.reply


@pytest.mark.anyio
async def test_each_mode_runs_on_its_own_model_and_the_run_says_which(
    tmp_path, eval_settings, fake_model
):
    write(
        tmp_path / "cases",
        "prep.yaml",
        "- id: chat\n  mode: prep\n  message: '[fake:model] hi'\n  checks: {}\n",
    )
    write(
        tmp_path / "cases",
        "live.yaml",
        "- id: tap\n  mode: live\n  button: npc\n  input: '[fake:model]'\n  checks: {}\n",
    )
    activate(eval_settings.pack)
    cases = load_cases(tmp_path / "cases")
    db_path, campaign = await prepare(
        eval_settings.data_dir, VAULT, fake_model, eval_settings.embed_model
    )
    run = new_run(eval_settings, tmp_path / "cases", cases, repeat=1)
    await run_cases(cases, campaign, db_path, fake_model, eval_settings, run)

    replies = {result.id: result.runs[0].reply for result in run.results}
    assert replies == {"chat": "Model: fake-model", "tap": "Model: fake-small"}
    # In case-file order: live.yaml sorts before prep.yaml.
    assert run.model == "fake-small (live), fake-model (prep)"
    assert run.num_ctx == "4096 (live), 8192 (prep)"


@pytest.mark.anyio
async def test_one_model_for_every_mode_is_named_once(tmp_path, eval_settings):
    write(tmp_path / "cases", "prep.yaml", CASE)
    activate(eval_settings.pack)
    same = eval_settings.model_copy(update={"live_model": fake_ollama.MODEL})
    run = new_run(same, tmp_path / "cases", load_cases(tmp_path / "cases"), repeat=1)

    assert run.model == fake_ollama.MODEL
    assert run.num_ctx == 8192
