"""Resolving [[wikilinks]] to notes the way Obsidian does.

A link names a note by its file name ("Brinemoor"), or by a path inside the vault
when the name alone is ambiguous ("History and Lore/Old Kingdom/Brinemoor"), in
any case and with or without ".md". When several notes match, the one with the
shortest path wins: the note nearest the vault's root, as in Obsidian.
"""

from collections import defaultdict
from pathlib import PurePosixPath

from loreiq_core.vault import nfc


def fold(text: str) -> str:
    """For comparing link targets: Unicode-normalized and case-folded."""
    return nfc(text).casefold()


def without_md(path: str) -> str:
    """A vault path without its .md extension, as wikilinks write it."""
    return path[:-3] if path.lower().endswith(".md") else path


# Files Obsidian links to that aren't notes. A name with a dot in it ("St. Clair",
# "Mr.Smith") is still a note.
ATTACHMENTS = frozenset(
    {
        *("png", "jpg", "jpeg", "gif", "webp", "svg", "bmp", "avif", "heic", "tif", "tiff"),
        *("pdf", "mp3", "wav", "m4a", "ogg", "flac", "webm", "mp4", "mov", "mkv", "ogv"),
        *("canvas", "base", "excalidraw"),
    }
)


def is_note_target(target: str) -> bool:
    """A link to a note, not to an image or other file (![[map.png]])."""
    return PurePosixPath(target.strip()).suffix.lower().lstrip(".") not in ATTACHMENTS


def nearest_first(path: str) -> tuple:
    """The sort key that prefers the shallowest, then shortest, path when a link matches several
    notes."""
    return (len(PurePosixPath(path).parts), len(path), path)


class NoteIndex:
    """The vault's notes, by name and by path, for resolving links to them."""

    def __init__(self, notes: dict[str, int]) -> None:
        """`notes`: note path inside the vault -> entry id."""
        self.ids = {path: entry_id for path, entry_id in notes.items()}
        self.by_name: dict[str, list[str]] = defaultdict(list)
        for path in sorted(notes, key=nearest_first):
            self.by_name[fold(PurePosixPath(path).stem)].append(path)

    def resolve(self, target: str) -> int | None:
        """The entry a link's target names, or None when no note matches."""
        wanted = fold(without_md(target.strip().strip("/")))
        if not wanted:
            return None
        name = wanted.rsplit("/", 1)[-1]
        for path in self.by_name.get(name, []):
            stem_path = fold(without_md(path))
            if "/" not in wanted or stem_path == wanted or stem_path.endswith(f"/{wanted}"):
                return self.ids[path]
        return None
