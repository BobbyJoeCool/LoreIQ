"""Edition packs: the content LoreIQ is built around, kept apart from the code.

A pack is a folder of files described by its `pack.json`: personas per mode,
prompt templates, the labels and suggested fields of the lore types, and how a
vault's folders and tags map to them. Packs are found through the `loreiq.packs`
entry point group, each entry naming the package that holds the folder; the
`pack` setting picks the active one (default: the CoDM pack). A pack is checked
in full when it loads, so a mistake in one stops LoreIQ at startup, not mid-session.

See docs/Edition-Packs.md for the format.
"""

import hashlib
import json
import logging
import string
from collections.abc import Iterable, Mapping
from dataclasses import dataclass, field
from importlib.metadata import entry_points
from importlib.resources import files
from importlib.resources.abc import Traversable
from typing import Annotated, Any, Literal, get_args

from pydantic import BaseModel, ConfigDict, Field, StringConstraints, ValidationError

logger = logging.getLogger(__name__)

ENTRY_POINT_GROUP = "loreiq.packs"
MANIFEST = "pack.json"

Mode = Literal["prep", "live"]
MODES: tuple[str, ...] = get_args(Mode)
# Prep is the chat screen and Live the quick buttons: every pack speaks in both.
REQUIRED_PERSONAS: tuple[str, ...] = ("prep", "live")

# The placeholders a template may use: filled by the core, never by the pack.
SLOTS = frozenset({"campaign", "lore", "input", "choice", "names", "note", "guide", "open"})
# The template that gets {note}: the note (or part of it) the DM asked to have edited.
NOTE_TEMPLATE = "suggest-edit"
# The template that fills out a note from its template (#124): {note}, plus the template's
# guide as {guide} and the headings and fields still to fill as {open}.
FILL_TEMPLATE = "fill-template"
# Slots only some templates get, and which.
SLOT_OWNERS: dict[str, tuple[str, ...]] = {
    "note": (NOTE_TEMPLATE, FILL_TEMPLATE),
    "guide": (FILL_TEMPLATE,),
    "open": (FILL_TEMPLATE,),
}

# The database fixes the lore types (a CHECK on lore_entries.type); a pack labels,
# orders and suggests fields for these, and can't add its own.
LoreTypeName = Literal[
    "npc", "pc", "location", "faction", "item", "deity", "quest", "recap", "lore", "other"
]
LORE_TYPE_NAMES: tuple[str, ...] = get_args(LoreTypeName)


class PackError(ValueError):
    """A pack that can't be used: missing, malformed, or naming what doesn't exist."""


class LoreType(BaseModel):
    type: LoreTypeName
    label: str
    suggested_fields: list[str] = Field(description="Field names the editor offers for this type")


class QuickButton(BaseModel):
    """A quick button: one tap sends its template, with the DM's optional
    one-line context. On the Live screen it returns short options; at the start
    of a chat it sends its Prep template, a fuller version (or the Live one when
    the pack has none)."""

    model_config = ConfigDict(extra="forbid")

    id: str = Field(pattern=r"^[a-z0-9]+(-[a-z0-9]+)*$", description="Used in the URL")
    label: str = Field(min_length=1, max_length=24)
    icon: str = Field(default="", max_length=8, description="An emoji, or empty")
    template: str = Field(description="The template it sends on the Live screen")
    prep_template: str | None = Field(
        default=None, description="The template it sends at the start of a chat"
    )

    def template_for(self, mode: Mode) -> str:
        """The template a tap sends in this mode."""
        return (self.prep_template or self.template) if mode == "prep" else self.template


# How a Prep action's lore is gathered: searched from the DM's input, the
# campaign's newest session recaps that fit, or one recap the DM picks.
PrepLore = Literal["search", "recaps", "recap"]


class PrepInput(BaseModel):
    """The text a Prep action asks the DM for."""

    model_config = ConfigDict(extra="forbid")

    label: str = Field(
        min_length=1, max_length=60, description='Its field\'s label, e.g. "What did the party do?"'
    )
    placeholder: str = Field(default="", max_length=120)
    required: bool = True


