"""Parliament of Victoria: bills from the Victorian Legislation site's search API
(the same one its Bills in Parliament page uses). Each record carries the bill's
progress through both houses as text, with dates."""

import re

from .common import Bill, Board, clean, latest, parse_date, slug, today
from .members import Member, attach, party_name

ROOT = "https://www.legislation.vic.gov.au"
SEARCH = (
    ROOT
    + "/api/tide/elasticsearch/content-legislation-vic-gov-au__production__sapi_node/_search"
)
HOUSES = {"Legislative Assembly": "lower", "Legislative Council": "upper"}
FAILED = {"Lapsed", "Defeated", "Withdrawn"}


def query(filters: list[dict], size: int = 500) -> dict:
    return {
        "_source": [
            "title",
            "url",
            "field_legislation_status",
            "rendered_item",
            "field_bill_parliament_term",
            "changed",
        ],
        "query": {
            "bool": {
                "filter": [
                    {"terms": {"type": ["bill"]}},
                    {"terms": {"field_node_site": [6]}},
                    *filters,
                ]
            }
        },
        "size": size,
        "sort": [{"changed": "desc"}],
    }


def sections(text: str) -> dict[str, str]:
    """The record's text split into its Assembly and Council parts."""
    out = {}
    parts = re.split(
        r"(Legislative Assembly Section|Legislative Council Section)", text
    )
    for marker, body in zip(parts[1::2], parts[2::2]):
        out["lower" if "Assembly" in marker else "upper"] = body
    return out


def to_bill(source: dict) -> Bill:
    title = clean(source["title"][0])
    status = (source.get("field_legislation_status") or [""])[0]
    text = re.sub(r"\s+", " ", (source.get("rendered_item") or [""])[0])
    start = re.search(
        r"Starting House (Legislative Assembly|Legislative Council)", text
    )
    origin = HOUSES.get(start[1]) if start else None
    other = "upper" if origin == "lower" else "lower"
    parts = sections(text)
    passed = {
        h: bool(
            re.search(
                r"Third reading completed \d{1,2}/\d{1,2}/\d{4} Passed",
                parts.get(h, ""),
            )
        )
        for h in ("lower", "upper")
    }
    introducer = re.search(
        r"Introduced by (.+?) First reading", parts.get(origin, "") if origin else text
    )
    first = re.search(
        r"First reading (\d{1,2}/\d{1,2}/\d{4})",
        parts.get(origin, "") if origin else text,
    )
    assent = re.search(r"Royal Assent given (\d{1,2}/\d{1,2}/\d{4})", text)
    dates = [parse_date(d) for d in re.findall(r"\b\d{1,2}/\d{1,2}/\d{4}\b", text)]
    house_name = {"lower": "Legislative Assembly", "upper": "Legislative Council"}
    if status and status != "In Parliament":
        stage = status
    elif origin and passed[origin]:
        stage = f"In the {house_name[other]}"
    elif origin:
        stage = f"In the {house_name[origin]}"
    else:
        stage = None
    who = clean(introducer[1]) if introducer else None
    return Bill(
        id="vic-" + slug(source["url"][0].rsplit("/", 1)[-1]),
        title=title,
        url=ROOT + re.sub(r"^/site-\d+", "", source["url"][0]),
        origin=origin,
        stage=stage,
        passed_origin=bool(origin and passed[origin])
        or status == "Passed and Assented to",
        passed_other=bool(origin and passed[other])
        or status == "Passed and Assented to",
        failed=status in FAILED,
        assent=parse_date(assent[1]) if assent else None,
        introduced=parse_date(first[1]) if first else None,
        last_updated=latest(*dates) or parse_date((source.get("changed") or [None])[0]),
        introducer=who,
        # Victoria's pages call ministers "Hon"; a bill brought in by anyone else
        # is a private member's bill
        type=("Government" if who.startswith("Hon ") else "Private member's")
        if who
        else None,
    )


def fetch(get) -> Board:
    post = get.session.post
    current = post(
        SEARCH,
        json=query([{"terms": {"field_bill_parliament_current": [True]}}]),
        timeout=60,
    ).json()
    hits = current["hits"]["hits"]
    note = None
    if not hits:
        year = today().year
        recent = post(
            SEARCH,
            json=query(
                [{"terms": {"field_bill_parliament_term": [str(year), str(year - 1)]}}]
            ),
            timeout=60,
        ).json()
        hits = recent["hits"]["hits"]
        note = (
            "No bills are before the new Parliament yet, so this shows the bills of the last two sitting years; "
            "those still unfinished at the election have lapsed."
        )
    board = Board(
        code="vic",
        name="Parliament of Victoria",
        lower="Legislative Assembly",
        upper="Legislative Council",
        source_url=ROOT + "/bills/in-parliament",
        note=note,
    )
    board.bills = [to_bill(h["_source"]) for h in hits]
    attach(board.bills, members(get))
    return board


MEMBERS = "https://www.parliament.vic.gov.au/api/search/members"
PHOTOS = "https://www.parliament.vic.gov.au"


def to_member(hit: dict, current: bool) -> Member:
    def membership(title):
        return next(
            (
                m["details"][0]
                for m in hit.get("memberships") or []
                if m["title"] == title and m["details"]
            ),
            None,
        )

    image = (hit.get("image") or {}).get("src")
    return Member(
        name=hit["title"],
        party=party_name(membership("Party")),
        photo=PHOTOS + image if image and image.startswith("/") else image,
        url=PHOTOS + hit["url"] if hit.get("url") else None,
        current=current,
    )


def members(get) -> list[Member]:
    """Sitting and former members: the 60th Parliament's ministers are former
    members now if they left at the election."""
    found = []
    for status in ("current", "former"):
        page = 1
        while True:
            result = get(
                MEMBERS,
                params={
                    "member-status": status,
                    "page": page,
                    "pageSize": 100,
                    "sortType": 2,
                },
            ).json()["result"]
            found += [to_member(hit, status == "current") for hit in result["hits"]]
            if not result["hits"] or page * 100 >= result["totalMatching"]:
                break
            page += 1
    return found
