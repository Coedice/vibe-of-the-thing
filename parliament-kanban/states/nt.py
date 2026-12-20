"""Legislative Assembly of the Northern Territory (one house), from the NT
Legislation site (Department of the Attorney-General and Justice): the current
Assembly's bills with when each was introduced and passed, and each bill's page
for its sponsor and status.

The Assembly's own site blocks automated access, so there are no member photos
or parties for the Territory.
"""

import re

from bs4 import BeautifulSoup

from .common import Bill, Board, clean, parse_date, previous, slug
from .wikidata import attach_from

ROOT = "https://legislation.nt.gov.au"
BY_SESSION = ROOT + "/en/LegislationPortal/Bills/By-Session"
FAILED = re.compile(
    r"negatived|defeated|withdrawn|discharged|lapsed|not proceeded", re.IGNORECASE
)


def rows(html: str) -> list[dict]:
    """The first table on By-Session is the current Assembly's:
    serial, bill (linked), introduced, passed, amended, remarks."""
    table = BeautifulSoup(html, "html.parser").find("table")
    found = []
    for tr in table.find_all("tr") if table else []:
        cells = tr.find_all("td")
        link = cells[2].find("a", href=True) if len(cells) > 6 else None
        if not link:
            continue
        href = link["href"].replace("&amp;", "&")
        found.append(
            {
                "serial": clean(cells[1].get_text()),
                "title": clean(link.get_text(" ")),
                "url": ROOT + "/" + href if href.startswith("~/") else href,
                "introduced": parse_date(cells[3].get_text()),
                "passed": parse_date(cells[4].get_text()),
                "remarks": clean(cells[6].get_text(" ")),
            }
        )
    return found


def details(html: str) -> dict:
    """Sponsor, status and its date, and the PDF, from a bill's page."""
    soup = BeautifulSoup(html, "html.parser")
    text = soup.get_text("\n", strip=True)
    start = text.find("\nDetails\n")
    text = text[start:] if start >= 0 else text

    def field(name):
        m = re.search(rf"\n{name}:\n(.*?)\n", text)
        value = m[1] if m else None
        # An empty field is followed straight by the next label ("Status:\nDate:")
        return (
            None
            if not value or re.fullmatch(r"[A-Z][a-z]+( [A-Z][a-z]+)?:", value)
            else value
        )

    pdf = next(
        (a["href"] for a in soup.find_all("a", href=True) if "BPDF" in a["href"]), None
    )
    pdf = pdf or next(
        (
            f["src"]
            for f in soup.find_all(["iframe", "embed"], src=True)
            if "BPDF" in f["src"]
        ),
        None,
    )
    return {
        "sponsor": field("Sponsor"),
        "status": field("Status"),
        "date": parse_date(field("Date")),
        "pdf": ROOT + pdf if pdf and pdf.startswith("/") else pdf,
    }


def to_bill(row: dict, info: dict) -> Bill:
    status = info.get("status") or ""
    failed = bool(FAILED.search(status))
    passed = bool(row["passed"]) and not failed
    return Bill(
        id="nt-" + slug(row["title"]),
        title=row["title"],
        url=row["url"],
        origin="lower",
        stage=status or ("Passed" if passed else "Before the Assembly"),
        passed_origin=passed,
        passed_other=passed,
        failed=failed,
        introduced=row["introduced"],
        last_updated=max(
            d for d in [row["introduced"], row["passed"], info.get("date")] if d
        )
        if row["introduced"]
        else None,
        introducer=info.get(
            "sponsor"
        ),  # "Mr Maley": the site gives only title and surname
        pdf_url=info.get("pdf"),
    )


def fetch(get) -> Board:
    before = previous("nt")
    board = Board(
        code="nt",
        name="Legislative Assembly of the Northern Territory",
        lower="Legislative Assembly",
        upper=None,
        source_url=BY_SESSION,
        note="The Assembly's own website blocks automated access, so members' parties and photos come from Wikidata and Wikipedia.",
    )
    for row in rows(get(BY_SESSION).text):
        old = before.get("nt-" + slug(row["title"]))
        if old and row["passed"] and old.get("passed_origin") and old.get("introducer"):
            # Passed last run too: its page has nothing new
            info = {
                "sponsor": old["introducer"],
                "status": old.get("stage"),
                "date": None,
                "pdf": old.get("pdf_url"),
            }
        else:
            info = details(get(row["url"]).text)
        board.bills.append(to_bill(row, info))
    attach_from(get, board.bills, ["Q26998278"])
    return board