class PrepAction(BaseModel):
    """A Prep action on the empty chat: a small form whose answer fills its template,
    which starts the chat under the Prep persona."""

    model_config = ConfigDict(extra="forbid")

    id: str = Field(pattern=r"^[a-z0-9]+(-[a-z0-9]+)*$")
    label: str = Field(min_length=1, max_length=24)
    icon: str = Field(default="", max_length=8, description="An emoji, or empty")
    template: str = Field(description="The template it sends")
    lore: PrepLore = Field(description="How its lore is gathered")
    input: PrepInput | None = Field(default=None, description="The text it asks for, if any")
    choices: list[Annotated[str, StringConstraints(min_length=1, max_length=24)]] = Field(
        default_factory=list, max_length=8, description="Options for its {choice}, in order"
    )


class VaultMapping(BaseModel):
    """vault.json, checked strictly: a wrong type here would otherwise surface
    mid-import, or quietly (a string where a list belongs is a list of letters)."""

    model_config = ConfigDict(strict=True, extra="forbid")

    skip_folders: list[str]
    max_note_bytes: int = Field(gt=0)
    plugin_blocks: list[str]
    infobox_callouts: list[str]
    folder_types: dict[str, LoreTypeName]
    dm_only_folders: list[str]
    tag_types: dict[str, LoreTypeName]
    dm_only_tags: list[str]


@dataclass(frozen=True)
class Template:
    """A prompt template: Markdown with `{slot}` placeholders and `{{`/`}}` for
    literal braces. Only the names in SLOTS are allowed."""

    name: str
    text: str
    slots: frozenset[str]

    @classmethod
    def parse(cls, name: str, text: str) -> "Template":
        """A template from its text, refusing a lone brace or any placeholder not in SLOTS."""
        found: set[str] = set()
        try:
            parts = list(string.Formatter().parse(text))
        except ValueError as error:  # a lone { or }
            raise PackError(f"template {name}: {error} (write {{{{ or }}}} for a brace)") from None
        for _, slot, spec, conversion in parts:
            if slot is None:
                continue
            if slot not in SLOTS or spec or conversion:
                shown = "{" + slot + (f"!{conversion}" if conversion else "")
                shown += (f":{spec}" if spec else "") + "}"
                raise PackError(
                    f"template {name}: unknown placeholder {shown}; "
                    f"use one of {', '.join(sorted('{' + s + '}' for s in SLOTS))}"
                )
            found.add(slot)
        return cls(name, text, frozenset(found))

    def fill(self, **values: str) -> str:
        """The template with every slot filled. Each slot it uses must be given,
        and nothing else: a typo in the caller fails instead of vanishing."""
        given = set(values)
        if missing := self.slots - given:
            raise ValueError(f"template {self.name} needs {', '.join(sorted(missing))}")
        if extra := given - self.slots:
            raise ValueError(f"template {self.name} has no {', '.join(sorted(extra))}")
        return self.text.format(**values)


@dataclass(frozen=True, eq=False)
class Pack:
    """A loaded, checked pack. Compared by identity, so caches can key on it."""

    id: str
    name: str
    version: str
    description: str
    personas: Mapping[str, str]
    templates: Mapping[str, Template]
    lore_types: tuple[LoreType, ...]
    vault: Mapping[str, Any] = field(repr=False)
    quick_buttons: tuple[QuickButton, ...] = ()
    prep_actions: tuple[PrepAction, ...] = ()
    # Model names the pack recommends per mode, best first; the model picker marks
    # them. Only advice: the DM can pick any installed model.
    recommended_models: Mapping[str, tuple[str, ...]] = field(default_factory=dict)
    # Changes whenever the vault mapping does: an import re-reads every note then,
    # since an unchanged file may now get another type, DM-only flag or fields.
    vault_fingerprint: str = ""
    # Changes when anything a search chunk is built from does: the type labels (in
    # each chunk's embedded text) and the vault rules (which blocks are left out).
    index_fingerprint: str = ""

    def persona(self, mode: Mode) -> str:
        """The pack's persona for a mode."""
        return self.personas[mode]

    def quick_button(self, button_id: str) -> QuickButton | None:
        """The quick button with this id, or None."""
        return next((b for b in self.quick_buttons if b.id == button_id), None)

    def prep_action(self, action_id: str) -> PrepAction | None:
        """The Prep action with this id, or None."""
        return next((a for a in self.prep_actions if a.id == action_id), None)

    def recommends(self, mode: Mode) -> tuple[str, ...]:
        """The models the pack recommends for a mode, best first."""
        return self.recommended_models.get(mode, ())

    def template(self, name: str) -> Template:
        """The named template; a missing one is a PackError."""
        try:
            return self.templates[name]
        except KeyError:
            raise PackError(f"the {self.id} pack has no template {name!r}") from None


