"""ACT Legislative Assembly (one house): the Assembly's Bills List report (Word
version: a table per outcome) for status and dates, and its Summary of Bills page
for who presented each bill and what it does."""

import io
import re
import zipfile
from xml.etree import ElementTree as ET

from bs4 import BeautifulSoup

from .common import Bill, Board, clean, latest, parse_date, slug

ROOT = "https://www.parliament.act.gov.au"
BILLS = ROOT + "/parliamentary-business/in-the-chamber/bills"
W = "{http://schemas.openxmlformats.org/wordprocessingml/2006/main}"


def key(title: str) -> str:
    return re.sub(r"[^a-z0-9]+", " ", title.lower()).strip()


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
            title = cells[0].strip()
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
        who = (
            re.match(
                r"Presented by (.+?)\s*[—-]\s*(.+)$",
                clean(presented.get_text(" ")) or "",
            )
            if presented
            else None
        )
        out[key(title)] = {
            "url": link["href"] if link else None,
            "presenter": clean(who[1]) if who else None,
            "summary": clean(synopsis.get_text(" "))
            if synopsis and not synopsis.find("strong")
            else None,
        }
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
    return board
