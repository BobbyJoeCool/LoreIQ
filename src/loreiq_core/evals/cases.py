"""Eval cases: each file in the cases folder holds a list of cases, and its name
(prep.yaml is "prep") is the group `--cases` picks."""

from pathlib import Path
from typing import Literal

import yaml
from pydantic import BaseModel, ConfigDict, Field, ValidationError, model_validator

from loreiq_core.chat import ChatHistory, ChatMessage
from loreiq_core.pack import active_pack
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
    input: str = Field(default="", max_length=MAX_INPUT)
    checks: Checks

    @model_validator(mode="after")
    def check_mode_fields(self) -> "Case":
        if self.input and not self.button:
            raise ValueError("input goes with a button")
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

    def conversation(self) -> list[ChatMessage]:
        turns = [ChatMessage(role=t.role, content=t.content) for t in self.history]
        return [*turns, ChatMessage(role="user", content=self.message)]

    def asked(self) -> str:
        """The request, as the report shows it."""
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
            if not case.button:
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
