"""Members from Wikidata, for parliaments whose own member pages can't be read
(Queensland's site is down for maintenance; the Northern Territory and Western
Australian sites refuse automated requests).

Each member's seat in the parliament (P39) gives the dates and, when recorded, the
parliamentary group; their party (P102) fills in otherwise. The photo is the
Wikidata image (P18), or failing that the lead image of their Wikipedia article.
"""

import sys
from urllib.parse import quote

from .members import Member, attach, find, party_name

SPARQL = "https://query.wikidata.org/sparql"
WIKIPEDIA = "https://en.wikipedia.org/w/api.php"
# Wikimedia's robot policy asks automated clients to say who they are
HEADERS = {
    "User-Agent": "VibeOfTheThing-ParliamentKanban/1.0 (https://vibeofthething.com)"
}
SINCE = "2012-01-01"  # members who sat after this; older bills aren't on the boards

QUERY = """
SELECT ?p ?name ?img ?article ?start ?end ?group ?party ?partyStart WHERE {{
  VALUES ?pos {{ {positions} }}
  ?p p:P39 ?seat. ?seat ps:P39 ?pos.
  OPTIONAL {{ ?seat pq:P580 ?start }}
  OPTIONAL {{ ?seat pq:P582 ?end }}
  OPTIONAL {{ ?seat pq:P4100 ?g. ?g rdfs:label ?group. FILTER(LANG(?group) = "en") }}
  OPTIONAL {{ ?p p:P102 ?ps. ?ps ps:P102 ?pp. ?pp rdfs:label ?party. FILTER(LANG(?party) = "en")
             OPTIONAL {{ ?ps pq:P580 ?partyStart }} }}
  OPTIONAL {{ ?p wdt:P18 ?img }}
  OPTIONAL {{ ?article schema:about ?p; schema:isPartOf <https://en.wikipedia.org/> }}
  ?p rdfs:label ?name. FILTER(LANG(?name) = "en")
  FILTER(!BOUND(?end) || ?end > "{since}T00:00:00Z"^^xsd:dateTime)
}}"""


def value(row: dict, key: str) -> str | None:
    return row[key]["value"] if key in row else None


def commons_thumb(file_url: str, width: int = 240) -> str:
    """Wikidata gives Special:FilePath/<name>; ask Commons for a small copy."""
    return f"{file_url.replace('http://', 'https://')}?width={width}"


def lead_images(get, articles: list[str]) -> dict[str, str]:
    """Wikipedia article URL -> the article's lead image, 50 titles a request."""
    titles = {a.rsplit("/wiki/", 1)[1]: a for a in articles}
    out = {}
    names = list(titles)
    for i in range(0, len(names), 50):
        batch = names[i : i + 50]
        data = get(
            WIKIPEDIA,
            params={
                "action": "query",
                "format": "json",
                "prop": "pageimages",
                "piprop": "thumbnail",
                "pithumbsize": 240,
                "redirects": 1,
                "titles": "|".join(quote_title(t) for t in batch),
            },
            headers=HEADERS,
        ).json()["query"]
        # Map back through any normalisation and redirects
        back = {quote_title(t): t for t in batch}
        for step in ("normalized", "redirects"):
            for n in data.get(step, []):
                if n["from"] in back:
                    back[n["to"]] = back[n["from"]]
        for page in data.get("pages", {}).values():
            if "thumbnail" in page and page["title"] in back:
                out[titles[back[page["title"]]]] = page["thumbnail"]["source"]
    return out


def quote_title(title: str) -> str:
    from urllib.parse import unquote

    return unquote(title).replace("_", " ")


# Where the Liberals and Nationals sit as one party, members whose record names
# only the federal party belong to the merged one
MERGED = {
    "Q18526194": "Liberal National Party",  # Queensland
    "Q26998278": "Country Liberal Party",  # Northern Territory
}


def members(get, positions: list[str]) -> list[Member]:
    query = QUERY.format(positions=" ".join(f"wd:{p}" for p in positions), since=SINCE)
    rows = get(
        SPARQL,
        params={"query": query, "format": "json"},
        headers=HEADERS,
    ).json()["results"]["bindings"]
    people: dict[str, dict] = {}
    for row in rows:
        person = people.setdefault(
            value(row, "p"),
            {
                "name": value(row, "name"),
                "img": None,
                "article": None,
                "current": False,
                "group": None,
                "parties": {},
            },
        )
        person["img"] = person["img"] or value(row, "img")
        person["article"] = person["article"] or value(row, "article")
        # Sitting: a seat with no end date that started recently enough to be
        # this term (Wikidata leaves some long-gone members' end dates blank)
        if not value(row, "end") and (value(row, "start") or "") >= SINCE:
            person["current"] = True
            person["group"] = value(row, "group") or person["group"]
        if value(row, "party"):
            person["parties"][value(row, "party")] = value(row, "partyStart") or ""
    missing = [p["article"] for p in people.values() if not p["img"] and p["article"]]
    leads = lead_images(get, missing) if missing else {}
    merged = next((MERGED[p] for p in positions if p in MERGED), None)
    out = []
    for person in people.values():
        latest = max(person["parties"].items(), key=lambda kv: kv[1], default=(None,))[
            0
        ]
        photo = (
            commons_thumb(person["img"])
            if person["img"]
            else leads.get(person["article"])
        )
        out.append(
            Member(
                name=person["name"],
                party=merge(party_name(person["group"] or latest), merged),
                photo=photo,
                url=person["article"] and quote(person["article"], safe=":/%"),
                current=person["current"],
            )
        )
    return out


def merge(party: str | None, merged: str | None) -> str | None:
    return merged if merged and party in ("Liberal", "Nationals") else party


def attach_from(get, bills, positions: list[str]) -> None:
    """Match introducers against Wikidata's members; the board still publishes,
    without photos and parties, if Wikidata can't be reached."""
    try:
        attach(bills, members(get, positions))
    except Exception as error:  # noqa: BLE001 - extras, not the board itself
        print(f"wikidata: {error}", file=sys.stderr)


def fill_photos(get, bills, positions: list[str]) -> None:
    """Photos for introducers the parliament's own pages show without one (former
    members, mostly), from Wikidata and Wikipedia."""
    wanting = [b for b in bills if b.introducer and not b.photo]
    if not wanting:
        return
    try:
        people = members(get, positions)
    except Exception as error:  # noqa: BLE001 - extras, not the board itself
        print(f"wikidata: {error}", file=sys.stderr)
        return
    for bill in wanting:
        member = find(bill.introducer, people)
        if member and member.photo:
            bill.photo = member.photo
