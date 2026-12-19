"""Tag recommendations and documents with policy topics, using the keyword lists
in topics.yml. No AI and no stemmer: a topic fires only because listed words
appear in the text, and explain() says which.

Matching rules (each term in topics.yml):
  - case-insensitive, whole words only;
  - a term written in capitals (NDIS, GST) must match in capitals;
  - the last word may take a plural "s" or "es", or "ies" for a consonant + y
    ("property" matches "properties");
  - a trailing * matches any ending;
  - a space or hyphen in a term matches a space or hyphen in the text, and a
    hyphen may also be missing ("co-operative" matches "cooperative").

Where terms overlap ("social housing" and "housing"), the longest match wins and
the shorter one is not counted again. A hit inside one of the topic's `not`
phrases is ignored.

Scoring: strong phrases are worth 3 points and other terms 1, per occurrence.
score() turns points into a density, points per 1000 words, counting any text
shorter than MIN_WORDS as MIN_WORDS long. So every sentence up to MIN_WORDS words
needs the same points to be tagged (one strong phrase, or three terms), and long
texts need proportionally more.
"""

import re
import unicodedata
from dataclasses import dataclass, field
from pathlib import Path

import yaml

STRONG = 3
TERM = 1
MIN_WORDS = 60

# A sentence needs 3 points in MIN_WORDS words: one strong phrase or three terms.
SENTENCE_THRESHOLD = STRONG * 1000 / MIN_WORDS
SENTENCE_LIMIT = 3
# A document needs 8 points per 1000 words for a topic, and gets at most 5.
DOCUMENT_THRESHOLD = 8.0
DOCUMENT_LIMIT = 5
# Texts longer than this are treated as documents by tag().
DOCUMENT_WORDS = 200
# A further topic is kept only if it scores at least this share of the top one,
# so a passing mention does not ride along with the main subject.
RELATIVE = 0.3

_HYPHENS = dict.fromkeys(map(ord, "‐‑‒−­"), "-")
_QUOTES = {ord("‘"): "'", ord("’"): "'", ord("“"): '"', ord("”"): '"'}
_WORD = re.compile(r"\w+")


@dataclass
class Topic:
    id: str
    name: str
    description: str = ""
    # (term as written, weight, compiled pattern)
    terms: list = field(default_factory=list)
    nots: list = field(default_factory=list)
    # Per term, lowercase text a match must contain (see literal_of).
    literals: list = field(default_factory=list)


def normalise(text):
    """Fold the Unicode hyphens and quotes that PDFs produce into ASCII ones."""
    text = unicodedata.normalize("NFKC", text or "")
    return text.translate(_HYPHENS).translate(_QUOTES)


def compile_term(term):
    """A regex for one topics.yml term, following the rules in the module docstring."""
    term = normalise(term).strip()
    prefix = term.endswith("*")
    if prefix:
        term = term[:-1]
    letters = [c for c in term if c.isalpha()]
    caps = len(letters) >= 2 and not any(c.islower() for c in letters)
    parts = [p for p in re.split(r"(\s+|-)", term) if p]
    out = []
    for part in parts:
        if part.isspace():
            out.append(r"[\s-]+")
        elif part == "-":
            out.append(r"[\s-]?")
        else:
            out.append(re.escape(part))
    if prefix:
        tail = r"\w*"
    elif re.search(r"[^aeiou]y$", parts[-1], re.IGNORECASE):
        # policy -> policies, property -> properties
        out[-1] = re.escape(parts[-1][:-1])
        tail = r"(?:y|ies)"
    else:
        tail = r"(?:e?s)?"
    pattern = r"(?<!\w)" + "".join(out) + tail + r"(?!\w)"
    return re.compile(pattern, 0 if caps else re.IGNORECASE)


def literal_of(term):
    """Lowercase text that any match of the term must contain, for a cheap check
    before running its regex: the longest word of it, less a final "y" that may
    become "ies"."""
    term = normalise(term).strip().rstrip("*")
    words = [w for w in re.split(r"[\s-]+", term) if w]
    if not words:
        return ""
    if re.search(r"[^aeiou]y$", words[-1], re.IGNORECASE):
        words[-1] = words[-1][:-1]
    return max(words, key=len).lower()


