"""Parliament of Western Australia: the table of bills progress (the date of
every stage in both houses, and assent), plus each bill's own page for its
synopsis, current status and text."""

import re

from bs4 import BeautifulSoup

from .common import Bill, Board, clean, latest, parse_date, slug

ROOT = "https://www.parliament.wa.gov.au"
PROGRESS = ROOT + "/Parliament/Bills.nsf/screenBillsProgress"
STAGES = [
    "1st Read",
    "2nd Read Hansard",
    "2nd Read Agreed",
    "Consid Detail",
    "Amend",
    "3rd Read",
]


def rows(html: str) -> list[dict]:
    """One dict per bill from the progress table."""
    soup = BeautifulSoup(html, "html.parser")
    table = soup.find("table")
    out = []
    for tr in table.find_all("tr")[1:]:
        cells = tr.find_all(["td", "th"])
        if len(cells) < 15:
            continue
        text = [c.get_text(" ", strip=True) for c in cells]
        link = cells[0].find("a", href=True)
        out.append(
            {
                "title": clean(text[0]),
                "number": text[1],
                "assembly": {s: parse_date(v) for s, v in zip(STAGES, text[2:8])},
                "council": {s: parse_date(v) for s, v in zip(STAGES, text[8:14])},
                "assent": parse_date(text[14]),
                "url": ROOT + link["href"]
                if link and link["href"].startswith("/")
                else (link["href"] if link else None),
            }
        )
    return out


def details(html: str) -> dict:
    soup = BeautifulSoup(html, "html.parser")
    text = re.sub(r"\s+", " ", soup.get_text(" "))
    synopsis = re.search(r"Synopsis (.+?) Status ", text)
    status = re.search(
        r" Status (.+?)(?: For details| Bill History| This Act| Royal Assent given| Sections? \d)",
        text,
    )
    pdf = next(
        (
            a["href"]
            for a in soup.find_all("a", href=True)
            if "as introduced" in a.get_text(" ").lower()
        ),
        None,
    )
    if pdf and pdf.startswith("/"):
        pdf = ROOT + pdf
    return {
        "summary": clean(synopsis[1]) if synopsis else None,
        "status": clean(status[1]) if status else None,
        "pdf": pdf,
    }


def to_bill(row: dict, extra: dict) -> Bill:
    la, lc = row["assembly"], row["council"]
    la_first, lc_first = la["1st Read"], lc["1st Read"]
    origin = (
        "lower"
        if la_first and (not lc_first or la_first <= lc_first)
        else ("upper" if lc_first else None)
    )
    passed = {"lower": bool(la["3rd Read"]), "upper": bool(lc["3rd Read"])}
    other = "upper" if origin == "lower" else "lower"
    status = extra.get("status") or ""
    return Bill(
        id="wa-" + slug(f"{row['number']}-{row['title']}"),
        title=row["title"],
        url=row["url"] or PROGRESS,
        origin=origin,
        stage=status or None,
        passed_origin=bool(origin and passed[origin]),
        passed_other=bool(origin and passed[other]),
        failed=bool(
            re.search(
                r"\b(?:defeated|negatived|withdrawn|discharged|lapsed)\b",
                status,
                re.IGNORECASE,
            )
        ),
        assent=row["assent"],
        introduced=min((d for d in (la_first, lc_first) if d), default=None),
        last_updated=latest(row["assent"], *la.values(), *lc.values()),
        summary=extra.get("summary"),
        pdf_url=extra.get("pdf"),
    )


def fetch(get) -> Board:
    board = Board(
        code="wa",
        name="Parliament of Western Australia",
        lower="Legislative Assembly",
        upper="Legislative Council",
        source_url=PROGRESS,
    )
    for row in rows(get(PROGRESS).text):
        extra = details(get(row["url"]).text) if row["url"] else {}
        board.bills.append(to_bill(row, extra))
    return board
