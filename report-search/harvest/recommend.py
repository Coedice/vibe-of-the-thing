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

import re
from dataclasses import dataclass

MAX_LENGTH = 700  # characters; longer runs are usually a whole section swallowed
MIN_LENGTH = 25


@dataclass
class Recommendation:
    text: str
    page: int  # 1-based
    rule: str  # "numbered", "section" or "sentence"


# ---------- Text clean-up ----------


def paragraphs(page_text: str) -> list[str]:
    """A page's text as paragraphs: wrapped lines joined, hyphenation undone,
    blank lines and list markers kept as boundaries."""
    out, current = [], []
    for raw in page_text.splitlines():
        line = raw.strip()
        if not line:
            if current:
                out.append(" ".join(current))
                current = []
            continue
        starts_item = bool(
            re.match(
                r"^(?:[•▪◦●■\-–*]|\(?\d{1,2}[.)]|\(?[a-z][.)]|recommendation\s+\d)",
                line,
                re.I,
            )
        )
        if current and starts_item:
            out.append(" ".join(current))
            current = []
        if current and current[-1].endswith("-") and line[:1].islower():
            current[-1] = current[-1][:-1] + line
        else:
            current.append(line)
    if current:
        out.append(" ".join(current))
    return [re.sub(r"\s+", " ", p).strip() for p in out if p.strip()]


def tidy(text: str) -> str:
    text = re.sub(r"^\s*(?:[•▪◦●■\-–*]|\(?\d{1,2}[.)]|\(?[a-z][.)])\s*", "", text)
    text = re.sub(r"\s+", " ", text).strip(" ;")
    # Footnote markers stuck to words: "reform.12" -> "reform."
    text = re.sub(r"(?<=[a-z.,;)])\d{1,3}(?=\s|$)", "", text)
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


# ---------- Rule 1: numbered ----------

NUMBERED = re.compile(
    r"^recommendations?\s+(\d{1,3}[a-z]?|[ivx]{1,5})\b\s*[:.\-–—)]?\s*(.*)$", re.I
)


def numbered(pages: list[str]) -> list[Recommendation]:
    found: dict[str, Recommendation] = {}
    for number, text in enumerate(pages, 1):
        paras = paragraphs(text)
        for i, para in enumerate(paras):
            match = NUMBERED.match(para)
            if not match:
                continue
            body = match.group(2)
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
ITEM = re.compile(r"^(?:[•▪◦●■\-–*]|\(?\d{1,2}[.)]|\(?[a-z][.)])\s+\S")


def section_items(pages: list[str]) -> list[Recommendation]:
    out: list[Recommendation] = []
    seen: set[str] = set()
    for number, text in enumerate(pages, 1):
        lines = [line.strip() for line in text.splitlines()]
        for i, line in enumerate(lines):
            if not SECTION_HEADING.match(line) or len(line) > 60:
                continue
            # Items follow the heading on this page (and often the next).
            rest = "\n".join(lines[i + 1 :])
            if number < len(pages):
                rest += "\n" + pages[number]
            items = 0
            for para in paragraphs(rest):
                if ITEM.match(para):
                    item = tidy(para)
                    if len(item) >= MIN_LENGTH and item.lower() not in seen:
                        seen.add(item.lower())
                        out.append(Recommendation(item, number, "section"))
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


def sentences(pages: list[str], limit: int = 40) -> list[Recommendation]:
    out: list[Recommendation] = []
    seen: set[str] = set()
    for number, text in enumerate(pages, 1):
        if looks_like_reference_page(text):
            continue
        for para in paragraphs(text):
            for sentence in re.split(r"(?<=[.!?])\s+(?=[A-Z“\"])", para):
                if "?" in sentence or not SENTENCE.search(sentence):
                    continue
                if re.search(r"\b(?:if|whether)\b.{0,40}\bshould\b", sentence, re.I):
                    continue  # "asked whether the government should ..." reports a question
                item = tidy(sentence)
                if MIN_LENGTH <= len(item) and item.lower() not in seen:
                    seen.add(item.lower())
                    out.append(Recommendation(item, number, "sentence"))
                if len(out) >= limit:
                    return out
    return out


def find(pages: list[str]) -> list[Recommendation]:
    """A report's recommendations, by the first rule that finds any."""
    for rule in (numbered, section_items, sentences):
        found = rule(pages)
        if found:
            return found
    return []
