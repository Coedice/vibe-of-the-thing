"""Parliament of Western Australia: the table of bills progress (the date of
every stage in both houses, and assent), plus each bill's own page for its
synopsis, current status and text.

Who carries a bill: a private member's bill page names its member. A government
bill page names no minister, so it is the minister holding the portfolio of the
Act it amends (the portfolio from the Act's page on legislation.wa.gov.au, its
holder from the Parliament's list of ministers)."""

import re
import sys
from urllib.parse import urljoin

from bs4 import BeautifulSoup

from .common import Bill, Board, clean, latest, parse_date, slug
from .members import Member, attach, party_name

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
    synopsis = re.search(
        r"Synopsis (.+?)(?: Private Members Bill introduced by .+?)? Status ", text
    )
    sponsor = re.search(r"Private Members Bill introduced by (.+?) Status ", text)
    # "Acts Amended by this Bill (Blue Bills)": "Mining Act 1978 - MUPA 1"
    amended = []
    heading = soup.find(string=re.compile(r"Acts Amended by this Bill"))
    if heading:
        for a in heading.find_all_next("a", href=True, limit=12):
            name = re.sub(r"\s+-\s+MUPA.*$", "", clean(a.get_text(" ")) or "")
            if re.search(r" Act \d{4}$", name):
                amended.append(name)
            elif amended:
                break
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
        "sponsor": wa_name(sponsor[1]) if sponsor else None,
        "amended": amended,
    }


def wa_name(text: str) -> str:
    """'Beckerling, Hon Jess' -> 'Jess Beckerling'."""
    surname, _, rest = clean(text).partition(",")
    rest = re.sub(r"\b(Hon|Dr|Mr|Mrs|Ms|Miss)\b\.?", "", rest)
    return clean(f"{rest} {surname}") or clean(text)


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
        introducer=extra.get("sponsor"),
        type="Private member's" if extra.get("sponsor") else None,
    )


def fetch(get) -> Board:
    board = Board(
        code="wa",
        name="Parliament of Western Australia",
        lower="Legislative Assembly",
        upper="Legislative Council",
        source_url=PROGRESS,
        note=(
            "A bill page names the member for a private member's bill but no minister for a government bill, so a "
            "government bill shows the minister holding the portfolio of the Act it amends; new Acts show no minister."
        ),
    )
    acts = ActIndex(get)
    for row in rows(get(PROGRESS).text):
        extra = details(get(row["url"]).text) if row["url"] else {}
        bill = to_bill(row, extra)
        if not bill.introducer:
            # A government bill: the minister for the first amended Act with a portfolio
            portfolio = next(
                filter(None, map(acts.portfolio, extra.get("amended", []))), None
            )
            if portfolio:
                bill.introducer = bill.introducer_role = portfolio
        board.bills.append(bill)
    people = members(get)
    attach(board.bills, people)
    profiles: dict[str, tuple] = {}
    for bill in board.bills:
        if bill.introducer_url:
            if bill.introducer_url not in profiles:
                profiles[bill.introducer_url] = member_profile(get, bill.introducer_url)
            photo, party = profiles[bill.introducer_url]
            bill.photo = bill.photo or photo
            bill.party = bill.party or party
    return board


LEGISLATION = "https://www.legislation.wa.gov.au/legislation/statutes.nsf/"


class ActIndex:
    """Act name -> its portfolio ('Minister for Mines and Petroleum'), from
    legislation.wa.gov.au's A-Z lists of Acts in force and each Act's page."""

    def __init__(self, get):
        self.get = get
        self.pages: dict[str, str] = {}  # act name (folded) -> page URL
        self.letters: set[str] = set()
        self.found: dict[str, str | None] = {}

    def page(self, act: str) -> str | None:
        letter = act[:1].lower()
        if letter.isalpha() and letter not in self.letters:
            self.letters.add(letter)
            try:
                html = self.get(f"{LEGISLATION}actsif_{letter}.html").text
            except Exception:  # noqa: BLE001 - a missing list means no portfolio
                html = ""
            for a in BeautifulSoup(html, "html.parser").select("a.citation[href]"):
                href = a["href"].split("&", 1)[0]
                self.pages[fold_act(a.get_text(" "))] = LEGISLATION + href
        return self.pages.get(fold_act(act))

    def portfolio(self, act: str) -> str | None:
        if act not in self.found:
            url = self.page(act)
            self.found[act] = None
            if url:
                try:
                    self.found[act] = act_portfolio(self.get(url).text, act)
                except Exception as error:  # noqa: BLE001 - no portfolio, no minister
                    print(f"wa: {act}: {error}", file=sys.stderr)
        return self.found[act]


