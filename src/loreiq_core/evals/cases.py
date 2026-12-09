"""Eval cases: each file in the cases folder holds a list of cases, and its name
(prep.yaml is "prep") is the group `--cases` picks."""

from pathlib import Path
from typing import Literal

import yaml
from pydantic import BaseModel, ConfigDict, Field, ValidationError, model_validator

from loreiq_core.chat import ChatHistory, ChatMessage
from loreiq_core.pack import active_pack
from loreiq_core.prep import MAX_ACTION_INPUT, PrepStart
from loreiq_core.quick import MAX_INPUT

# One name the reply must contain, or a list of names of which any will do.
Term = str | list[str]


class CaseError(ValueError):
    """A case file that can't be used, with the file and the case named."""


class Checks(BaseModel):
    model_config = ConfigDict(extra="forbid")

    options: int | None = Field(default=None, ge=1, description="Numbered options expected")
    max_words_per_option: int | None = Field(default=None, gt=0)
    max_words: int | None = Field(default=None, gt=0, description="For the whole reply")
    mentions: list[Term] = Field(default_factory=list, description="Each must appear")
    avoids: list[str] = Field(default_factory=list, description="None may appear")
    # The persona's "never" list: no dice, rules or game system, no player actions.
    # On for every case unless the case turns it off.
    never_list: bool = True
    admits_invention: bool = Field(default=False, description="Says what it made up")


class Turn(BaseModel):
    model_config = ConfigDict(extra="forbid")

    role: Literal["user", "assistant"]
    content: str


class Case(BaseModel):
    model_config = ConfigDict(extra="forbid")

    id: str = Field(pattern=r"^[a-z0-9]+(-[a-z0-9]+)*$")
    mode: Literal["prep", "live"]
    # Prep: a chat message, after any earlier turns, or a quick button starting a chat.
    message: str = ""
    history: list[Turn] = Field(default_factory=list, description="Earlier turns, oldest first")
    # Live, or a Prep chat's start: a quick button, with the DM's optional one-line context.
    button: str = ""
    input: str = Field(default="", max_length=MAX_ACTION_INPUT)
    # Prep: a Prep action starting a chat, with its choice and the recap it reads.
    action: str = ""
    choice: str | None = None
    recap: str = Field(
        default="", description="Recap to prep's recap, by name; the latest if empty"
    )
    checks: Checks

    @model_validator(mode="after")
    def check_mode_fields(self) -> "Case":
        """Refuse a case whose fields don't fit its kind: a live button, a prep message or button,
        or a Prep action."""
        if self.action:
            return self.check_action()
        if self.choice is not None or self.recap:
            raise ValueError("choice and recap go with an action")
        if self.input and not self.button:
            raise ValueError("input goes with a button or an action")
        if len(self.input) > MAX_INPUT:
            raise ValueError(f"a button's input is at most {MAX_INPUT} characters")
        if self.mode == "prep":
            if bool(self.message.strip()) == bool(self.button):
                raise ValueError("a prep case needs a message or a button, not both")
            if self.button and self.history:
                raise ValueError("a button starts a chat, so it has no history")
        else:
            if not self.button:
                raise ValueError("a live case needs a button")
            if self.message or self.history:
                raise ValueError("message and history are for prep cases")
        if self.button and active_pack().quick_button(self.button) is None:
            raise ValueError(f"the active pack has no quick button {self.button!r}")
        return self

    def check_action(self) -> "Case":
        """Refuse a Prep action case that is live, sends its own message, or names an action or
        recap the pack can't run."""
        if self.mode != "prep":
            raise ValueError("an action is for prep cases")
        if self.message or self.history or self.button:
            raise ValueError("an action starts a chat on its own: no message, history or button")
        action = active_pack().prep_action(self.action)
        if action is None:
            raise ValueError(f"the active pack has no Prep action {self.action!r}")
        if self.recap and action.lore != "recap":
            raise ValueError(f"{self.action} doesn't read a picked recap")
        return self

    def start(self) -> PrepStart:
        """The case's Prep action start, as the chat request carries it."""
        return PrepStart(action=self.action, input=self.input, choice=self.choice)

    def conversation(self) -> list[ChatMessage]:
        """The case's chat history, ending with its message from the DM."""
        turns = [ChatMessage(role=t.role, content=t.content) for t in self.history]
        return [*turns, ChatMessage(role="user", content=self.message)]

    def asked(self) -> str:
        """The request, as the report shows it."""
        if self.action:
            label = active_pack().prep_action(self.action).label  # type: ignore[union-attr]
            shown = [part for part in (self.choice, self.input, self.recap) if part]
            return f"{label} action" + (": " + ", ".join(f'"{p}"' for p in shown) if shown else "")
        if not self.button:
            return self.message
        label = active_pack().quick_button(self.button).label  # type: ignore[union-attr]
        return f"{label} button" + (f': "{self.input}"' if self.input else "")


def load_cases(folder: Path, groups: list[str] | None = None) -> dict[str, list[Case]]:
    """The cases in `folder`, by group, in file order. `groups` picks some files."""
    files = {path.stem: path for path in sorted(folder.glob("*.yaml"))}
    if not files:
        raise CaseError(f"no case files (*.yaml) in {folder}")
    if groups:
        if unknown := [g for g in groups if g not in files]:
            raise CaseError(f"no case file for {', '.join(unknown)}; there are: {', '.join(files)}")
        files = {g: files[g] for g in groups}
    loaded = {group: load_file(path) for group, path in files.items()}
    seen: dict[str, str] = {}
    for group, cases in loaded.items():
        for case in cases:
            if case.id in seen:
                raise CaseError(f"case {case.id} is in both {seen[case.id]} and {group}")
            seen[case.id] = group
    return loaded


def load_file(path: Path) -> list[Case]:
    """The cases in one YAML file, each checked; a bad case raises CaseError naming the file and the
    case."""
    try:
        data = yaml.safe_load(path.read_text(encoding="utf-8"))
    except yaml.YAMLError as error:
        raise CaseError(f"{path.name} isn't valid YAML: {error}") from None
    if not isinstance(data, list) or not data:
        raise CaseError(f"{path.name} must hold a list of cases")
    cases: list[Case] = []
    for number, item in enumerate(data, start=1):
        name = item.get("id") if isinstance(item, dict) else None
        where = f"{path.name}, case {name or number}"
        try:
            case = Case.model_validate(item)
            if not case.button and not case.action:
                # The chat's own rules for a conversation (length, last turn the DM's).
                ChatHistory(messages=case.conversation())
        except ValidationError as error:
            first = error.errors()[0]
            place = ".".join(str(part) for part in first["loc"]) or "the case"
            raise CaseError(f"{where}: {place}: {first['msg']}") from None
        if case.id in {c.id for c in cases}:
            raise CaseError(f"{where}: the id is used twice")
        cases.append(case)
    return cases
