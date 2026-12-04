"""The system message the model gets: who it is, then what it's working on.

Today that's the persona and the campaign (decision D33). This is the one place
the system message is built, so later phases extend it here: retrieved lore
entries (Phase 3), and personas supplied by edition packs (Phase 4).
"""

from loreiq_core.campaigns import Campaign


def build_system_prompt(persona: str, campaign: Campaign) -> str:
    """The persona, then a short section naming the campaign and, when the DM has
    written one, its description in their own words."""
    section = f'The campaign is "{campaign.name}".'
    if campaign.description.strip():
        section += f"\nAbout it, in the DM's words:\n{campaign.description.strip()}"
    return f"{persona.rstrip()}\n\n{section}\n"
