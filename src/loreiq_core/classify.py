"""Which lore type a vault note is, and whether it's DM-only.

1. Folder first: the deepest folder the pack names ("People/NPCs" before "People").
2. Tags second: the first tag that names a type overrides or sharpens the folder's.
3. DM-only: a DM-only folder, or a DM-only tag ("secret").
4. A folder the pack doesn't name is typed by its tags, else "other".

The mapping is data in the CoDM pack's vault.json, so another world's folder
names are a config change, not a code change.
"""

from collections.abc import Mapping
from dataclasses import dataclass
from functools import cache
from pathlib import PurePosixPath
from typing import Any, get_args

from loreiq_core.pack import LoreTypeName, Pack, active_pack
from loreiq_core.vault import nfc

LORE_TYPES = frozenset(get_args(LoreTypeName))
FALLBACK_TYPE = "other"


def fold(text: str) -> str:
    """For comparing folder names and tags: Unicode-normalized and case-folded."""
    return nfc(text).casefold()


@dataclass(frozen=True)
class ClassifyRules:
    folder_types: dict[str, str]  # folder path inside the vault -> lore type
    dm_only_folders: tuple[str, ...]
    tag_types: dict[str, str]  # tag -> lore type
    dm_only_tags: tuple[str, ...]

    def __post_init__(self) -> None:
        """Refuse a mapping that names a lore type LoreIQ doesn't have."""
        for lore_type in [*self.folder_types.values(), *self.tag_types.values()]:
            if lore_type not in LORE_TYPES:
                raise ValueError(f"Unknown lore type in the vault mapping: {lore_type}")


def classify_rules_from(data: Mapping[str, Any]) -> ClassifyRules:
    """The classifier's rules from a pack's vault mapping."""
    return ClassifyRules(
        folder_types=data["folder_types"],
        dm_only_folders=tuple(data["dm_only_folders"]),
        tag_types=data["tag_types"],
        dm_only_tags=tuple(data["dm_only_tags"]),
    )


def default_classify_rules() -> ClassifyRules:
    """The active pack's rules."""
    return rules_of(active_pack())


@cache
def rules_of(pack: Pack) -> ClassifyRules:
    """The pack's vault mapping as classification rules."""
    return classify_rules_from(pack.vault)


@dataclass(frozen=True)
class Classification:
    type: str
    dm_only: bool


def folders_of(path: str) -> list[str]:
    """A note's folders, deepest first: "A/B/C.md" -> ["a/b", "a"], folded."""
    parts = [fold(part) for part in PurePosixPath(path).parent.parts]
    return ["/".join(parts[:depth]) for depth in range(len(parts), 0, -1)]


def classify(path: str, tags: list[str], rules: ClassifyRules | None = None) -> Classification:
    """A vault note's lore type and whether it's DM only, from its folders and tags. A tag's type
    wins over a folder's; either a DM-only folder or tag makes it DM only."""
    rules = rules or default_classify_rules()
    folders = folders_of(path)
    folder_types = {fold(folder): kind for folder, kind in rules.folder_types.items()}
    tag_types = {fold(tag): kind for tag, kind in rules.tag_types.items()}
    folded_tags = [fold(tag) for tag in tags]

    lore_type = next((folder_types[f] for f in folders if f in folder_types), FALLBACK_TYPE)
    lore_type = next((tag_types[t] for t in folded_tags if t in tag_types), lore_type)

    dm_only_folders = {fold(folder) for folder in rules.dm_only_folders}
    dm_only_tags = {fold(tag) for tag in rules.dm_only_tags}
    dm_only = any(f in dm_only_folders for f in folders) or any(
        t in dm_only_tags for t in folded_tags
    )
    return Classification(lore_type, dm_only)
