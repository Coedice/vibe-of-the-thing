"""Members of each parliament, so a bill's introducer gets a name, party and photo.

A parliament module's `members(get) -> list[Member]` reads its parliament's own
member pages; `attach(bills, members)` then matches each bill's introducer, which
the bill pages give in different shapes: a full name ("Hon Robert Simms MLC"), a
title and surname ("Mr Steel (Treasurer)"), or only a portfolio ("Minister for
Justice, Corrections and Rehabilitation", "the Treasurer").
"""

import hashlib
import re
import sys
import unicodedata
from dataclasses import dataclass, field
from pathlib import Path
from urllib.parse import urlsplit

from .common import MINISTER, TITLES, Bill

# Party names as each parliament spells them -> the names in _data/parties.yml,
# which carry the logos and the board's party filters.
PARTIES = [
    (r"liberal national", "Liberal National Party"),
    (r"country liberal", "Country Liberal Party"),
    (r"labor", "Labor"),
    (r"liberal", "Liberal"),
    (r"national", "Nationals"),
    (r"green", "Greens"),
    (r"one nation", "One Nation"),
    (r"lambie", "Jacqui Lambie Network"),
    (r"katter", "Katter's Australian Party"),
    (r"legalise cannabis", "Legalise Cannabis"),
    (r"animal justice", "Animal Justice Party"),
    (r"libertarian|liberal democrat", "Libertarian"),
    (r"shooters", "Shooters, Fishers and Farmers"),
    (r"family first", "Family First"),
    (r"independent|^ind\b", "Independent"),
]


def party_name(text: str | None) -> str | None:
    if not text or "multiple parties" in text.lower():  # SA's label for a party-hopper
        return None
    lowered = text.lower()
    for pattern, name in PARTIES:
        if re.search(pattern, lowered):
            return name
    return text.strip() or None


@dataclass
class Member:
    name: str  # "Guy Barnett", as the parliament writes it, without honorifics
    party: str | None = None
    photo: str | None = None  # absolute URL, or a site path for a saved thumbnail
    roles: list[str] = field(default_factory=list)  # "Treasurer", "Minister for Health"
    url: str | None = None
    current: bool = True  # sitting now, rather than a former member

    def __post_init__(self):
        self.name = display_name(self.name)

    @property
    def words(self) -> list[str]:
        return bare_name(self.name).split()


def fold(text: str) -> str:
    """Lower case, no accents or punctuation: 'O’Byrne' -> 'obyrne'."""
    text = unicodedata.normalize("NFKD", text).encode("ascii", "ignore").decode()
    text = re.sub(r"[’'`.]", "", text.lower())
    return re.sub(r"[^a-z0-9 -]+", " ", text).strip()


def bare_name(text: str) -> str:
    """'Hon Robert Simms MLC' -> 'robert simms'; 'Mr Steel (Treasurer)' -> 'steel'."""
    text = re.sub(r"\(.*?\)", " ", text)
    words = [w for w in fold(text).split() if w not in TITLES and w != "honourable"]
    return " ".join(words)


def unshout(word: str) -> str:
    """'BEAZLEY' -> 'Beazley', 'McGURK' -> 'McGurk', "O'BRIEN" -> "O'Brien" (WA's
    lists set surnames in capitals)."""
    if (
        len(word) < 2
        or not word.isupper()
        and not re.match(r"^(Mc|Mac|O')[A-Z]{2,}", word)
    ):
        return word
    if m := re.match(r"^(Mc|MC|Mac|O')(.+)$", word):
        prefix = {"MC": "Mc"}.get(m[1], m[1])
        return prefix + m[2].capitalize()
    return "-".join(part.capitalize() for part in word.split("-"))


def display_name(text: str) -> str:
    """'The Hon. Benjamin Alan Carroll' -> 'Benjamin Alan Carroll',
    'Henry Peter Zwar (OBE)' -> 'Henry Peter Zwar', 'Peter George MP' -> 'Peter George'."""
    text = re.sub(r"\(.*?\)", " ", text)
    words = text.replace(",", " ").split()
    while words and words[0].lower().strip(".") in TITLES | {"honourable"}:
        words.pop(0)
    while words and words[-1].lower().strip(".") in TITLES | {
        "csc",
        "oam",
        "ao",
        "ac",
        "kc",
        "qc",
    }:
        words.pop()
    return " ".join(unshout(w) for w in words)


def role_of(text: str) -> str | None:
    """The portfolio in an introducer: 'Mr Steel (Treasurer)' -> 'Treasurer',
    'Minister for Health' -> 'Minister for Health', 'Peter George MP' -> None."""
    if m := re.search(r"\((.*?)\)", text):
        return m[1].strip()
    if MINISTER.search(text):
        return re.sub(r"^the\s+", "", text.strip(), flags=re.IGNORECASE)
    return None


def is_minister(role: str | None) -> bool:
    return bool(role and MINISTER.search(role) and "shadow" not in role.lower())


