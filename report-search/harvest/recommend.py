"""Find the recommendations in a report's text, by rules.

Policy documents mostly flag their recommendations, so three rules in order:

1. Numbered recommendations: "Recommendation 3: The Government should ..." (the
   text runs on until the next recommendation, a heading or a blank line).
2. Items in a recommendations section: the numbered or bulleted points under a
   heading like "Recommendations", "Summary of recommendations", "Our asks".
3. If neither finds anything: sentences that say who should do what, like "The
   Australian Government should ..." or "We recommend ...".

Every result keeps its page number. Nothing here guesses at meaning, so what it
finds can be traced to the page; what it misses is still in the full text.
"""

import itertools
import re
from collections import Counter
from dataclasses import dataclass

MAX_LENGTH = 700  # characters; longer runs are usually a whole section swallowed
MIN_LENGTH = 25


@dataclass
class Recommendation:
    text: str
    page: int  # 1-based
    rule: str  # "numbered", "section" or "sentence"


# ---------- Text clean-up ----------


# List markers, including the private-use glyphs Word exports for bullets.
# Dashes and asterisks only count with a space after ("-based" is a word wrapped).
GLYPHS = "•▪◦●■‣➢►✓\uf0b7\uf0a7\uf076\uf0d8"
# (A marker alone on its line, as PDFs often have it, starts the item on the next.)
MARKER = rf"(?:[{GLYPHS}]\s*|(?:[\-–*]|\(?\d{{1,2}}[.)]|\(?[a-z][.)])(?:\s+|$))"

ITEM_START = re.compile(rf"^(?:{MARKER}|recommendation\s+\d)", re.I)


def is_heading(line: str, previous: str, following: str) -> bool:
    """A short capitalised line between finished text and a new start: a
    heading, so it's a paragraph of its own and doesn't run into the text."""
    return (
        len(line.split()) <= 8
        and line[:1].isupper()
        and not line.endswith((".", ",", ";", ":", "-"))
        and (not previous or previous.endswith((".", ":", ";", "!", "?")))
        and (
            not following
            or following[:1].isupper()
            or bool(ITEM_START.match(following))
        )
    )


def paragraphs(page_text: str) -> list[str]:
    """A page's text as paragraphs: wrapped lines joined, hyphenation undone,
    blank lines, headings and list markers kept as boundaries."""
    lines = [raw.strip() for raw in page_text.splitlines()]
    out, current = [], []

    def flush():
        if current:
            out.append(" ".join(current))
            current.clear()

    for i, line in enumerate(lines):
        if not line:
            flush()
            continue
        following = lines[i + 1] if i + 1 < len(lines) else ""
        if current and ITEM_START.match(line):
            flush()
        if current and is_heading(line, current[-1], following):
            flush()
            out.append(line)
            continue
        if current and current[-1].endswith("-") and line[:1].islower():
            current[-1] = current[-1][:-1] + line
        else:
            current.append(line)
    flush()
    return [re.sub(r"\s+", " ", p).strip() for p in out if p.strip()]


def tidy(text: str) -> str:
    text = re.sub(rf"^\s*{MARKER}", "", text)
    text = re.sub(
        r"^\d{1,3}\s+(?=[a-z])", "", text
    )  # an endnote number before the text
    text = re.sub(r"\s*∙\s*", " • ", text)  # Grattan's inline sub-points
    text = re.sub(r"\s+", " ", text).strip(" ;")
    # Footnote markers stuck to words: "reform.12" -> "reform."
    # (Only after a letter, so "50,000" and "3.5 per cent" are left alone.)
    text = re.sub(r"(?<=[a-z])([.,;:)]?)\d{1,3}(?=\s|$)", r"\1", text)
    # Grattan's lettered endnotes ("supply,c") and trailing endnote numbers (". 225.")
    text = re.sub(r"(?<=[a-z][.,;])[a-z](?=\s|$)", "", text)
    text = re.sub(r"(?<=\.)\s+\d{1,3}\.?$", "", text)
    if len(text) > MAX_LENGTH:
        cut = text[:MAX_LENGTH].rsplit(". ", 1)[0]
        text = cut + "." if len(cut) > MIN_LENGTH else text[:MAX_LENGTH] + "…"
    return text