def fold_act(name: str) -> str:
    return re.sub(r"[^a-z0-9]+", " ", name.lower()).strip()


def act_portfolio(html: str, act: str = "") -> str | None:
    """'<th>Portfolio:</th><td>Minister for Emergency Services</td>'. An Act shared
    between ministers ('Portfolios:', one a line) goes to the one whose portfolio
    shares most words with the Act's name: the Mining Act to Mines, not Finance."""
    soup = BeautifulSoup(html, "html.parser")
    th = soup.find("th", string=re.compile(r"^\s*Portfolios?:"))
    td = th.find_next("td") if th else None
    if not td:
        return None
    for br in td.find_all("br"):
        br.replace_with(";")
    names = [n for n in (clean(s) for s in td.get_text().split(";")) if n]
    if not names:
        return None
    stems = lambda text: {w[:3] for w in fold_act(text).split() if w not in COMMON}
    wanted = stems(act)
    return max(names, key=lambda n: len(stems(n) & wanted))  # ties: the first listed


COMMON = {"minister", "for", "and", "the", "of", "act", "amendment"}


MEMBER_LISTS = [
    "/parliament/memblist.nsf/WebCurrentMembLA",
    "/parliament/memblist.nsf/WebCurrentMembLC",
]
MINISTERS = "/Parliament/memblist.nsf/ScreenMembersWPolOffHod"


def member_url(href: str) -> str:
    href = href.replace("\\", "/")
    return ROOT + href if href.startswith("/") else href


def portfolios(text: str) -> list[str]:
    """'Deputy Premier; Treasurer; Minister for Transport; Sport and Recreation' ->
    ['Deputy Premier', 'Treasurer', 'Minister for Transport', 'Minister for Sport and
    Recreation']: after a 'Minister for', the rest are its portfolios too."""
    out, minister = [], False
    parts = [part for part in (clean(p.strip(" .")) for p in text.split(";")) if part]
    if parts and parts[0].startswith("Parliamentary Secretary"):
        # "Parliamentary Secretary to the Treasurer; Minister for Commerce": all of
        # them are whom they assist, not portfolios they hold
        return [
            p
            if p.startswith("Parliamentary Secretary")
            else f"Parliamentary Secretary to the {p}"
            for p in parts
        ]
    for part in parts:
        if part.startswith("Minister for"):
            minister = True
        elif minister and not re.match(
            r"(Premier|Deputy Premier|Treasurer|Attorney General|Leader)\b", part
        ):
            part = f"Minister for {part}"
        out.append(part)
    return out


def parse_member_list(html: str) -> list[Member]:
    found = []
    for a in BeautifulSoup(html, "html.parser").find_all("a", href=True):
        if "WAllMembersFlat2" not in a["href"].replace("\\", "/"):
            continue
        found.append(
            Member(name=clean(a.get_text(" ")) or "", url=member_url(a["href"]))
        )
    return found


def parse_ministers(html: str) -> dict[str, list[str]]:
    """Member page URL -> portfolios, from the current ministers table."""
    out = {}
    for row in BeautifulSoup(html, "html.parser").find_all("tr"):
        cells = row.find_all("td")
        link = cells[0].find("a", href=True) if len(cells) >= 2 else None
        if link:
            out[member_url(link["href"])] = portfolios(cells[1].get_text(" "))
    return out


def members(get) -> list[Member]:
    people: dict[str, Member] = {}
    for path in MEMBER_LISTS:
        for member in parse_member_list(get(ROOT + path).text):
            people.setdefault(member.url, member)
    for url, roles in parse_ministers(get(ROOT + MINISTERS).text).items():
        if url in people:
            people[url].roles = roles
    return list(people.values())


def member_profile(get, url: str) -> tuple[str | None, str | None]:
    """(photo URL, party) from a member's page."""
    try:
        soup = BeautifulSoup(get(url).text, "html.parser")
    except Exception:  # noqa: BLE001
        return None, None
    img = soup.find("img", alt=re.compile(r"Portrait of member"))
    photo = urljoin(url, img["src"]) if img and img.get("src") else None
    party = None
    for td in soup.find_all("td"):
        text = clean(td.get_text(" ")) or ""
        # The value cell ("Australian Labor Party"), not its label ("Party:")
        if (
            re.search(r"Party|Independent", text)
            and len(text) < 60
            and not text.endswith(":")
        ):
            party = party_name(text)
            break
    return photo, party
