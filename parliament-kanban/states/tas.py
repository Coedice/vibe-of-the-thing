"""Parliament of Tasmania: the current-bills list plus the annual lists of bills
introduced this year and last, each bill read from its own page (introducer and
the date of every stage in both houses)."""

import re
from urllib.parse import urljoin

from bs4 import BeautifulSoup

from .common import (
    Bill,
    Board,
    clean,
    government_if_minister,
    latest,
    parse_date,
    slug,
    today,
)
from .members import Member, attach, party_name

ROOT = "https://www.parliament.tas.gov.au"
LISTS = ["/bills", "/bills/bills-introduced-into-parliament-{year}"]
BILL_LINK = re.compile(r"/bills/bills(\d{4})/[a-z0-9-]+-\d+-of-\d{4}/?$")


def bill_links(html: str) -> list[str]:
    soup = BeautifulSoup(html, "html.parser")
    out = []
    for a in soup.find_all("a", href=True):
        href = a["href"].split("#")[0]
        if href.startswith("/"):
            href = ROOT + href
        if BILL_LINK.search(href) and href not in out:
            out.append(href)
    return out


def stages(soup: BeautifulSoup) -> dict[str, dict[str, str]]:
    """{'assembly': {'first reading': '2026-11-17', ...}, 'council': {...}}"""
    out = {"assembly": {}, "council": {}}
    for table in soup.find_all("table"):
        head = [
            c.get_text(" ", strip=True)
            for c in table.find_all("tr")[0].find_all(["td", "th"])
        ]
        if not head or "House of Assembly" not in head[0]:
            continue
        for row in table.find_all("tr")[1:]:
            cells = [c.get_text(" ", strip=True) for c in row.find_all(["td", "th"])]
            cells += [""] * (4 - len(cells))
            for house, (name, value) in zip(
                ("assembly", "council"), (cells[0:2], cells[2:4])
            ):
                name = re.sub(r"[*#]", "", name).strip().lower()
                if name:
                    out[house][name] = value.strip()
    return out


def parse_bill(html: str, url: str) -> tuple[Bill, int | None]:
    soup = BeautifulSoup(html, "html.parser")
    text = soup.get_text(" ")
    title = clean(soup.find("h1").get_text(" ")) if soup.find("h1") else None
    if not title or "Bill" not in title:
        title = (
            clean(re.sub(r"\s*\|.*$", "", soup.title.get_text())) if soup.title else url
        )
    parliament = re.search(r"introduced in the (\d+)(?:st|nd|rd|th) Parliament", text)
    introducer = re.search(r"Introduced by:\s*([^\n|]+?)\s+(?:Bill first|$)", text)
    st = stages(soup)
    ha, lc = st["assembly"], st["council"]
    ha_first, lc_first = (
        parse_date(ha.get("first reading")),
        parse_date(lc.get("first reading")),
    )
    origin = (
        "lower"
        if ha_first and (not lc_first or ha_first <= lc_first)
        else ("upper" if lc_first else None)
    )
    passed = {
        "lower": bool(parse_date(ha.get("third reading"))),
        "upper": bool(parse_date(lc.get("third reading"))),
    }
    negatived = parse_date(ha.get("negatived")) or parse_date(lc.get("negatived"))
    assent = parse_date(ha.get("royal assent"))
    pdf = next(
        (
            a["href"]
            for a in soup.find_all("a", href=True)
            if "as introduced" in a.get_text(" ").lower()
        ),
        None,
    )
    dated = [parse_date(v) for house in st.values() for v in house.values()]
    other = "upper" if origin == "lower" else "lower"
    house_name = {"lower": "House of Assembly", "upper": "Legislative Council"}
    if assent:
        stage = "Royal assent"
    elif negatived:
        stage = "Negatived"
    elif origin and passed[origin] and passed[other]:
        stage = "Passed both houses"
    elif origin and passed[origin]:
        stage = f"In the {house_name[other]}"
    elif origin:
        stage = f"In the {house_name[origin]}"
    else:
        stage = None
    bill = Bill(
        id="tas-" + slug(url.rstrip("/").rsplit("/", 1)[-1]),
        title=title,
        url=url,
        origin=origin,
        stage=stage,
        passed_origin=bool(origin and passed[origin]),
        passed_other=bool(origin and passed[other]),
        failed=bool(negatived),
        assent=assent,
        introduced=min((d for d in (ha_first, lc_first) if d), default=None),
        last_updated=latest(*dated),
        introducer=clean(introducer[1]) if introducer else None,
        # Government bills name the portfolio ("Minister for ..."); a bill
        # introduced by a named member is a private member's bill
        type=(government_if_minister(clean(introducer[1])) or "Private member's")
        if introducer
        else None,
        pdf_url=pdf,
    )
    return bill, int(parliament[1]) if parliament else None


def fetch(get) -> Board:
    year = today().year
    links: list[str] = []
    for path in LISTS:
        for y in [None] if "{year}" not in path else [year, year - 1]:
            for link in bill_links(get(ROOT + path.format(year=y)).text):
                if link not in links:
                    links.append(link)
    parsed = [parse_bill(get(link).text, link) for link in links]
    current = max((n for _, n in parsed if n), default=None)
    board = Board(
        code="tas",
        name="Parliament of Tasmania",
        lower="House of Assembly",
        upper="Legislative Council",
        source_url=ROOT + "/bills",
    )
    board.bills = [bill for bill, n in parsed if n is None or n == current]
    attach(board.bills, members(get))
    return board


MEMBER_LISTS = ["/house-of-assembly/currentmembers", "/legislative-council/members"]


def member_links(html: str, path: str) -> list[str]:
    soup = BeautifulSoup(html, "html.parser")
    links = []
    for a in soup.find_all("a", href=True):
        href = urljoin(ROOT, a["href"]).split("#")[0].rstrip("/")
        if (
            href.startswith(ROOT + path + "/")
            and href.count("/") == (ROOT + path).count("/") + 1
            and href not in links
        ):
            links.append(href)
    return links


def parse_member(html: str, url: str) -> Member | None:
    main = BeautifulSoup(html, "html.parser").find("main")
    heading = main.find("h1") if main else None
    if not heading:
        return None
    name = clean(heading.get_text(" "))
    if "," in name:  # Council pages: "Lovell, The Honourable Sarah Elizabeth"
        surname, rest = name.split(",", 1)
        name = f"{rest.strip()} {surname.strip()}"
    photo = main.find("img")
    party = None
    for para in main.find_all("p"):
        text = clean(para.get_text(" ")) or ""
        if m := re.match(r"(?:(.+?) )?member for ", text, re.IGNORECASE):
            # Council independents' pages just say "member for Montgomery"
            party = party_name(m[1]) if m[1] else "Independent"
            break
    roles = [clean(li.get_text(" ")) for li in main.select(".column ul li")]
    return Member(
        name=name,
        party=party,
        photo=urljoin(ROOT, photo["src"]) if photo and photo.get("src") else None,
        roles=[r for r in roles if r],
        url=url,
    )


def members(get) -> list[Member]:
    found = []
    for path in MEMBER_LISTS:
        for link in member_links(get(ROOT + path).text, path):
            if member := parse_member(get(link).text, link):
                found.append(member)
    return found