def looks_like_reference_page(text: str) -> bool:
    """Bibliographies and endnotes: full of URLs, years in brackets and "et al"."""
    hits = len(
        re.findall(r"https?://|\(\d{4}\)|et al\.|retrieved|accessed", text, re.I)
    )
    return hits > 12 or bool(
        re.match(
            r"\s*(?:references|bibliography|endnotes|notes)\s*$",
            text.split("\n", 1)[0],
            re.I,
        )
    )


DOT_LEADER = re.compile(r"(?:\.\s?){4,}\s*\d|…{2,}")


def looks_like_contents(text: str) -> bool:
    """A table of contents: headed "Contents", or full of dot leaders."""
    head = text.strip()[:200]
    return bool(re.match(r"(?:table of )?contents\b", head, re.I)) or (
        len(DOT_LEADER.findall(text)) >= 4
    )


# ---------- Rule 1: numbered ----------

NUMBERED = re.compile(
    r"^recommendations?\s+(\d{1,3}[a-z]?|[ivx]{1,5})\b\s*([:.\-–—)]?)\s*(.*)$", re.I
)


def numbered(pages: list[str]) -> list[Recommendation]:
    found: dict[str, Recommendation] = {}
    for number, text in enumerate(pages, 1):
        if looks_like_contents(text):
            continue
        paras = paragraphs(text)
        for i, para in enumerate(paras):
            match = NUMBERED.match(para)
            if not match:
                continue
            body = match.group(3)
            # "Recommendation 5 of the 2019 review ..." mentions one; a new one
            # has a separator, a capital, or nothing more on the line.
            if body and not match.group(2) and not body[:1].isupper():
                continue
            # "Recommendation 3" alone on a line: the text is the next paragraph.
            if (
                len(body) < MIN_LENGTH
                and i + 1 < len(paras)
                and not NUMBERED.match(paras[i + 1])
            ):
                body = (body + " " + paras[i + 1]).strip()
            body = tidy(body)
            key = match.group(1).lower()
            # A report lists its recommendations twice (summary and body): keep the
            # first full version of each number.
            if (
                len(body) >= MIN_LENGTH
                and key not in found
                and not re.search(r"\.{4,}|\s\d+$", body)
            ):
                found[key] = Recommendation(body, number, "numbered")
    return list(found.values()) if len(found) >= 1 else []


# ---------- Rule 2: recommendations section ----------

SECTION_HEADING = re.compile(
    r"^(?:\d+(?:\.\d+)*\s+)?(?:summary of |key |our |policy |list of )?"
    r"(?:recommendations|recommended actions|asks|our asks|policy asks|what (?:should|needs to) (?:be done|happen)|"
    r"calls? to action|the way forward|proposals for reform)\s*:?$",
    re.I,
)
ITEM = re.compile(rf"^{MARKER}\S")


def section_items(pages: list[str]) -> list[Recommendation]:
    out: list[Recommendation] = []
    seen: set[str] = set()
    for number, text in enumerate(pages, 1):
        if looks_like_contents(text):
            continue
        lines = [line.strip() for line in text.splitlines()]
        for i, line in enumerate(lines):
            if not SECTION_HEADING.match(line) or len(line) > 60:
                continue
            # Items follow the heading on this page (and often the next).
            following = [(number, p) for p in paragraphs("\n".join(lines[i + 1 :]))]
            if number < len(pages) and not looks_like_contents(pages[number]):
                following += [(number + 1, p) for p in paragraphs(pages[number])]
            items = 0
            for page, para in following:
                if ITEM.match(para):
                    item = tidy(para)
                    if (
                        len(item) >= MIN_LENGTH
                        and item.lower() not in seen
                        and not DOT_LEADER.search(item)
                    ):
                        seen.add(item.lower())
                        out.append(Recommendation(item, page, "section"))
                        items += 1
                elif items and len(para) < 80 and not para.endswith((".", ";", ",")):
                    break  # the next heading ends the list
                if items >= 40:
                    break
    return out


# ---------- Rule 3: sentences ----------

ACTOR = (
    r"(?:the\s+)?(?:australian|federal|commonwealth|state|territory|nsw|victorian|queensland|"
    r"[A-Z][a-z]+)?\s*(?:government|governments|parliament|minister|treasury|department|regulator|"
    r"policymakers|policy makers|councils?|authorit(?:y|ies)|agenc(?:y|ies)|commission|board|sector|"
    r"industry|employers|universities|schools|states)"
)
SENTENCE = re.compile(
    rf"(?:\b{ACTOR}\s+(?:should|must|needs? to|ought to)\s+(?!not be (?:seen|read|taken|interpreted))"
    rf"|\bwe\s+(?:recommend|urge|call on|propose)\b|\brecommends? that\b|\bit is recommended that\b)",
    re.I,
)


