"""Reading an Obsidian vault: which files are notes, and what each note says.

A pure library: a folder in, parsed notes out. Nothing here touches the database
or the network; the import (3.2) decides what to store. The vault is only read.

For each note the reader keeps the body as written (the lore screens show it) and
works out a cleaned copy for search and prompts: plugin blocks, image embeds,
Meta Bind fields and comments taken out, callout markers removed, wikilinks turned
into their text. Infobox lines (`**Race:** Dwarf` inside a callout) become fields.
"""

import fnmatch
import hashlib
import os
import re
import stat
import unicodedata
from collections.abc import Mapping
from dataclasses import dataclass, field
from datetime import UTC, datetime
from functools import cache
from pathlib import Path
from typing import Any, Literal

import yaml

# --- Skip rules --------------------------------------------------------------------------


@dataclass(frozen=True)
class VaultRules:
    """What the reader skips and strips. The CoDM pack holds the defaults."""

    skip_folders: tuple[str, ...]  # top-level folder names or globs ("*Indexes")
    max_note_bytes: int
    plugin_blocks: tuple[str, ...]  # code block languages to drop ("aat-*")
    infobox_callouts: tuple[str, ...]  # callout types whose lines become fields
    extra_excludes: tuple[str, ...] = ()  # a campaign's own globs, on vault paths


def vault_rules_from(data: Mapping[str, Any]) -> VaultRules:
    """The reader's rules from a pack's vault mapping."""
    return VaultRules(
        skip_folders=tuple(data["skip_folders"]),
        max_note_bytes=data["max_note_bytes"],
        plugin_blocks=tuple(data["plugin_blocks"]),
        infobox_callouts=tuple(data["infobox_callouts"]),
    )


def default_rules() -> VaultRules:
    """The active pack's rules."""
    from loreiq_core.pack import active_pack  # the pack checks its mapping with this module

    return rules_of(active_pack())


@cache
def rules_of(pack: Any) -> VaultRules:
    """The pack's vault mapping as reading rules."""
    return vault_rules_from(pack.vault)


def matches(name: str, patterns: tuple[str, ...]) -> bool:
    """Whether a name matches any of the glob patterns, ignoring case."""
    return any(fnmatch.fnmatchcase(name.casefold(), p.casefold()) for p in patterns)


ICLOUD_PLACEHOLDER = re.compile(r"^\.(.+\.md)\.icloud$", re.IGNORECASE)


# --- What a scan finds -----------------------------------------------------------------


@dataclass(frozen=True)
class Skipped:
    path: str  # inside the vault; a folder ends with "/"
    reason: str


@dataclass(frozen=True)
class VaultScan:
    notes: list[str]  # note paths inside the vault, sorted
    skipped: list[Skipped]
    waiting: list[str]  # notes only in iCloud for now, by the note's own path
    # Folders that couldn't be listed ("" for the vault itself): their notes are
    # unknown, not gone.
    unreadable: list[str] = field(default_factory=list)
    # Notes kept only in iCloud (macOS 14 and later): listed under their own names,
    # and downloaded by macOS when they're read. Also in `notes`.
    downloading: list[str] = field(default_factory=list)


FolderState = Literal["folder", "file", "missing", "not_allowed"]


def folder_state(path: Path) -> FolderState:
    """What's at `path`. Unlike Path.exists(), a folder LoreIQ may not look into
    (macOS privacy settings guard iCloud Drive, Documents and Desktop per app) isn't
    reported as missing."""
    try:
        mode = path.stat().st_mode
    except PermissionError:
        return "not_allowed"
    except OSError:
        return "missing"
    return "folder" if stat.S_ISDIR(mode) else "file"


def nfc(text: str) -> str:
    # macOS can hand back decomposed names ("e" + accent); compare in one form.
    """Text in Unicode NFC form, so names compare equal however macOS spelled them."""
    return unicodedata.normalize("NFC", text)


