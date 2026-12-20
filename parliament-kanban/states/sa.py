"""Parliament of South Australia: bills of the current session from the South
Australian Legislation site (one list page per letter), each bill's progress read
from the versions published for it: "As introduced in ...", "As received in ...",
"As passed both Houses". The site gives no dates or sponsors."""

import base64
import re
import string
from pathlib import Path
from urllib.parse import parse_qs, quote, unquote, urlsplit

import requests
from bs4 import BeautifulSoup

from .common import Bill, Board, clean, latest, parse_date, previous, slug
from .members import Member, attach, party_name

ROOT = "https://www.legislation.sa.gov.au"
LIST = (
    ROOT
    + "/legislation/bills/current?collection=sagov~sp-legsa-search&meta_resourceClass=bill"
    "&meta_resourceVersionType=current%20session&meta_resourceTitleAZ={letter}"
)
HOUSES = {"House of Assembly": "lower", "Legislative Council": "upper"}


def bill_links(html: str) -> dict[str, str]:
    """{title: bill page URL} from a letter page. Results link through a search
    redirect whose `url` parameter is the bill page."""
    soup = BeautifulSoup(html, "html.parser")
    out = {}
    for a in soup.find_all("a", href=True):
        href = a["href"]
        if "/s/redirect" in href:
            target = parse_qs(urlsplit(href).query).get("url", [""])[0]
        else:
            target = href
        if "/lz?path=/b/current/" in target:
            title = clean(a.get_text(" "))
            if title:
                out[title] = target
    return out


def sponsor_of(path: str) -> str | None:
    """Private members' bills end their path with the sponsor:
    '/b/current/summary offences (smart glasses) amendment bill 2026_hon robert simms mlc'.
    Government bills have no suffix."""
    name = path.rsplit("/", 1)[-1]
    if "_" not in name:
        return None
    who = name.split("_", 1)[1].strip()
    words = [w.upper() if w in ("mp", "mlc") else w.capitalize() for w in who.split()]
    return " ".join(words) or None


def parse_bill(html: str, title: str, url: str) -> Bill:
    soup = BeautifulSoup(html, "html.parser")
    text = re.sub(r"\s+", " ", soup.get_text(" "))
    introduced = re.search(
        r"As introduced in (House of Assembly|Legislative Council)", text
    )
    origin = HOUSES.get(introduced[1]) if introduced else None
    received = re.search(
        r"As received in (House of Assembly|Legislative Council)", text
    )
    passed_both = "As passed both Houses" in text or "As passed by both Houses" in text
    pdf = next(
        (
            a["href"]
            for a in soup.find_all("a", href=True)
            if a["href"].lower().endswith(".pdf")
        ),
        None,
    )
    if pdf and pdf.startswith("/"):
        pdf = ROOT + pdf
    here = {"lower": "House of Assembly", "upper": "Legislative Council"}
    if passed_both:
        stage = "Passed both houses"
    elif received:
        stage = f"In the {received[1]}"
    elif origin:
        stage = f"In the {here[origin]}"
    else:
        stage = None
    path = unquote(urlsplit(url).query.split("path=", 1)[-1])
    sponsor = sponsor_of(path)
    return Bill(
        id="sa-" + slug(path.rsplit("/", 1)[-1]),
        title=title,
        url=ROOT + "/lz?path=" + quote(path, safe="/()"),
        origin=origin,
        stage=stage,
        passed_origin=bool(received) or passed_both,
        passed_other=passed_both,
        pdf_url=pdf,
        introducer=sponsor,
        type="Private member's" if sponsor else "Government",
    )


def pdf_links(html: str) -> list[str]:
    """Every version's PDF, first (as introduced) to last."""
    soup = BeautifulSoup(html, "html.parser")
    links = []
    for a in soup.find_all("a", href=True):
        if a["href"].lower().endswith(".pdf"):
            href = ROOT + a["href"] if a["href"].startswith("/") else a["href"]
            if href not in links:
                links.append(href)
    return links