LEAD_LIMIT = 90  # the "who should do what" has to be the sentence's main clause
SUBORDINATE = re.compile(
    r"\b(?:that|which|whether|if|because|why|how|what|where|when|whereby)\b|\bnot intended\b",
    re.I,
)
DESCRIBING = re.compile(
    r"\b(?:should|must|needs? to|ought to)\s+(?:also\s+)?(?:(?:deal|cope|contend|grapple) with|be (?:aware|alert|mindful|noted|seen|read|taken|interpreted))\b",
    re.I,
)


def is_advice(sentence: str) -> bool:
    """Sentence rule: someone is told to do something, in the main clause.

    "The Australian Government should fund ..." and "As a first step, states should
    ..." count; "the research is not intended to say what the Government should do"
    and "governments must also deal with complexity" don't."""
    match = SENTENCE.search(sentence)
    if not match or "?" in sentence:
        return False
    lead = sentence[: match.start()]
    if match.start() > LEAD_LIMIT or SUBORDINATE.search(lead):
        return False
    return not DESCRIBING.search(sentence)


CITATION = re.compile(r"\([^()]*\b(?:19|20)\d{2}[a-z]?(?::\s?\d+)?\)")


def sentences(pages: list[str], limit: int = 40) -> list[Recommendation]:
    out: list[Recommendation] = []
    seen: set[str] = set()
    for number, text in enumerate(pages, 1):
        if looks_like_reference_page(text) or looks_like_contents(text):
            continue
        paras = paragraphs(text)
        for p, para in enumerate(paras):
            for sentence in re.split(r"(?<=[.!?])\s+(?=[A-Z“\"])", para):
                if not is_advice(sentence):
                    continue
                if re.search(
                    r"\b(?:if|whether|how|what|why)\b.{0,40}\b(?:should|must|needs? to)\b",
                    sentence,
                    re.I,
                ):
                    continue  # "asked whether / how the government should ..." isn't advice
                if re.search(
                    r"\b(?:provides|requires|states|stipulates) that\b|\b(?:section|subsection|paragraph|clause) \(?\d",
                    sentence,
                    re.I,
                ):
                    continue  # describing what a law says, not asking for anything
                if CITATION.search(sentence) or DOT_LEADER.search(sentence):
                    continue  # quoting the literature, or a contents line
                if sentence.rstrip().endswith(":"):
                    # "We recommend the following:" - the list is the recommendation.
                    points = list(itertools.takewhile(ITEM.match, paras[p + 1 : p + 9]))
                    if not points:
                        continue
                    sentence += (
                        " " + "; ".join(tidy(x).rstrip(".;") for x in points) + "."
                    )
                item = tidy(sentence)
                if MIN_LENGTH <= len(item) and item.lower() not in seen:
                    seen.add(item.lower())
                    out.append(Recommendation(item, number, "sentence"))
                if len(out) >= limit:
                    return out
    return out


def normalised(line: str) -> str:
    return re.sub(r"\d+", "#", re.sub(r"\s+", " ", line.strip().lower()))


def without_running_lines(pages: list[str]) -> list[str]:
    """Pages minus the headers and footers printed on most of them (the
    report's title, the organisation's name), page numbers ignored."""
    if len(pages) < 3:
        return pages
    counts: Counter[str] = Counter()
    for page in pages:
        counts.update({normalised(line) for line in page.splitlines()})
    running = {
        line
        for line, n in counts.items()
        if n >= 3
        and n >= 0.4 * len(pages)
        and len(line.split()) >= 2
        and not NUMBERED.match(line)
    }
    if not running:
        return pages
    return [
        "\n".join(line for line in page.splitlines() if normalised(line) not in running)
        for page in pages
    ]


def find(pages: list[str]) -> list[Recommendation]:
    """A report's recommendations, by the first rule that finds any."""
    pages = without_running_lines(pages)
    for rule in (numbered, section_items, sentences):
        found = rule(pages)
        if found:
            return found
    return []
