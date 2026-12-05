"""The system message the model gets: who it is, then what it's working on.

The persona, the campaign (decision D33), then the lore the retriever found for
the DM's latest message (Phase 3). This is the one place the system message is
built, so later phases extend it here: personas supplied by packs (Phase 4).
"""

from collections.abc import Sequence

from loreiq_core.campaigns import Campaign
from loreiq_core.retrieve import RetrievedEntry
from loreiq_core.search_index import type_labels

LORE_INTRO = (
    "Notes from the DM's campaign that may bear on their latest message, best match"
    " first. Treat them as true in this campaign and don't contradict them. Anything"
    " you add beyond them is your invention: say so."
)


def build_system_prompt(
    persona: str, campaign: Campaign, lore: Sequence[RetrievedEntry] = ()
) -> str:
    """The persona, a short section naming the campaign and, when the DM has
    written one, its description in their own words; then the lore, if any."""
    section = f'The campaign is "{campaign.name}".'
    if campaign.description.strip():
        section += f"\nAbout it, in the DM's words:\n{campaign.description.strip()}"
    parts = [persona.rstrip(), section]
    if lore:
        parts.append(lore_section(lore))
    return "\n\n".join(parts) + "\n"


def lore_section(lore: Sequence[RetrievedEntry]) -> str:
    """Each entry as a heading with its type, then its chunks in the note's order."""
    parts = [LORE_INTRO]
    for entry in lore:
        label = type_labels().get(entry.type, entry.type)
        title = f"## {entry.name} ({label}{', DM only' if entry.dm_only else ''})"
        chunks = [
            f"### {chunk.heading}\n{chunk.text}".rstrip() if chunk.heading else chunk.text
            for chunk in entry.chunks
            if chunk.heading or chunk.text
        ]
        parts.append("\n\n".join([title, *chunks]))
    return "\n\n".join(parts)
