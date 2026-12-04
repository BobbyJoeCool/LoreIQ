"""The answer key for tests/fixtures/vault: what the importer should make of it.

The vault is an invented world (Vellmark) laid out like a real Obsidian campaign
vault, so the reader, classifier, link graph and retriever can be tested without
real campaign notes. Each note exists to exercise a rule; the comments say which.
"""

from pathlib import Path

VAULT = Path(__file__).parent / "vault"

# Every note the importer should read: path -> (lore type, DM-only).
NOTES: dict[str, tuple[str, bool]] = {
    # People/ subfolders, nested by region as real vaults are.
    "People/NPCs/Northreach/Borin Ironhand.md": ("npc", False),  # infobox, empty field, image
    "People/NPCs/Northreach/Ysolde Venn.md": ("npc", False),  # list-form tags, #heading link
    "People/NPCs/Southmarch/Ælfric Thane.md": ("npc", False),  # non-ASCII name, [tag] form
    "People/NPCs/Southmarch/Old Tobble.md": ("npc", False),  # no frontmatter, missing link
    "People/Player Characters/Kestrel Ashdown.md": ("pc", False),  # frontmatter aliases
    "People/Bad Guys/The Grey Surveyor.md": ("npc", True),  # DM-only by folder
    # Locations, planes, organizations, gods.
    "Locations/Brinemoor.md": ("location", False),  # Meta Bind fields, leaflet, sections
    "Locations/The Rusty Anchor.md": ("location", False),  # `shop` tag
    "Locations/Northreach/Northreach.md": ("location", False),  # `country` tag, subfolder
    "Locations/Southmarch.md": ("location", False),
    "Locations/Vellmark.md": ("location", False),
    "Planes of Existance/The Grey Between.md": ("location", False),
    "Organizations/The Saltwick Guild.md": ("faction", False),  # links as headings
    "Pantheon/Sela.md": ("deity", False),  # heading-style facts stay in the body (D42)
    # Quests and recaps.
    "Plotlines and Quests/The Lantern Heist.md": ("quest", True),  # DM-only by folder
    "Session Recaps/Session 01 - Arrival at Brinemoor.md": ("recap", False),  # calendarium
    "Session Recaps/Session 02 - The Guildhall.md": ("recap", False),
    "Recaps 2/Session 03 - Into the Grey.md": ("recap", False),  # unlisted folder (D44)
    # World lore.
    "History and Lore/The Sundering.md": ("lore", False),
    "History and Lore/The True Sundering.md": ("lore", True),  # DM-only by `secret` tag
    "History and Lore/Old Kingdom/Brinemoor.md": ("lore", False),  # same name as a location
    "World Information/Calendar of Vellmark.md": ("lore", False),
    "Magics/Tidecalling.md": ("lore", False),
    "Stories/The Smith's Daughter.md": ("lore", False),
    # Items and everything else.
    "Homebrew Magic Items/Lantern of Still Water.md": ("item", False),  # ccard block
    "Miscellany/Tavern Names.md": ("other", False),
    "Miscellany/Captain Wenna.md": ("npc", False),  # tag overrides the folder
    "Non-RAW Rules/Grit Points.md": ("other", False),  # `>[!NOTE]` without a space
    "Bestiary/Mire Hound.md": ("other", False),  # unlisted folder, no type tag (D44)
    "Unsorted/Fogwatch Tower.md": ("location", False),  # unlisted folder, typed by its tag
}

# Files the importer must skip, and why.
SKIPPED: dict[str, str] = {
    "Templates/NPC Template.md": "Templates folder",
    "Maps/Vellmark Map.md": "Maps folder",
    "Random Unused Stuff/Old Idea.md": "unused-ideas folder",
    "Region Indexes/People Index.md": "*Indexes folder",
    ".trash/Deleted Note.md": "hidden folder",
    ".obsidian/app.json": "Obsidian settings",
    "Images/README.txt": "Images folder, not Markdown",
    "Images/borin.png": "Images folder, not Markdown",
    "Archive.zip": "zip archive",
    "People/NPCs/Northreach/.Hollis Crane.md.icloud": "iCloud placeholder (downloaded, then read)",
}

# Wikilinks whose target doesn't exist: kept, unresolved.
MISSING_LINK_TARGETS = {"The Drowned Bell"}

# Shown text used for the same note at least twice becomes an alias (3.3).
LINK_ALIASES = {"Borin Ironhand": {"the smith"}}