def scan(root: Path, rules: VaultRules | None = None) -> VaultScan:
    """Find the vault's notes. Skipped folders are not entered, so nothing in them
    is ever read, and a skipped folder is reported once, not file by file."""
    rules = rules or default_rules()
    notes: list[str] = []
    skipped: list[Skipped] = []
    waiting: list[str] = []
    unreadable: list[str] = []
    downloading: list[str] = []

    def cant_list(error: OSError) -> None:
        """Note a folder that couldn't be listed ("" for the vault itself)."""
        relative = Path(error.filename).relative_to(root).as_posix()
        unreadable.append("" if relative == "." else nfc(relative))

    for folder, subfolders, filenames in os.walk(root, onerror=cant_list):
        relative = Path(folder).relative_to(root)
        for name in sorted(subfolders):
            path = nfc((relative / name).as_posix())
            reason = folder_skip_reason(path, name, top_level=relative == Path("."), rules=rules)
            if reason:
                subfolders.remove(name)
                skipped.append(Skipped(f"{path}/", reason))
        for name in sorted(filenames):
            path = nfc((relative / name).as_posix())
            placeholder = ICLOUD_PLACEHOLDER.match(name)
            if placeholder:
                waiting.append(nfc((relative / placeholder[1]).as_posix()))
                continue
            reason = file_skip_reason(root / relative / name, path, rules)
            if reason:
                skipped.append(Skipped(path, reason))
            else:
                notes.append(path)
                if cloud_only(root / relative / name):
                    downloading.append(path)

    return VaultScan(
        sorted(notes),
        sorted(skipped, key=lambda s: s.path),
        sorted(waiting),
        sorted(unreadable),
        sorted(downloading),
    )


# macOS marks a file kept only in iCloud "dataless": its name and size are there,
# its contents download when it's read. (Older macOS used .Name.md.icloud
# placeholders instead; see ICLOUD_PLACEHOLDER.)
SF_DATALESS = 0x40000000


def cloud_only(full: Path) -> bool:
    """Whether a file is in iCloud only (not downloaded), so reading it would wait on a download."""
    try:
        return bool(getattr(full.stat(), "st_flags", 0) & SF_DATALESS)
    except OSError:
        return False


def folder_skip_reason(path: str, name: str, *, top_level: bool, rules: VaultRules) -> str:
    """Why a folder is left out (hidden, a skipped top-level folder, or excluded for this campaign),
    or "" to read it."""
    if name.startswith("."):
        return "hidden folder"
    if top_level and matches(name, rules.skip_folders):
        return "skipped folder"
    if matches(path, rules.extra_excludes) or matches(f"{path}/", rules.extra_excludes):
        return "excluded for this campaign"
    return ""


def file_skip_reason(full: Path, path: str, rules: VaultRules) -> str:
    """Why a file is left out (hidden, not Markdown, excluded, or too large), or "" to read it."""
    name = full.name
    if name.startswith("."):
        return "hidden file"
    if not name.lower().endswith(".md"):
        return "not a Markdown note"
    if matches(path, rules.extra_excludes):
        return "excluded for this campaign"
    if full.stat().st_size > rules.max_note_bytes:
        return f"larger than {rules.max_note_bytes // 1_048_576} MB"
    return ""


# --- One note --------------------------------------------------------------------------


@dataclass(frozen=True)
class Link:
    target: str  # the note it names, as written ("Brinemoor", "Folder/Note")
    heading: str  # "#The Docks" part, without the "#", or ""
    shown: str  # "|the docks" part, without the "|", or ""
    embed: bool  # ![[...]]


@dataclass(frozen=True)
class Section:
    headings: tuple[str, ...]  # the heading path above it; () before the first heading
    text: str  # cleaned


@dataclass(frozen=True)
class VaultNote:
    path: str  # inside the vault
    title: str  # the file name without .md
    tags: list[str]
    aliases: list[str]
    fields: list[tuple[str, str]]  # infobox lines, in order
    body: str  # as written, without the frontmatter
    text: str  # cleaned, for search and prompts
    sections: list[Section]
    links: list[Link]
    modified_at: datetime
    content_hash: str  # sha256 of the file's bytes
    warnings: list[str] = field(default_factory=list)


