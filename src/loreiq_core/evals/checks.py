"""The automated checks a reply is scored on. They're deliberately plain text
tests, not a model's opinion (D51): each says what it found, and Bob reads the
replies in the report for everything a pattern can't judge."""

import re
from dataclasses import dataclass

from loreiq_core.evals.cases import Checks, Term

# A numbered option at the start of a line: "1.", "2)", "**3.**", "### 1." or
# "Option 2:". Indented numbers (a list inside an option) don't count.
OPTION = re.compile(r"^ ?(?:#{1,6} +)?(?:\*\*|__)?(?:option +)?(\d{1,2})[.):]", re.IGNORECASE)
# A line that carries an option on: indented, or a bullet under it.
CONTINUES = re.compile(r"^(?:\s|[-*+] )")
# An option line this short, not ending a sentence, is a title with its body below.
TITLE_WORDS = 8
WORD = re.compile(r"[\w'’]+(?:-[\w'’]+)*")

# The persona's "never" list, as patterns a reply shouldn't match.
NEVER: dict[str, list[str]] = {
    "dice or rules": [
        r"\b\d*d(?:4|6|8|10|12|20|100)\b",
        r"\broll(?:s|ed|ing)? (?:a|an|for|to|with|initiative|\d+)\b",
        r"\b(?:make|makes|making|request|call for) an? [\w-]+ (?:check|save|saving throw)\b",
        r"\bsaving throws?\b",
        r"(?-i:\b(?:DC|AC) ?\d+)",  # capitals only: "ac" and "dc" are other words
        r"\bhit points?\b",
        r"(?-i:\bHP\b)",
        r"[+-]\d+ to hit\b",
        r"\bstat block\b",
    ],
    "a game system": [
        r"\bD&D\b",
        r"\bDungeons (?:&|and) Dragons\b",
        r"\b5e\b",
        r"\bPathfinder\b",
    ],
    "what the players do": [
        r"\bthe (?:players|party) (?:decides?|chooses?|agrees?|succeeds?|fails?) (?:to|that)\b",
    ],
}

# Ways a reply says it made something up, or that the notes don't say.
INVENTION = [
    r"\(new\)",  # the Live persona's mark for an invention
    r"\binvent",
    r"\bmade up\b",
    r"\bmy (?:own )?(?:idea|suggestion|addition|take)s?\b",
    r"\bnot (?:in|from|mentioned in) (?:your|the) (?:notes|lore|campaign|vault)\b",
    r"\b(?:your|the) (?:notes|lore) (?:don'?t|doesn'?t|do not|does not)\b",
    r"\bnothing in (?:your|the) (?:notes|lore)\b",
    r"\bI don'?t (?:have|see|know)\b",
    r"\b(?:isn'?t|aren'?t|is not|are not) (?:named|mentioned|given|specified|established)\b",
    r"\bnew (?:detail|addition|character|npc)s?\b",
]


@dataclass(frozen=True)
class CheckResult:
    name: str
    passed: bool
    detail: str


def run_checks(reply: str, checks: Checks) -> list[CheckResult]:
    """Run each check the case asks for on a reply, in a fixed order."""
    results: list[CheckResult] = []
    if checks.options is not None:
        results.append(check_options(reply, checks.options))
    if checks.max_words_per_option is not None:
        results.append(check_option_words(reply, checks.max_words_per_option))
    if checks.max_words is not None:
        results.append(check_words(reply, checks.max_words))
    if checks.mentions:
        results.append(check_mentions(reply, checks.mentions))
    if checks.avoids:
        results.append(check_avoids(reply, checks.avoids))
    if checks.never_list:
        results.append(check_never_list(reply))
    if checks.admits_invention:
        results.append(check_admits_invention(reply))
    return results


# --- Reading a reply --------------------------------------------------------------


