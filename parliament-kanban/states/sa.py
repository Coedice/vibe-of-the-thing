"""Parliament of South Australia: bills of the current session from the South
Australian Legislation site (one list page per letter), each bill's progress read
from the versions published for it: "As introduced in ...", "As received in ...",
"As passed both Houses". The site gives no dates or sponsors."""

import re
import string
from urllib.parse import parse_qs, quote, unquote, urlsplit

from bs4 import BeautifulSoup

from .common import Bill, Board, clean, slug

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
        note="The South Australian Legislation site publishes each bill's versions but not their dates, and names a sponsor only for private members' bills.",
    )
    board.bills = [
        parse_bill(get(url).text, title, url) for title, url in sorted(links.items())
    ]
    return board