def read_note(root: Path, path: str, rules: VaultRules | None = None) -> VaultNote:
    """Read one note found by scan()."""
    full = on_disk(root, path)
    raw = full.read_bytes()
    warnings: list[str] = []
    try:
        content = raw.decode("utf-8-sig")
    except UnicodeDecodeError:
        content = raw.decode("utf-8-sig", errors="replace")
        warnings.append("not valid UTF-8; unreadable characters were replaced")
    modified = datetime.fromtimestamp(full.stat().st_mtime, UTC)
    return parse_note(
        path,
        content,
        modified_at=modified,
        content_hash=hashlib.sha256(raw).hexdigest(),
        rules=rules or default_rules(),
        warnings=warnings,
    )


def on_disk(root: Path, path: str) -> Path:
    """The file for a note path from scan(). scan() gives names in NFC, but a disk
    that tells the forms apart (Linux) may hold any folder or file name decomposed,
    so each part is looked up as spelled there."""
    full = root
    for part in Path(path).parts:
        candidate = full / part
        if not candidate.exists():
            candidate = next((p for p in full.iterdir() if nfc(p.name) == part), candidate)
        full = candidate
    return full


def parse_note(
    path: str,
    content: str,
    *,
    modified_at: datetime,
    content_hash: str,
    rules: VaultRules,
    warnings: list[str] | None = None,
) -> VaultNote:
    """A vault note from its text: title, tags, aliases, infobox fields, body and links, with any
    warnings about its frontmatter."""
    warnings = list(warnings or [])
    content = content.replace("\r\n", "\n").replace("\r", "\n")
    meta, body, problem = split_frontmatter(content)
    if problem:
        warnings.append(problem)
    blocks = parse_blocks(body, rules)
    return VaultNote(
        path=path,
        title=Path(path).stem,
        tags=unique(tag_list(meta.get("tags"))),
        aliases=unique(alias_list(meta.get("aliases"))),
        fields=infobox_fields(blocks),
        body=body,
        text=collapse("\n".join(text for _, text in blocks.lines)),
        sections=sections(blocks.lines),
        links=find_links(blocks.linkable),
        modified_at=modified_at,
        content_hash=content_hash,
        warnings=warnings,
    )


# --- Frontmatter -------------------------------------------------------------------------


class FrontmatterLoader(yaml.SafeLoader):
    """PyYAML's safe loader, but dates stay text. The reader never needs them as
    dates, and an impossible one (2026-02-31) would otherwise raise ValueError."""


FrontmatterLoader.yaml_implicit_resolvers = {
    first: [(tag, regex) for tag, regex in resolvers if tag != "tag:yaml.org,2002:timestamp"]
    for first, resolvers in yaml.SafeLoader.yaml_implicit_resolvers.items()
}

FRONTMATTER_END = re.compile(r"^(?:---|\.\.\.)[ \t]*$", re.MULTILINE)


def split_frontmatter(content: str) -> tuple[dict, str, str]:
    """(frontmatter, body, problem). Broken YAML is reported, not fatal: the note is
    read as if it had none, and the block still stays out of the body."""
    if not re.match(r"---[ \t]*\n", content):
        return {}, content, ""
    start = content.index("\n") + 1
    end = FRONTMATTER_END.search(content, start)
    if not end:
        return {}, content, ""  # an opening line with no close: just a horizontal rule
    block = content[start : end.start()]
    body = content[end.end() :].removeprefix("\n")
    try:
        # FrontmatterLoader is a SafeLoader: it builds plain data, never objects.
        meta = yaml.load(block, Loader=FrontmatterLoader) if block.strip() else {}
    except ValueError:  # a value PyYAML can't build, e.g. an explicit bad !!timestamp
        return {}, body, "frontmatter isn't valid YAML; read without it"
    except yaml.YAMLError as error:
        mark = getattr(error, "problem_mark", None)
        where = f" (line {mark.line + 2})" if mark else ""
        return {}, body, f"frontmatter isn't valid YAML{where}; read without it"
    if meta is None:
        return {}, body, ""
    if not isinstance(meta, dict):
        return {}, body, "frontmatter isn't a set of properties; read without it"
    return meta, body, ""


def tag_list(value: object) -> list[str]:
    """Tags as Obsidian reads them: a list, or one string of tags split by commas
    or spaces (a tag can't contain a space). A leading # is dropped."""
    items = value if isinstance(value, list) else [value]
    tags = []
    for item in items:
        if item is None or isinstance(item, (dict, list)):
            continue
        for part in re.split(r"[,\s]+", str(item)):
            if part := part.strip().lstrip("#"):
                tags.append(part)
    return tags


