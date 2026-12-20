"""ACT Legislative Assembly (one house): the Assembly's Bills List report (Word
version: a table per outcome) for status and dates, and its Summary of Bills page
for who presented each bill and what it does."""

import io
import re
import zipfile
from xml.etree import ElementTree as ET

from bs4 import BeautifulSoup

from .common import Bill, Board, clean, latest, parse_date, slug
from .members import Member, attach, party_name
from .wikidata import fill_photos

ROOT = "https://www.parliament.act.gov.au"
BILLS = ROOT + "/parliamentary-business/in-the-chamber/bills"
W = "{http://schemas.openxmlformats.org/wordprocessingml/2006/main}"


def key(title: str) -> str:
    """Titles as the two pages both write them: no "[Act Citation: ...]", "No. 2" as
    "no 2", and plurals ignored ("Firearm Prohibition Orders" on one page is
    "Firearms Prohibition Orders" on the other)."""
    title = re.sub(r"\[Act Citation:.*?\]", " ", title, flags=re.IGNORECASE)
    words = re.sub(r"[^a-z0-9]+", " ", title.lower()).split()
    return " ".join(w[:-1] if len(w) > 3 and w.endswith("s") else w for w in words)


def docx_tables(data: bytes) -> list[list[list[str]]]:
    root = ET.fromstring(zipfile.ZipFile(io.BytesIO(data)).read("word/document.xml"))
    tables = []
    for tbl in root.iter(W + "tbl"):
        rows = []
        for tr in tbl.findall(W + "tr"):
            cells = []
            for tc in tr.findall(W + "tc"):
                paras = [
                    "".join(t.text or "" for t in p.iter(W + "t"))
                    for p in tc.iter(W + "p")
                ]
                cells.append(clean(" ".join(paras)) or "")
            rows.append(cells)
        tables.append(rows)
    return tables


def from_bills_list(tables: list[list[list[str]]]) -> list[Bill]:
    bills = []
    for rows in tables:
        if not rows:
            continue
        head = rows[0][0].lower()
        if head.startswith("before the assembly"):
            kind = "pending"
        elif head.startswith("bills passed"):
            kind = "passed"
        elif "negatived" in head or "withdrawn" in head or "discharged" in head:
            kind = "failed"
        else:
            continue  # committee inquiries repeat bills listed elsewhere
        for cells in rows[1:]:
            if len(cells) < 3 or not cells[0]:
                continue
            # The Bills List adds the Act's name once passed: "[Act Citation: ...]"
            title = clean(re.sub(r"\[Act Citation:.*?\]", "", cells[0])) or cells[0]
            flags = cells[1]
            introduced = parse_date(cells[2])
            other = [parse_date(c) for c in cells[3:]]
            bill = Bill(
                id="act-" + slug(title),
                title=title,
                url=BILLS,
                origin="lower",
                introduced=introduced,
                type="Private member's" if "PMB" in flags else "Government",
            )
            if kind == "passed":
                bill.passed_origin = bill.passed_other = True
                bill.stage = (
                    f"Passed, {cells[4]}" if len(cells) > 4 and cells[4] else "Passed"
                )
                bill.assent = (
                    other[2] if len(other) > 2 else None
                )  # notified on the Legislation Register
            elif kind == "failed":
                bill.failed = True
                bill.stage = (
                    "Negatived" if "negatived" in head else "Discharged or withdrawn"
                )
            else:
                bill.stage = "Before the Assembly"
            bill.last_updated = latest(introduced, *other)
            bills.append(bill)
    return bills


def presenter(text: str) -> str | None:
    """'Presented by Ms Cheyne (Attorney-General)—5 June 2026' -> 'Ms Cheyne (Attorney-General)'.
    With two presenters, or one on behalf of another, the first is who stood up."""
    m = re.match(r"Presented by (.+?)\s*(?:—|–|\s-\s)\s*\d", text)
    if not m:
        return None
    who = re.split(r"\s+(?:and|on behalf of)\s+(?=(?:Mr|Ms|Mrs|Miss|Dr|Mx)\b)", m[1])[0]
    who = clean(who)
    if who and who.count("(") > who.count(")"):  # the page sometimes drops the ")"
        who += ")"
    return who


