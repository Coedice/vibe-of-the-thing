"""Queensland Parliament (one house), from the Queensland Legislation site (the
Office of the Queensland Parliamentary Counsel): every bill introduced in the
current Parliament, matched to the Acts as passed, with who introduced each bill
taken from its statement of compatibility ("I, the Honourable Dale Last MP,
Minister for ..., make this statement").

The Parliament's own site has the detail this lacks (defeated bills, members'
photos), but it was closed for maintenance when this was written.
"""

import re
import sys

from .common import Bill, Board, clean, parse_date, previous, slug, today
from .members import display_name
from .wikidata import attach_from

ROOT = "https://www.legislation.qld.gov.au"
DATA = ROOT + "/projectdata"
PARLIAMENT = 58  # the 58th Parliament, from 28 October 2024

BILLS_QUERY = 'Repealed=N AND PrintType=("bill.first" OR "bill.firstnongovintro") AND ParliamentNo={n}'
ACTS_QUERY = "Repealed=N AND PrintType=act.new AND Year={year}?"


def records(get, expression: str) -> list[dict]:
    params = {
        "ds": "OQPC-BrowseDataSource",
        "start": 1,
        "count": 1000,
        "sortField": "publication.date",
        "sortDirection": "asc",
        "expression": expression,
        "subset": "browse",
        "collection": "",
    }
    return get(DATA, params=params).json().get("data") or []


def value(record: dict, key: str) -> str:
    field = record.get(key)
    return (field.get("__value__") if isinstance(field, dict) else field) or ""


def short_title(title: str) -> str:
    """A key that's the same for a bill and the Act it became:
    'Land Amendment Bill 2026*' and 'Land Amendment Act 2026' -> 'land amendment'.
    The year goes too: a bill of 2025 can become an Act of 2026."""
    title = re.sub(r"\*$", "", title.strip())
    title = re.sub(r"\b(Bill|Act)\b(\s+\d{4})?", " ", title)
    return re.sub(r"[^a-z0-9()]+", " ", title.lower()).strip()


def statement_author(pdf: bytes) -> tuple[str | None, str | None]:
    """(name, role) from a statement of compatibility's opening sentence."""
    import pymupdf

    with pymupdf.open(stream=pdf, filetype="pdf") as doc:
        text = clean(" ".join(doc[i].get_text() for i in range(min(2, len(doc))))) or ""
    return author(text)


def author(text: str) -> tuple[str | None, str | None]:
    m = re.search(r"\bI,\s+(.+?),\s+(.+?),?\s+make this statement", text)
    if not m:
        return None, None
    return display_name(m[1]), clean(m[2])


def to_bill(record: dict, acts: dict[str, dict]) -> Bill:
    bill_id = value(record, "id")  # "bill-2026-030"
    title = value(record, "title_v") or value(record, "title")
    act = acts.get(short_title(title))
    private = title.strip().endswith("*")
    introduced = parse_date(record.get("publication.date"))
    assent = parse_date(act.get("publication.date")) if act else None
    return Bill(
        id="qld-" + slug(bill_id),
        title=title.strip().rstrip("*").strip(),
        url=f"{ROOT}/view/html/bill.first/{bill_id}",
        origin="lower",
        stage="Assented" if act else "Before the Assembly",
        passed_origin=bool(act),
        passed_other=bool(act),
        assent=assent,
        introduced=introduced,
        last_updated=assent or introduced,
        type="Private member's" if private else "Government",
        pdf_url=f"{ROOT}/view/pdf/bill.first/{bill_id}",
    )


def fetch(get) -> Board:
    bills_data = records(get, BILLS_QUERY.format(n=PARLIAMENT))
    first_year = min(
        (int(value(r, "year") or 9999) for r in bills_data), default=today().year
    )
    acts: dict[str, dict] = {}
    for year in range(first_year, today().year + 1):
        for act in records(get, ACTS_QUERY.format(year=year)):
            acts.setdefault(short_title(value(act, "title")), act)
    before = previous("qld")
    board = Board(
        code="qld",
        name="Queensland Parliament",
        lower="Legislative Assembly",
        upper=None,
        source_url=ROOT + "/browse/bills",
        note=(
            "The Parliament's own site is closed for maintenance, and this source lists bills introduced and Acts passed "
            "but not bills that were defeated or withdrawn, so those stay in Pending. Members' parties and photos come from Wikidata and Wikipedia."
        ),
    )
    for record in bills_data:
        bill = to_bill(record, acts)
        old = before.get(bill.id)
        if old and old.get("introducer"):
            bill.introducer, bill.introducer_role = (
                old["introducer"],
                old.get("introducer_role"),
            )
        else:
            try:
                pdf = get(
                    f"{ROOT}/view/pdf/bill.first.hrc/{value(record, 'id')}"
                ).content
                bill.introducer, bill.introducer_role = statement_author(pdf)
            except Exception as error:  # noqa: BLE001 - no statement published yet
                print(
                    f"qld: no statement of compatibility for {bill.id}: {error}",
                    file=sys.stderr,
                )
        board.bills.append(bill)
    attach_from(get, board.bills, ["Q18526194"])
    return board