def alias_list(value: object) -> list[str]:
    """The aliases from frontmatter: a list or a single value, blanks and nested values dropped."""
    items = value if isinstance(value, list) else [value]
    return [
        str(item).strip()
        for item in items
        if item is not None and not isinstance(item, (dict, list)) and str(item).strip()
    ]


def unique(values: list[str]) -> list[str]:
    """The values without repeats (ignoring case), first spelling kept, in order."""
    seen: set[str] = set()
    kept = []
    for value in values:
        if value.casefold() not in seen:
            seen.add(value.casefold())
            kept.append(value)
    return kept


# --- The body, line by line --------------------------------------------------------------

# An opening code fence. A backtick fence's info string can't hold a backtick, so
# "```dataview``` blocks" on a line is inline code, not a fence (CommonMark).
FENCE = re.compile(r"^\s*(?:(`{3,})\s*([^\s`]*)[^`]*|(~{3,})\s*(\S*).*)$")
CALLOUT_HEADER = re.compile(r"^\s*\[!([\w-]+)(?:\|[^\]]*)?\][+-]?\s*(.*)$")
HEADING = re.compile(r"^(#{1,6})\s+(.*?)\s*#*\s*$")
# Infobox lines: "**Race:** Dwarf", "**Race**: Dwarf", or plain "Race: Dwarf". A plain
# key is short and has no sentence punctuation, so prose in an infobox isn't a field.
FIELD_LINE = re.compile(
    r"^(?:\*\*([^*]+?):\*\*|\*\*([^*]+?)\*\*\s*:|([^*:.!?\[\]]{1,40}):)\s*(.*)$"
)
# Meta Bind (`INPUT[...]`, `VIEW[...]`) and Dataview (`= ...`, `$= ...`) inline fields:
# no meaning without their plugin. A line left with only a label ("Distance:") goes.
INLINE_QUERY = re.compile(r"`(?:INPUT|VIEW|BUTTON|META_BIND\w*)\[[^`]*`|`\$?=[^`]*`")
ONLY_A_LABEL = re.compile(r"[\W_]*|[^.!?]*:[\W_]*")
# [[Target#Heading|shown]]. In a table the "|" is escaped as "\|"; the backslash
# belongs to the separator, not the target or heading.
WIKILINK = re.compile(r"(!?)\[\[([^\]|#]*?)(?:#([^\]|]*?))?(?:\\?\|([^\]]*))?\]\]")
MARKDOWN_IMAGE = re.compile(r"!\[[^\]]*\]\([^)]*\)")
IMAGE_FILE = re.compile(r"\.(?:png|jpe?g|gif|webp|svg|bmp|avif|heic|pdf)$", re.IGNORECASE)
COMMENT = re.compile(r"%%.*?%%|<!--.*?-->", re.DOTALL)


@dataclass
class Blocks:
    """The body taken apart: cleaned lines (each marked as a heading or not), the
    raw text links are looked for in, and the lines of each infobox callout."""

    lines: list[tuple[tuple[int, str] | None, str]] = field(default_factory=list)
    linkable: list[str] = field(default_factory=list)
    infobox_lines: list[str] = field(default_factory=list)