def same_first_name(a: str, b: str) -> bool:
    """Nick/Nicholas, Ben/Benjamin, Steve/Stephen, Danny/Daniel; not Jacinta/John."""
    return (
        a == b
        or a.startswith(b)
        or b.startswith(a)
        or (min(len(a), len(b)) >= 3 and a[:3] == b[:3])
    )


def find(introducer: str, members: list[Member]) -> Member | None:
    name = bare_name(introducer).split()
    role = role_of(introducer)
    if name and not MINISTER.search(" ".join(name)):
        candidates = [m for m in members if m.words and m.words[-1] == name[-1]]
        if len(name) > 1:
            candidates = [m for m in candidates if same_first_name(m.words[0], name[0])]
        # Several people of the same name over the years: prefer sitting members,
        # then ones whose record is modern enough to list a party
        for prefer in (lambda m: m.current, lambda m: m.party):
            if len(candidates) > 1 and any(map(prefer, candidates)):
                candidates = [m for m in candidates if prefer(m)]
        if len(candidates) == 1:
            return candidates[0]
    # No name matched: the introducer may be a bare portfolio ("Justice,
    # Corrections and Rehabilitation", with no "Minister for")
    role = role or introducer
    if role:
        wanted = fold(role)
        holders = [m for m in members if any(fold(r) == wanted for r in m.roles)]
        if not holders:
            # Portfolio names shift ("Minister for Environment" is now "... and
            # Climate Change"), and some pages drop the "Minister for"
            holders = [m for m in members if any(wanted in fold(r) for r in m.roles)]
        if len(holders) == 1:
            return holders[0]
    return None


def attach(bills: list[Bill], members: list[Member]) -> int:
    """Fill in each bill's introducer from the member list. Returns how many matched."""
    matched = 0
    for bill in bills:
        if not bill.introducer:
            continue
        member = find(bill.introducer, members)
        if not member:
            continue
        matched += 1
        role = role_of(bill.introducer)
        bill.introducer_role = role or bill.introducer_role
        # The bill's own wording of the name when it gives one in full ("Ben
        # Carroll"), otherwise the parliament's member record
        own = display_name(bill.introducer)
        bill.introducer = own if len(own.split()) > 1 and not role else member.name
        bill.party = member.party
        bill.photo = member.photo
        bill.introducer_url = member.url
        if bill.type is None and (
            is_minister(role) or any(map(is_minister, member.roles))
        ):
            # A minister carrying a bill makes it a Government bill
            bill.type = "Government"
    return matched


PHOTOS = Path(__file__).resolve().parents[1] / "assets" / "members"
PHOTO_URL = "/parliament-kanban/assets/members/"
# Wikimedia's robot policy asks automated clients to say who they are
WIKIMEDIA = {
    "User-Agent": "VibeOfTheThing-ParliamentKanban/1.0 (https://vibeofthething.com)"
}


def thumbnail(data: bytes) -> bytes:
    """A JPEG at most 240px wide, from any image the parliament serves."""
    import pymupdf

    pix = pymupdf.Pixmap(data)
    while pix.width > 240:
        pix.shrink(1)  # halves each side
    if pix.alpha:
        # Transparent portraits sit on white, not black
        pix = pymupdf.Pixmap(pymupdf.csRGB, pix)
        flat = pymupdf.Pixmap(pymupdf.csRGB, pix.irect, False)
        flat.set_rect(flat.irect, (255, 255, 255))
        doc = pymupdf.open()
        page = doc.new_page(width=pix.width, height=pix.height)
        page.insert_image(page.rect, pixmap=pix)
        pix = page.get_pixmap()
    return pix.tobytes("jpg", jpg_quality=80)


def save_photos(bills: list[Bill], code: str, get) -> None:
    """Keep a small copy of each member photo in the site rather than hotlinking
    the parliament's: smaller, and the board doesn't depend on their servers or
    their attitude to other sites' pages. Copies are kept between runs, and ones
    no bill uses any more are removed."""
    folder = PHOTOS / code
    folder.mkdir(parents=True, exist_ok=True)
    used = set()
    for bill in bills:
        if not bill.photo:
            continue
        if bill.photo.startswith(PHOTO_URL):
            used.add(bill.photo.rsplit("/", 1)[1])
            continue
        name = hashlib.sha1(bill.photo.encode()).hexdigest()[:16] + ".jpg"
        path = folder / name
        if not path.exists():
            host = urlsplit(bill.photo).netloc
            headers = (
                WIKIMEDIA if host.endswith(("wikimedia.org", "wikipedia.org")) else None
            )
            try:
                path.write_bytes(thumbnail(get(bill.photo, headers=headers).content))
            except Exception as error:  # noqa: BLE001 - keep the link instead
                print(f"{code}: photo {bill.photo}: {error}", file=sys.stderr)
                continue
        bill.photo = PHOTO_URL + f"{code}/{name}"
        used.add(name)
    for old in folder.glob("*.jpg"):
        if old.name not in used:
            old.unlink()