# --- Loading ---------------------------------------------------------------------


def load(folder: Traversable, expected_id: str | None = None) -> Pack:
    """Read and check the pack in `folder`. Raises PackError saying what's wrong."""
    manifest = read_json(folder, MANIFEST, "")
    label = str(manifest.get("id") or expected_id or "pack")
    where = f"the {label} pack"

    def text(key: str) -> str:
        """A required text entry of the manifest, trimmed."""
        value = manifest.get(key)
        if not isinstance(value, str) or not value.strip():
            raise PackError(f"{where}: {MANIFEST} needs {key!r} (text)")
        return value.strip()

    pack_id = text("id")
    if expected_id is not None and pack_id != expected_id:
        raise PackError(
            f"{where}: {MANIFEST} says id {pack_id!r}, but it's installed as {expected_id!r}"
        )
    description = manifest.get("description", "")
    if not isinstance(description, str):
        raise PackError(f"{where}: {MANIFEST}'s 'description' must be text")

    personas = {
        mode: read_text(folder, path, where)
        for mode, path in file_table(manifest, "personas", where).items()
    }
    if unknown := set(personas) - set(MODES):
        raise PackError(
            f"{where}: unknown persona mode {', '.join(sorted(unknown))};"
            f" modes are {', '.join(MODES)}"
        )
    if missing := [mode for mode in REQUIRED_PERSONAS if mode not in personas]:
        raise PackError(f"{where}: needs a persona for {', '.join(missing)}")

    try:
        templates = {
            name: Template.parse(name, read_text(folder, path, where))
            for name, path in file_table(manifest, "templates", where, required=False).items()
        }
    except PackError as error:
        if str(error).startswith(where):
            raise
        raise PackError(f"{where}: {error}") from None

    for slot, owners in SLOT_OWNERS.items():
        if misused := sorted(
            name for name, t in templates.items() if slot in t.slots and name not in owners
        ):
            raise PackError(
                f"{where}: template {misused[0]} uses {{{slot}}}, which only the"
                f" {' and '.join(owners)} template{'s' if len(owners) > 1 else ''}"
                f" get{'' if len(owners) > 1 else 's'}"
            )
    quick_buttons = check_quick_buttons(manifest.get("quick_buttons", []), templates, where)
    prep_actions = check_prep_actions(manifest.get("prep_actions", []), templates, where)
    recommended = check_models(manifest.get("models", {}), where)
    lore_types = check_lore_types(read_json(folder, text("lore_types"), where), where)
    vault = read_json(folder, text("vault"), where)
    check_vault(vault, where)

    return Pack(
        id=pack_id,
        name=text("name"),
        version=text("version"),
        description=description.strip(),
        personas=personas,
        templates=templates,
        lore_types=lore_types,
        vault=vault,
        quick_buttons=quick_buttons,
        prep_actions=prep_actions,
        recommended_models=recommended,
        vault_fingerprint=fingerprint(vault),
        index_fingerprint=fingerprint({"labels": lore_type_labels(lore_types), "vault": vault}),
    )


def fingerprint(vault: Mapping[str, Any]) -> str:
    """A short digest of the vault mapping, so a changed mapping re-imports every vault."""
    canonical = json.dumps(vault, sort_keys=True, ensure_ascii=False, separators=(",", ":"))
    return hashlib.sha256(canonical.encode("utf-8")).hexdigest()[:16]


def file_table(
    manifest: Mapping[str, Any], key: str, where: str, required: bool = True
) -> dict[str, str]:
    """A manifest entry that maps names to files inside the pack."""
    table = manifest.get(key, None if required else {})
    if not isinstance(table, dict) or not all(
        isinstance(k, str) and isinstance(v, str) for k, v in table.items()
    ):
        raise PackError(f"{where}: {MANIFEST}'s {key!r} must map names to files")
    return table


def resolve(folder: Traversable, path: str, where: str) -> Traversable:
    """A file inside the pack folder; a path that leaves the folder, or a missing file, is a
    PackError."""
    parts = path.split("/")
    if not path or path.startswith("/") or any(part in ("", ".", "..") for part in parts):
        raise PackError(f"{where}: {path!r} must be a path inside the pack")
    target = folder.joinpath(*parts)
    if not target.is_file():
        raise PackError(f"{where}: {path} is missing")
    return target