def parse_blocks(body: str, rules: VaultRules) -> Blocks:
    """Sort a note's lines into body, infobox and links, line by line: code fences, plugin blocks
    (dropped), callouts at each quote depth, and headings."""
    blocks = Blocks()
    fence = ""  # the open code fence, or ""
    fence_depth = 0  # the quote depth it opened at: it ends when the quote does
    dropping = False  # inside a plugin block
    # The callout type at each quote depth ("" for a plain quote), so leaving a
    # nested callout returns to the one around it.
    callouts: list[str] = []

    for raw in COMMENT.sub("", body).split("\n"):
        prefix = re.match(r"(?:\s*>\s?)*", raw)[0]  # every quote level
        depth = prefix.count(">")
        quoted = depth > 0
        line = raw[len(prefix) :]
        if fence:
            if depth < fence_depth:
                fence = ""  # the quote ended, and its code block with it
            else:
                if closes(line, fence):
                    fence = ""
                elif not dropping:
                    blocks.lines.append((None, line))
                continue
        del callouts[depth:]
        callouts += [""] * (depth - len(callouts))
        opened = FENCE.match(line)
        if opened:
            fence, fence_depth = opened[1] or opened[3], depth
            dropping = matches(opened[2] or opened[4] or "", rules.plugin_blocks)
            continue

        if quoted:
            header = CALLOUT_HEADER.match(line)
            if header:
                callouts[-1] = header[1].casefold()
                line = header[2]  # the callout's title, if it has one
        callout = next((kind for kind in reversed(callouts) if kind), "")
        in_infobox = bool(callout) and matches(callout, rules.infobox_callouts)

        if INLINE_QUERY.search(line):
            line = re.sub(r"[ \t]{2,}", " ", INLINE_QUERY.sub("", line)).strip()
            if ONLY_A_LABEL.fullmatch(line):
                continue
        blocks.linkable.append(line)
        if in_infobox:
            blocks.infobox_lines.append(line)
            continue  # its facts become fields; its title repeats the note's name
        heading = HEADING.match(line)
        if heading and not callout:
            blocks.lines.append(((len(heading[1]), clean(heading[2])), clean(heading[2])))
        else:
            if heading:  # a heading inside a callout is just bold-ish text
                line = heading[2]
            blocks.lines.append((None, clean(line)))
    return blocks


def closes(line: str, fence: str) -> bool:
    """A closing fence is only a run of the opening character, at least as long."""
    run = line.strip()
    return len(run) >= len(fence) and set(run) == {fence[0]}


def clean(line: str) -> str:
    """Wikilinks become their text, image embeds and images go."""

    def link_text(match: re.Match) -> str:
        """What a wikilink shows as plain text: its display text, target or heading; an embedded
        image shows nothing."""
        embed, target, heading, shown = match.groups()
        if embed and IMAGE_FILE.search(target.strip()):
            return ""
        return (shown or target or heading or "").strip()

    line = WIKILINK.sub(link_text, line)
    return MARKDOWN_IMAGE.sub("", line).rstrip()


def collapse(text: str) -> str:
    """Text with runs of blank lines cut to one, trimmed."""
    return re.sub(r"\n{3,}", "\n\n", text).strip()


def infobox_fields(blocks: Blocks) -> list[tuple[str, str]]:
    """The infobox's "key: value" lines as fields, cleaned of Markdown."""
    fields = []
    for line in blocks.infobox_lines:
        found = FIELD_LINE.match(line.strip())
        if found:
            key = clean(found[1] or found[2] or found[3]).strip()
            value = clean(found[4]).strip()
            if key and value:
                fields.append((key, value))
    return fields


def sections(lines: list[tuple[tuple[int, str] | None, str]]) -> list[Section]:
    """The body's lines split into sections at each heading, each with its heading path."""
    found: list[Section] = []
    path: list[tuple[int, str]] = []
    current: list[str] = []

    def close() -> None:
        """End the current section, keeping it if it has text."""
        text = collapse("\n".join(current))
        if text:
            found.append(Section(tuple(title for _, title in path), text))
        current.clear()

    for heading, text in lines:
        if heading:
            close()
            level = heading[0]
            while path and path[-1][0] >= level:
                path.pop()
            path.append(heading)
        else:
            current.append(text)
    close()
    return found


def find_links(lines: list[str]) -> list[Link]:
    """Every wikilink in the lines, embeds included."""
    return [
        Link(
            target=target.strip(),
            heading=(heading or "").strip(),
            shown=(shown or "").strip(),
            embed=bool(embed),
        )
        for line in lines
        for embed, target, heading, shown in WIKILINK.findall(line)
        if target.strip() or heading
    ]


def read_vault(root: Path, rules: VaultRules | None = None) -> tuple[VaultScan, list[VaultNote]]:
    """Scan the vault and read every note in it."""
    rules = rules or default_rules()
    found = scan(root, rules)
    return found, [read_note(root, path, rules) for path in found.notes]