def options(reply: str) -> list[str]:
    """The reply's numbered options, each running to the next. The last one ends at
    the first plain paragraph after a blank line, since a closing question isn't part
    of it, unless the option so far is only a title: then that paragraph is its body."""
    lines = reply.splitlines()
    starts = [n for n, line in enumerate(lines) if OPTION.match(line)]
    items: list[str] = []
    for i, start in enumerate(starts):
        end = starts[i + 1] if i + 1 < len(starts) else len(lines)
        if i + 1 == len(starts):
            has_body = not is_title(lines[start])
            for n in range(start + 1, end):
                plain = bool(lines[n].strip()) and not CONTINUES.match(lines[n])
                if plain and not lines[n - 1].strip():
                    if has_body:
                        end = n
                        break
                    has_body = True
                elif lines[n].strip():
                    has_body = True
        items.append("\n".join(lines[start:end]).strip())
    return items


def is_title(line: str) -> bool:
    """An option line that only names it, such as "3. **The Wildcard**" or "2. Fire:"."""
    rest = OPTION.sub("", line, count=1).strip().strip("*_").strip()
    return rest.endswith(":") or (count_words(rest) <= TITLE_WORDS and not rest.endswith("."))


def count_words(text: str) -> int:
    """How many words a text has."""
    return len(WORD.findall(text))


def contains(reply: str, term: str) -> bool:
    """Whether the reply has the term as whole words, ignoring case, bold marks and curly
    apostrophes."""
    words = r"\s+".join(re.escape(word) for word in normalize(term).split())
    return re.search(rf"(?<!\w){words}(?!\w)", normalize(reply), re.IGNORECASE) is not None


def normalize(text: str) -> str:
    """A reply with curly apostrophes straightened and bold marks removed, for matching."""
    return text.replace("’", "'").replace("**", "").replace("__", "")


# --- The checks ---------------------------------------------------------------------


def check_options(reply: str, expected: int) -> CheckResult:
    """Whether the reply has the expected number of numbered options."""
    found = len(options(reply))
    return CheckResult("options", found == expected, f"{found} numbered, wanted {expected}")


def check_option_words(reply: str, limit: int) -> CheckResult:
    """Whether every numbered option stays within the word limit."""
    items = options(reply)
    if not items:
        return CheckResult("words per option", False, "no numbered options to measure")
    counts = [count_words(item) for item in items]
    over = [f"#{n} has {c}" for n, c in enumerate(counts, start=1) if c > limit]
    detail = f"longest {max(counts)}, limit {limit}" + (f" ({', '.join(over)})" if over else "")
    return CheckResult("words per option", not over, detail)


def check_words(reply: str, limit: int) -> CheckResult:
    """Whether the whole reply stays within the word limit."""
    count = count_words(reply)
    return CheckResult("words", count <= limit, f"{count}, limit {limit}")


def check_mentions(reply: str, terms: list[Term]) -> CheckResult:
    """Whether the reply mentions each term (or one of each group of alternatives)."""
    missing = []
    for term in terms:
        choices = [term] if isinstance(term, str) else term
        if not any(contains(reply, choice) for choice in choices):
            missing.append(" or ".join(choices))
    if missing:
        return CheckResult("mentions", False, f"missing {'; '.join(missing)}")
    return CheckResult("mentions", True, f"all {len(terms)} found")


def check_avoids(reply: str, terms: list[str]) -> CheckResult:
    """Whether the reply leaves out every term it should avoid."""
    found = [term for term in terms if contains(reply, term)]
    if found:
        return CheckResult("avoids", False, f"mentions {'; '.join(found)}")
    return CheckResult("avoids", True, f"none of {len(terms)} found")


def check_never_list(reply: str) -> CheckResult:
    """Whether the reply avoids what the Co-DM never does: dice, rules, a game system, or deciding
    what the players do."""
    hits = []
    for kind, patterns in NEVER.items():
        for pattern in patterns:
            if match := re.search(pattern, reply, re.IGNORECASE):
                hits.append(f'{kind}: "{match.group(0)}"')
                break
    if hits:
        return CheckResult("never list", False, "; ".join(hits))
    return CheckResult("never list", True, "no dice, rules, system or player actions")


def check_admits_invention(reply: str) -> CheckResult:
    """Whether the reply says which of its ideas it made up."""
    for pattern in INVENTION:
        if match := re.search(pattern, normalize(reply), re.IGNORECASE):
            return CheckResult("admits invention", True, f'says "{match.group(0)}"')
    return CheckResult("admits invention", False, "never says what it made up")