def read_text(folder: Traversable, path: str, where: str) -> str:
    """A text file inside the pack."""
    return resolve(folder, path, where).read_text(encoding="utf-8")


def read_json(folder: Traversable, path: str, where: str) -> dict[str, Any]:
    """A JSON object from a file inside the pack, with a PackError naming the file when it isn't
    one."""
    if not where:  # the manifest itself: say which folder lacks it
        if not folder.joinpath(path).is_file():
            raise PackError(f"no {MANIFEST} in {folder}")
        where = f"the pack in {folder}"
    try:
        data = json.loads(read_text(folder, path, where))
    except json.JSONDecodeError as error:
        raise PackError(f"{where}: {path} isn't valid JSON ({error})") from None
    if not isinstance(data, dict):
        raise PackError(f"{where}: {path} must hold a JSON object")
    return data


def check_prep_actions(
    items: Any, templates: Mapping[str, Template], where: str
) -> tuple[PrepAction, ...]:
    """The manifest's Prep actions, each checked against its template; any problem is a PackError
    naming the action."""
    if not isinstance(items, list):
        raise PackError(f"{where}: {MANIFEST}'s 'prep_actions' must be a list")
    actions: list[PrepAction] = []
    for number, item in enumerate(items, start=1):
        name = item.get("id") if isinstance(item, dict) else None
        try:
            action = PrepAction.model_validate(item)
        except ValidationError as error:
            first = error.errors()[0]
            place = ".".join(str(part) for part in first["loc"]) or "the action"
            message = "missing" if first["type"] == "missing" else first["msg"]
            raise PackError(f"{where}: prep action {name or number}: {place}: {message}") from None
        problem = prep_action_problem(action, templates)
        if problem:
            raise PackError(f"{where}: prep action {action.id} {problem}")
        if any(a.id == action.id for a in actions):
            raise PackError(f"{where}: prep action {action.id} is listed twice")
        actions.append(action)
    return tuple(actions)


def prep_action_problem(action: PrepAction, templates: Mapping[str, Template]) -> str | None:
    """Why a Prep action can't work with its template, or None."""
    template = templates.get(action.template)
    if template is None:
        return f"uses template {action.template!r}, which the pack doesn't have"
    if ("choice" in template.slots) != bool(action.choices):
        return "needs choices exactly when its template uses {choice}"
    if "names" in template.slots:
        return "uses {names}, which only a quick button's template gets"
    if ("input" in template.slots) != (action.input is not None):
        return "needs an input exactly when its template uses {input}"
    if action.lore == "search" and action.input is None and not action.choices:
        return "searches its lore, so it needs an input or choices to search with"
    if action.lore != "search" and action.input is not None:
        return f"reads {action.lore}, so it takes no input"
    return None


def check_quick_buttons(
    items: Any, templates: Mapping[str, Template], where: str
) -> tuple[QuickButton, ...]:
    """The manifest's quick buttons, each checked; any problem is a PackError naming the button."""
    if not isinstance(items, list):
        raise PackError(f"{where}: {MANIFEST}'s 'quick_buttons' must be a list")
    buttons: list[QuickButton] = []
    for number, item in enumerate(items, start=1):
        name = item.get("id") if isinstance(item, dict) else None
        try:
            button = QuickButton.model_validate(item)
        except ValidationError as error:
            first = error.errors()[0]
            place = ".".join(str(part) for part in first["loc"]) or "the button"
            message = "missing" if first["type"] == "missing" else first["msg"]
            raise PackError(f"{where}: quick button {name or number}: {place}: {message}") from None
        for name in (button.template, button.prep_template):
            if name is not None and name not in templates:
                raise PackError(
                    f"{where}: quick button {button.id} uses template {name!r},"
                    " which the pack doesn't have"
                )
        if any(b.id == button.id for b in buttons):
            raise PackError(f"{where}: quick button {button.id} is listed twice")
        buttons.append(button)
    return tuple(buttons)