def load_topics(path=None):
    """Read topics.yml into Topic objects with compiled patterns, in file order."""
    path = Path(path) if path else Path(__file__).resolve().parent.parent / "topics.yml"
    data = yaml.safe_load(path.read_text(encoding="utf-8"))
    topics, seen = [], set()
    for t in data["topics"]:
        if t["id"] in seen:
            raise ValueError(f"duplicate topic id {t['id']!r}")
        seen.add(t["id"])
        terms = [(s, STRONG, compile_term(s)) for s in t.get("strong") or []]
        terms += [(s, TERM, compile_term(s)) for s in t.get("terms") or []]
        nots = [compile_term(s) for s in t.get("not") or []]
        literals = [literal_of(s) for s, _, _ in terms]
        topics.append(
            Topic(t["id"], t["name"], t.get("description", ""), terms, nots, literals)
        )
    return topics


def _hits(text, topic, lower=None):
    """Non-overlapping (start, end, weight, matched text) hits for one topic.

    lower is text.lower(), passed in when scoring many topics against one text.
    """
    if lower is None:
        lower = text.lower()
    found = []
    blocked = None
    for (_, weight, pattern), literal in zip(
        topic.terms, topic.literals or [""] * len(topic.terms)
    ):
        if literal not in lower:
            continue
        if blocked is None:
            blocked = [m.span() for p in topic.nots for m in p.finditer(text)]
        for m in pattern.finditer(text):
            s, e = m.span()
            if any(s < be and bs < e for bs, be in blocked):
                continue
            found.append((s, e, weight, m.group(0)))
    # Longest first, then strongest: a long phrase swallows the words inside it.
    found.sort(key=lambda h: (-(h[1] - h[0]), -h[2], h[0]))
    taken = []
    for h in found:
        if all(h[1] <= t[0] or t[1] <= h[0] for t in taken):
            taken.append(h)
    return sorted(taken)


def word_count(text):
    return len(_WORD.findall(text or ""))


def score(text, topics):
    """Points per 1000 words for every topic that has any hit, highest first.

    Texts shorter than MIN_WORDS count as MIN_WORDS long (see module docstring).
    """
    text = normalise(text)
    words = max(word_count(text), MIN_WORDS)
    lower = text.lower()
    scores = {}
    for topic in topics:
        points = sum(h[2] for h in _hits(text, topic, lower))
        if points:
            scores[topic.id] = points * 1000 / words
    return dict(sorted(scores.items(), key=lambda kv: -kv[1]))


def tag(text, topics, threshold=None, document=None):
    """Topic ids for a text, best first.

    A single recommendation gets at most SENTENCE_LIMIT topics; a whole document
    (more than DOCUMENT_WORDS words, or document=True) at most DOCUMENT_LIMIT,
    judged on density per 1000 words against DOCUMENT_THRESHOLD.
    """
    if document is None:
        document = word_count(text) > DOCUMENT_WORDS
    if threshold is None:
        threshold = DOCUMENT_THRESHOLD if document else SENTENCE_THRESHOLD
    limit = DOCUMENT_LIMIT if document else SENTENCE_LIMIT
    scores = score(text, topics)
    if not scores:
        return []
    top = next(iter(scores.values()))
    keep = [t for t, s in scores.items() if s >= threshold and s >= RELATIVE * top]
    return keep[:limit]


def explain(text, topics, topic_id):
    """The words that fired for one topic, in order of appearance, without repeats.

    For the site: "Tagged Housing: zoning, rental supply".
    """
    topic = next((t for t in topics if t.id == topic_id), None)
    if topic is None:
        raise KeyError(topic_id)
    out, seen = [], set()
    for _, _, _, matched in _hits(normalise(text), topic):
        key = " ".join(matched.lower().replace("-", " ").split())
        if key not in seen:
            seen.add(key)
            out.append(matched)
    return out