def summaries(html: str) -> dict[str, dict]:
    """{title key: {url, presenter, date, summary}} from the Summary of Bills page."""
    soup = BeautifulSoup(html, "html.parser")
    out = {}
    for h4 in soup.find_all("h4"):
        title = clean(h4.get_text(" "))
        if not title or "Bill" not in title:
            continue
        link = h4.find("a", href=True)
        presented = h4.find_next("p")
        synopsis = presented.find_next("p") if presented else None
        who = presenter(clean(presented.get_text(" ")) or "") if presented else None
        text = clean(presented.get_text(" ")) or "" if presented else ""
        # "This bill was originally the ... [No. 2] and was divided by a resolution"
        parent = re.search(r"originally the (.+?) and was divided", text)
        if who is None and out.get(key(title), {}).get("presenter"):
            continue  # "[No. 2]" and its divided "(No 2)" share a key; keep the presented one
        out[key(title)] = {
            "url": link["href"] if link else None,
            "presenter": who,
            "parent": key(parent[1]) if parent and not who else None,
            "summary": clean(synopsis.get_text(" "))
            if synopsis and not synopsis.find("strong")
            else None,
        }
    # A bill split from another was presented by whoever presented that one
    for info in out.values():
        parent = info.pop("parent", None)
        if parent in out and not info["presenter"]:
            info["presenter"] = out[parent]["presenter"]
    return out


def fetch(get) -> Board:
    page = BeautifulSoup(get(BILLS + "/bills_list").text, "html.parser")
    docx = next(
        a["href"]
        for a in page.find_all("a", href=True)
        if a["href"].lower().endswith(".docx")
    )
    if docx.startswith("/"):
        docx = ROOT + docx
    bills = from_bills_list(docx_tables(get(docx).content))
    about = summaries(get(BILLS + "/summary_of_bills").text)
    for bill in bills:
        info = about.get(key(bill.title))
        if info:
            bill.introducer = info["presenter"]
            bill.summary = info["summary"]
            bill.url = info["url"] or bill.url
    board = Board(
        code="act",
        name="ACT Legislative Assembly",
        lower="Legislative Assembly",
        upper=None,
        source_url=BILLS,
    )
    board.bills = bills
    attach(board.bills, members(get))
    fill_photos(get, board.bills, ["Q6814365"])
    return board


def parse_members(html: str) -> list[Member]:
    """The current members table: photo and name, role, electorate, party."""
    found = []
    for row in BeautifulSoup(html, "html.parser").find_all("tr"):
        cells = row.find_all("td")
        link = cells[0].find("a", href=True) if cells else None
        if len(cells) < 3 or not link or "/members/current/" not in link["href"]:
            continue
        photo = link.find("img")
        role = cells[0].find("span")
        found.append(
            Member(
                name=clean(link.get_text(" ")),
                party=party_name(
                    "".join(cells[2].get_text().split()).replace("⬤", "")
                ),  # "⬤ I ndependent"
                photo=photo["src"] if photo else None,
                roles=[
                    clean(r)
                    for r in re.split(r",| and ", role.get_text(" "))
                    if clean(r)
                ]
                if role
                else [],
                url=link["href"],
            )
        )
    return found


def parse_former(html: str) -> list[Member]:
    """The former members table (no photos): name, assemblies, electorate, party."""
    found = []
    for row in BeautifulSoup(html, "html.parser").find_all("tr"):
        cells = row.find_all("td")
        if len(cells) < 4 or not cells[0].find("strong"):
            continue
        parties = [
            p
            for p in "".join(cells[3].get_text().split()).replace("then", "").split("⬤")
            if p.strip(", ")
        ]
        found.append(
            Member(
                name=clean(cells[0].get_text(" ")),
                party=party_name(parties[-1].strip(", "))
                if parties
                else None,  # the latest
                current=False,
            )
        )
    return found


def members(get) -> list[Member]:
    current = parse_members(get(ROOT + "/members/current").text)
    return current + parse_former(get(ROOT + "/members/former").text)