def check_models(data: Any, where: str) -> dict[str, tuple[str, ...]]:
    """`models`: per mode, a list of recommended Ollama model names."""
    if not isinstance(data, dict):
        raise PackError(f"{where}: {MANIFEST}'s 'models' must be an object of modes")
    if unknown := set(data) - set(MODES):
        raise PackError(
            f"{where}: 'models' names unknown mode {', '.join(sorted(unknown))};"
            f" modes are {', '.join(MODES)}"
        )
    models: dict[str, tuple[str, ...]] = {}
    for mode, names in data.items():
        if not isinstance(names, list) or not all(
            isinstance(name, str) and name.strip() and name == name.strip() for name in names
        ):
            raise PackError(f"{where}: 'models.{mode}' must be a list of model names")
        if len(set(names)) != len(names):
            raise PackError(f"{where}: 'models.{mode}' lists a model twice")
        models[mode] = tuple(names)
    return models


def check_lore_types(data: Mapping[str, Any], where: str) -> tuple[LoreType, ...]:
    """The pack's labels for the core lore types, every type once and in order."""
    items = data.get("types")
    if not isinstance(items, list):
        raise PackError(f"{where}: the lore types file needs a 'types' list")
    types: list[LoreType] = []
    for item in items:
        if not isinstance(item, dict) or item.get("type") not in LORE_TYPE_NAMES:
            name = item.get("type") if isinstance(item, dict) else item
            raise PackError(
                f"{where}: unknown lore type {name!r}; packs label the core's types: "
                + ", ".join(LORE_TYPE_NAMES)
            )
        try:
            types.append(LoreType(**item))
        except ValueError as error:
            raise PackError(f"{where}: lore type {item['type']}: {error}") from None
    names = [t.type for t in types]
    if repeated := sorted({n for n in names if names.count(n) > 1}):
        raise PackError(f"{where}: lore type listed twice: {', '.join(repeated)}")
    if missing := [n for n in LORE_TYPE_NAMES if n not in names]:
        raise PackError(f"{where}: no label for lore type {', '.join(missing)}")
    return tuple(types)


def check_vault(vault: Mapping[str, Any], where: str) -> None:
    """Check the mapping's shape and types, then build the reader's and classifier's
    rules once, so a bad mapping fails here."""
    from loreiq_core.classify import classify_rules_from  # they read packs too
    from loreiq_core.vault import vault_rules_from

    try:
        VaultMapping.model_validate(vault)
    except ValidationError as error:
        first = error.errors()[0]
        place = ".".join(str(part) for part in first["loc"]) or "the file"
        message = "missing" if first["type"] == "missing" else first["msg"]
        raise PackError(f"{where}: the vault mapping: {place}: {message}") from None
    try:
        vault_rules_from(vault)
        classify_rules_from(vault)
    except (KeyError, TypeError, ValueError) as error:
        detail = f"missing {error}" if isinstance(error, KeyError) else str(error)
        raise PackError(f"{where}: the vault mapping: {detail}") from None


# --- Installed packs and the active one -------------------------------------------


def installed() -> dict[str, str]:
    """Installed packs: id to the package that holds the pack's folder."""
    return {ep.name: ep.value for ep in entry_points(group=ENTRY_POINT_GROUP)}


def load_installed(pack_id: str) -> Pack:
    """Load the installed pack with this id; an unknown id is a PackError listing the installed
    ones."""
    packages = installed()
    if pack_id not in packages:
        known = ", ".join(sorted(packages)) or "none"
        raise PackError(f"no pack called {pack_id!r} is installed (installed: {known})")
    package = packages[pack_id].split(":", 1)[0]
    try:
        folder = files(package)
    except ModuleNotFoundError:
        raise PackError(f"the {pack_id} pack's package {package!r} can't be imported") from None
    return load(folder, expected_id=pack_id)


_active: Pack | None = None


def activate(pack_id: str) -> Pack:
    """Load the pack and make it the one LoreIQ uses."""
    global _active
    pack = load_installed(pack_id)
    _active = pack
    logger.info("pack %s %s", pack.id, pack.version)
    return pack


def active_pack() -> Pack:
    """The active pack; the `pack` setting's, loaded on first use if no app set one."""
    if _active is None:
        from loreiq_core.settings import Settings

        return activate(Settings().pack)
    return _active


def lore_type_labels(types: Iterable[LoreType]) -> dict[str, str]:
    """Each lore type's label, by type."""
    return {item.type: item.label for item in types}