def first_reading(pdf: bytes) -> str | None:
    """'As introduced and read a first time, 26 November 2026' on a bill's cover."""
    import pymupdf

    with pymupdf.open(stream=pdf, filetype="pdf") as doc:
        text = clean(doc[0].get_text()) if len(doc) else ""
    m = re.search(r"read a first time,? (\d{1,2} [A-Z][a-z]+ \d{4})", text or "")
    return parse_date(m[1]) if m else None


def first_reading_at(get, url: str) -> str | None:
    try:
        return first_reading(get(url).content)
    except requests.HTTPError:  # a version listed but not published
        return None


MEMBERS = "https://membersapp.parliament.sa.gov.au/api/members"
MEMBER_PAGE = "https://www.parliament.sa.gov.au/Search/Member?type=member&id="
PHOTOS = Path(__file__).resolve().parents[1] / "assets" / "members" / "sa"
PHOTO_URL = "/parliament-kanban/assets/members/sa/"


def members(get) -> list[Member]:
    query = {
        "firstname": None,
        "lastname": None,
        "party": None,
        "house": None,
        "electorate": None,
        "portfolio": None,
        "parliament": None,
        "formerMembers": 1,
        "memberType": "current",
        "speakerPremierFilter": None,
    }
    rows = get.session.post(MEMBERS, json=query, timeout=60).json()
    return [
        Member(
            name=f"{clean(r['pm_FirstName'])} {clean(r['pm_LastName'])}",
            party=party_name(r.get("pp_name")),
            roles=[r["pm_Position"]]
            if r.get("pm_Position") and r["pm_Position"] != "Member"
            else [],
            url=MEMBER_PAGE + str(r["pm_Id"]),
        )
        for r in rows
    ]


def save_photo(get, member_url: str) -> str | None:
    """The member page embeds its photo as a data: URI, which can't be hotlinked,
    so keep a small copy in the site (once; it's reused after that)."""
    member_id = member_url.rsplit("=", 1)[-1]
    path = PHOTOS / f"{member_id}.jpg"
    if not path.exists():
        img = BeautifulSoup(get(member_url).text, "html.parser").find(
            "img", alt=re.compile(r"^Profile picture")
        )
        if not img or "base64," not in img.get("src", ""):
            return None
        import pymupdf

        pix = pymupdf.Pixmap(base64.b64decode(img["src"].split("base64,", 1)[1]))
        while pix.width > 240:
            pix.shrink(1)  # halves each side
        if pix.alpha:
            pix = pymupdf.Pixmap(pix, 0)
        PHOTOS.mkdir(parents=True, exist_ok=True)
        path.write_bytes(pix.tobytes("jpg", jpg_quality=80))
    return PHOTO_URL + path.name


def fetch(get) -> Board:
    links: dict[str, str] = {}
    for letter in string.ascii_uppercase:
        links.update(bill_links(get(LIST.format(letter=letter)).text))
    board = Board(
        code="sa",
        name="Parliament of South Australia",
        lower="House of Assembly",
        upper="Legislative Council",
        source_url=ROOT + "/legislation/bills/current",
        note="The South Australian Legislation site names a sponsor only for private members' bills, so government bills show no minister.",
    )
    before = previous("sa")
    for title, url in sorted(links.items()):
        html = get(url).text
        bill = parse_bill(html, title, url)
        pdfs = pdf_links(html)
        old = before.get(bill.id)
        if old and old.get("stage") == bill.stage and old.get("introduced"):
            # Same versions as last run: the dates on their covers haven't changed
            bill.introduced, bill.last_updated = old["introduced"], old["last_updated"]
        else:
            dates = [first_reading_at(get, pdf) for pdf in pdfs]
            bill.introduced = dates[0] if dates and dates[0] and pdfs else None
            bill.last_updated = latest(*dates)
        board.bills.append(bill)
    people = members(get)
    attach(board.bills, people)
    for bill in board.bills:
        if bill.introducer_url and not bill.photo:
            bill.photo = save_photo(get, bill.introducer_url)
    return board
