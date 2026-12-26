"""Build the data files for History Chart.

Office holders and elections come from Wikipedia's lists, the statistics from the
ABS (Data API and Historical Population, 2021) and the PBO's historical fiscal data.
Each part is checked before it is written. A part that fails keeps its old file,
and the script exits non-zero so the scheduled workflow shows the failure.

Run with `make history-chart` (or `uv run python history-chart/build_data.py`).
Pass part names to build only some of them: offices, elections, metrics.
"""

from __future__ import annotations

import csv
import html
import io
import itertools
import json
import re
import sys
import time
from datetime import date, datetime
from pathlib import Path

import openpyxl
import pandas as pd
import requests
from bs4 import BeautifulSoup

HERE = Path(__file__).resolve().parent
DATA = HERE / "data"
USER_AGENT = "vibe-of-the-thing data build (https://vibeofthething.com)"
WIKI_API = "https://en.wikipedia.org/w/api.php"
ABS_API = "https://data.api.abs.gov.au/rest/data/"
# The Parliament's own Parliamentary Handbook.
HANDBOOK = "https://handbook.aph.gov.au"
HANDBOOK_API = "https://handbookapi.aph.gov.au/api/"
ABS_HISTORICAL = (
    "https://www.abs.gov.au/statistics/people/population/historical-population/2021/"
)
PBO_URL = "https://130.162.198.184/vott/pbo/historical-fiscal-data.xlsx"
PBO_SOURCE = (
    "https://www.pbo.gov.au/publications-and-data/data-and-tools/data-portal/"
    "historical-fiscal-data"
)

STATES = {
    "NSW": "List_of_premiers_of_New_South_Wales",
    "VIC": "List_of_premiers_of_Victoria",
    "QLD": "Premier_of_Queensland",
    "SA": "List_of_premiers_of_South_Australia",
    "WA": "Premier_of_Western_Australia",
    "TAS": "Premier_of_Tasmania",
    "NT": "Chief_Minister_of_the_Northern_Territory",
    "ACT": "Chief_Minister_of_the_Australian_Capital_Territory",
}
# Each state's premiers go back before 1890; the territories got self-government
# (and chief ministers) in 1978 and 1989.
FIRST_YEAR = {"NT": 1978, "ACT": 1989}

# Party labels as Wikipedia writes them, mapped to the names the page shows.
# Labels not listed are kept as written.
PARTY_ALIASES = {
    "Australian Labor Party": "Labor",
    "Labour": "Labor",
    "Federal Labor": "Labor",
    "Liberal Party": "Liberal",
    "Liberal Liberal and Country": "Liberal",
    "Liberal and Country Liberal": "Liberal and Country",
    "Liberal and Country League (LCL)": "Liberal and Country League",
    "LCL": "Liberal and Country League",
    "Liberal National Party": "Liberal National",
    "Liberal National Party of Queensland": "Liberal National",
    "LNP": "Liberal National",
    "Nationals": "National",
    "National Party": "National",
    "Country/National": "National",
    "Country Party": "Country",
    "CPNP": "Country and Progressive National",
    "Nationalist Party": "Nationalist",
    "UAP": "1931 United Australia",
    "United Australia Party": "1931 United Australia",
    # Clive Palmer's United Australia Party (2013) took the name later.
    "United Australia": "1931 United Australia",
    "Commonwealth Liberal Party": "Commonwealth Liberal",
    "Free Trade Party": "Free Trade",
    "Anti-Socialist": "Free Trade",
    "Protectionist Party": "Protectionist",
    "Kidston; Liberal": "Kidstonite",
    "CLP": "Country Liberal",
    "Country Liberal Party": "Country Liberal",
    "TL": "Labor",
    "Territory Labor": "Labor",
    "Nonpartisan": "Independent",
    "Non-partisan": "Independent",
    "None": "Independent",
}

# Wikipedia colours each row of its office-holder lists by party, and the build reads
# those (so a name reused by different parties over time still gets the right one).
# These are the same colours, from Wikipedia's Module:Political_party, for terms
# whose row can't be matched, such as Billy Hughes's later parties.
PARTY_COLOURS = {
    "Labor": "#E03A40",
    "United Labor": "#E03A40",
    "Lang Labor": "#E2725B",
    "National Labor": "#8B0000",
    "Liberal": "#1C4F9C",
    "Liberal National": "#1456F1",
    "Country Liberal": "#FF7F00",
    "Liberal and Country": "#080CAB",
    "Liberal and Country League": "#0095B6",
    "Country": "#008000",
    "National": "#008000",
    "United Country": "#006644",
    "Country and Progressive National": "#008B8B",
    "Nationalist": "#6495ED",
    "1931 United Australia": "#2A2A80",
    "Commonwealth Liberal": "#8CB4D2",
    "Free Trade": "#FFD425",
    "Protectionist": "#3198FF",
    "Liberal Reform": "#00CED1",
    "Liberal Federation": "#0000FF",
    "Liberal Union": "#0000FF",
    "Liberal League": "#8CB4D2",
    "Liberal & Democratic Union": "#0000FF",
    "Ministerial": "#00008B",
    "Independent": "#DCDCDC",
}
# Colours set here win over Wikipedia's. National Labor (Hughes's 1916 breakaway)
# is dark red, so it reads as a Labor offshoot.
COLOUR_OVERRIDES = {"National Labor": "#8B0000"}
# The Liberals of the 1909 Fusion and their state branches, which Wikipedia colours
# light blue, are named apart from today's Liberal Party (founded 1944).
FUSION_LIBERAL = "1909 Liberal"

NAMED_COLOURS = {"darkblue": "#00008B", "red": "#FF0000", "green": "#008000"}

# Prime ministers whose party or coalition changed part way through a term. Wikipedia
# shows these as one row, so the splits are set here.
PM_SPLITS = {
    ("Billy Hughes", "1915-10-27"): [
        ("1915-10-27", "Labor", False),
        ("1916-11-14", "National Labor", False),
        ("1917-02-17", "Nationalist", False),
    ],
    ("Joseph Lyons", "1932-01-06"): [
        ("1932-01-06", "1931 United Australia", False),
        ("1934-11-09", "1931 United Australia", True),
    ],
    ("Robert Menzies", "1939-04-26"): [
        ("1939-04-26", "1931 United Australia", False),
        ("1940-03-14", "1931 United Australia", True),
    ],
}


def log(message: str) -> None:
    print(message, file=sys.stderr)


def get(url: str, *, retries: int = 3, **kwargs) -> requests.Response:
    headers = {"User-Agent": USER_AGENT, **kwargs.pop("headers", {})}
    for attempt in range(retries):
        try:
            response = requests.get(url, headers=headers, timeout=90, **kwargs)
            response.raise_for_status()
            return response
        except requests.RequestException as error:
            if attempt == retries - 1:
                raise
            log(f"  retrying {url}: {error}")
            time.sleep(2 ** (attempt + 1))
    raise AssertionError("unreachable")


# ---------------------------------------------------------------- Wikipedia


_PAGES: dict[str, str] = {}


def wiki_html(page: str) -> str:
    if page not in _PAGES:
        response = get(
            WIKI_API,
            params={
                "action": "parse",
                "prop": "text",
                "format": "json",
                "formatversion": 2,
                "redirects": 1,
                "page": page,
            },
        )
        _PAGES[page] = response.json()["parse"]["text"]
        time.sleep(1)
    return _PAGES[page]


def wiki_tables(page: str) -> list[pd.DataFrame]:
    tables = pd.read_html(io.StringIO(wiki_html(page)))
    for table in tables:
        table.columns = [
            " / ".join(dict.fromkeys(str(x) for x in c))
            if isinstance(c, tuple)
            else str(c)
            for c in table.columns
        ]
    return tables


BACKGROUND = re.compile(
    r"background(?:-color)?\s*:\s*(#[0-9A-Fa-f]{6}|#[0-9A-Fa-f]{3}|[a-z]+)"
)


def row_colours(page: str) -> list[tuple[str, str, str, list[tuple[str, str]]]]:
    """Each table row's party colour, with the row's first full date (the day the
    term began), its text and its links, as (start, text, colour, [(text, page)])."""
    soup = BeautifulSoup(wiki_html(page), "html.parser")
    found = []
    for row in soup.select("table.wikitable tr"):
        colour = None
        for cell in row.find_all(["td", "th"], recursive=False):
            match = BACKGROUND.search(cell.get("style", ""))
            if match:
                colour = match.group(1).lower()
                colour = NAMED_COLOURS.get(colour, colour)
                break
        if colour and not colour.startswith("#"):
            colour = None
        if colour and len(colour) == 4:
            colour = "#" + "".join(c * 2 for c in colour[1:])
        text = clean(row.get_text(" "))
        for day in re.findall(r"\d{1,2} [A-Z][a-z]+ \d{4}", text):
            try:
                start = parse_date(day)
            except ValueError:
                continue
            links = [
                (a.get_text(" ", strip=True), a["title"])
                for a in row.find_all("a", title=True)
                if a.get("href", "").startswith("/wiki/")
            ]
            found.append((start, text, colour.upper() if colour else None, links))
            break
    return found


def colour_terms(terms: list[dict], page: str, label: str) -> None:
    """Give each term its party colour (the colour of its row on Wikipedia, or the
    party's usual colour when the row can't be matched) and the person's page, from
    the row's link to them."""
    rows = row_colours(page)
    missing = []
    matched = 0
    pages: dict[str, str] = {}
    for term in terms:
        surname = term["name"].split()[-1]
        row = None
        if not term.get("split"):
            row = next(
                (r for r in rows if r[0] == term["start"] and surname in r[1]), None
            )
        matched += row is not None
        colour = (row and row[2]) or PARTY_COLOURS.get(term["party"])
        # One colour per party everywhere: the state lists shade some parties a
        # little differently from the national one. "Liberal" before 1944 means
        # other, older parties, so those keep their row's colour.
        if term["party"] in PARTY_COLOURS and (
            term["party"] != "Liberal" or term["start"] >= "1944-10"
        ):
            colour = PARTY_COLOURS[term["party"]]
        colour = COLOUR_OVERRIDES.get(term["party"], colour)
        if colour is None:
            missing.append(f"{term['name']} ({term['party']})")
        if (
            term["party"] == "Liberal"
            and colour == "#8CB4D2"
            and term["start"] >= "1909"
        ):
            term["party"] = FUSION_LIBERAL
        term["colour"] = colour
        term.pop("split", None)
        if row:
            person = next((t for text, t in row[3] if surname in text), None)
            if person:
                pages[term["name"]] = person
    for term in terms:
        if term["name"] in pages:
            term["wiki"] = pages[term["name"]]
    if missing:
        raise ValueError(f"{label}: no colour for {', '.join(missing)}")
    log(f"  {matched} of {len(terms)} coloured from their row")
    if matched < len(terms) * 0.6:
        raise ValueError(f"{label}: only {matched} of {len(terms)} rows matched")


def link_terms(terms: list[dict], page: str) -> None:
    """Each office holder's Wikipedia page, from the link in their row."""
    rows = row_colours(page)
    for term in terms:
        surname = term["name"].split()[-1]
        row = next((r for r in rows if r[0] == term["start"] and surname in r[1]), None)
        person = row and next((t for text, t in row[3] if surname in text), None)
        if person:
            term["wiki"] = person


def wiki_url(page: str) -> str:
    return "https://en.wikipedia.org/wiki/" + page


FOOTNOTE = re.compile(r"\[[^\]]*\]")


def clean(text) -> str:
    if text is None or (isinstance(text, float) and pd.isna(text)):
        return ""
    return re.sub(r"\s+", " ", FOOTNOTE.sub("", str(text))).strip()


def parse_date(text) -> str | None:
    """'1 January 1901' to '1901-01-01'. Incumbent, blank or a dash gives None."""
    text = clean(text)
    if not text or text.lower() in {"incumbent", "—", "-", "present"}:
        return None
    match = re.search(r"(\d{1,2}) ([A-Z][a-z]+) (\d{4})", text)
    if not match:
        raise ValueError(f"Unreadable date: {text!r}")
    return datetime.strptime(" ".join(match.groups()), "%d %B %Y").date().isoformat()


TITLES = re.compile(
    r"^(?:The Hon\.? |Sir |Dame |Lord |General |Major General |Lieutenant General |"
    r"Air Chief Marshal |Admiral |Field Marshal |Prince |Dr\.? )+"
)
PEERAGE = re.compile(
    r"(?:\d+(?:st|nd|rd|th) )?(?:Earl|Baron|Viscount|Marquess) (?:of )?(\w+(?: L'\w+)?)"
)


def person_name(text) -> str:
    """The person's name, without birth years, seat or titles."""
    text = clean(text)
    peer = PEERAGE.search(text)
    if peer:
        return "Lord " + peer.group(1)
    text = re.split(
        r" \(| MP for| MLA for| MHA for| MLC for| Councillor| MP,| born | MLA$| MLA ",
        text,
    )[0]
    return TITLES.sub("", text).strip()


def party_name(text) -> str:
    text = clean(text).replace("(Coalition)", "").strip()
    # 'Liberal Union (until 1923) Liberal Federation (from 1923)': the first one.
    text = re.split(r" \((?:until|from) ", text)[0].strip()
    if not text or text.lower() == "nan":
        return "Independent"
    return PARTY_ALIASES.get(text, text)


def split_pms(terms: list[dict]) -> list[dict]:
    out = []
    for term in terms:
        splits = PM_SPLITS.get((term["name"], term["start"]))
        if not splits:
            out.append(term)
            continue
        ends = [s[0] for s in splits[1:]] + [term["end"]]
        for i, ((start, party, coalition), end) in enumerate(zip(splits, ends)):
            piece = {"name": term["name"], "start": start, "end": end, "party": party}
            if coalition:
                piece["coalition"] = True
            if i:
                piece["split"] = True  # Wikipedia has no row of its own for this part
            out.append(piece)
    return out


def find_column(table: pd.DataFrame, *needles: str, skip: tuple[str, ...] = ()) -> str:
    for column in table.columns:
        lowered = column.lower()
        if any(n in lowered for n in needles) and not any(s in lowered for s in skip):
            return column
    raise KeyError(f"No column like {needles} in {list(table.columns)}")


def office_table(tables: list[pd.DataFrame], min_rows: int = 10) -> pd.DataFrame:
    for table in tables:
        columns = " ".join(table.columns).lower()
        if ("took office" in columns or "term start" in columns) and len(
            table
        ) > min_rows:
            return table
    raise ValueError("No table of office holders found")


def terms_from(table: pd.DataFrame, *, with_party: bool) -> list[dict]:
    name_col = find_column(table, "name", "premier", skip=("ministry",))
    start_col = find_column(table, "took office", "term start")
    end_col = find_column(table, "left office", "term end")
    party_cols = [c for c in table.columns if "party" in c.lower()]
    terms: list[dict] = []
    seen = set()
    for _, row in table.iterrows():
        try:
            start = parse_date(row[start_col])
        except ValueError:
            continue  # a header row repeated inside the table
        if start is None:
            continue
        name = person_name(row[name_col])
        key = (name, start)
        if key in seen:
            continue
        seen.add(key)
        term = {"name": name, "start": start, "end": parse_date(row[end_col])}
        if with_party:
            raw = ""
            for column in party_cols:
                if clean(row[column]) and clean(row[column]).lower() != "nan":
                    raw = clean(row[column])
            term["party"] = party_name(raw)
            if "(Coalition)" in raw:
                term["coalition"] = True
        terms.append(term)
    terms.sort(key=lambda t: t["start"])
    return terms


def check_terms(
    terms: list[dict], label: str, first_year: int, min_terms: int = 10
) -> None:
    if len(terms) < min_terms:
        raise ValueError(f"{label}: only {len(terms)} terms")
    if int(terms[0]["start"][:4]) > first_year:
        raise ValueError(f"{label}: starts {terms[0]['start']}, expected {first_year}")
    if terms[-1]["end"] is not None:
        raise ValueError(f"{label}: nobody is in office now")
    for before, after in itertools.pairwise(terms):
        if before["end"] is None:
            raise ValueError(f"{label}: {before['name']} has no end but is followed")
        if before["end"] < before["start"]:
            raise ValueError(f"{label}: {before['name']} ends before starting")
        if after["start"] < before["end"]:
            raise ValueError(
                f"{label}: {after['name']} starts before {before['name']} ends"
            )
    for term in terms:
        if not term["name"] or len(term["name"]) > 40:
            raise ValueError(f"{label}: odd name {term['name']!r}")


def official_day(value):
    return value[:10] if value else None


def align_ggs(terms: list[dict]) -> None:
    """Take Governors-General's dates from the Parliamentary Handbook, which counts
    the gaps between them (when an administrator acted) that Wikipedia's table hides."""
    try:
        official = sorted(
            get(
                HANDBOOK_API + "HistoricalInformation/OfficeHolders?officeType=6"
            ).json(),
            key=lambda h: h["Number"],
        )
    except requests.RequestException as error:
        log(f"  Handbook unreachable, kept Wikipedia's dates: {error}")
        return
    if len(official) != len(terms):
        log(f"  Handbook lists {len(official)} Governors-General, we have {len(terms)}")
        return
    for term, held in zip(terms, official, strict=True):
        if held["ShortName"].split(",")[0].strip().lower() not in term["wiki"].lower():
            raise ValueError(
                f"Governors-General: {term['name']} is not {held['ShortName']}"
            )
        term["start"] = official_day(held["DateStart"])
        term["end"] = official_day(held["DateEnd"])


def align_pms(terms: list[dict]) -> None:
    """Where a prime minister's start or end is a day or two off the Parliamentary
    Handbook's (the day someone died against the day the next was sworn in, say),
    use the Handbook's."""
    try:
        services = [
            (official_day(s["DateStart"]), official_day(s["DateEnd"]))
            for pm in get(HANDBOOK_API + "HistoricalInformation/PrimeMinisters").json()
            for s in pm["Service"]
        ]
    except requests.RequestException as error:
        log(f"  Handbook unreachable, kept Wikipedia's dates: {error}")
        return
    days = lambda a, b: abs((date.fromisoformat(a) - date.fromisoformat(b)).days)
    for term in terms:
        for start, end in services:
            if start != term["start"] and days(start, term["start"]) <= 3:
                log(f"  {term['name']} starts {start}, not {term['start']}")
                term["start"] = start
            if (
                end
                and term["end"]
                and end != term["end"]
                and days(end, term["end"]) <= 3
            ):
                log(f"  {term['name']} ends {end}, not {term['end']}")
                term["end"] = end


def build_offices() -> dict:
    log("Prime ministers")
    pm_page = "List_of_prime_ministers_of_Australia"
    pms = split_pms(terms_from(office_table(wiki_tables(pm_page)), with_party=True))
    check_terms(pms, "Prime ministers", 1901)
    colour_terms(pms, pm_page, "Prime ministers")
    # After colouring and linking, which match Wikipedia's own dates.
    align_pms(pms)
    check_terms(pms, "Prime ministers", 1901)

    log("Governors-General")
    gg_page = "List_of_governors-general_of_Australia"
    ggs = terms_from(office_table(wiki_tables(gg_page)), with_party=False)
    check_terms(ggs, "Governors-General", 1901)
    link_terms(ggs, gg_page)
    align_ggs(ggs)
    check_terms(ggs, "Governors-General", 1901)

    premiers = {}
    for state, page in STATES.items():
        label = f"{'Chief ministers' if state in FIRST_YEAR else 'Premiers'} of {state}"
        log(label)
        short = state in FIRST_YEAR
        table = office_table(wiki_tables(page), min_rows=5 if short else 10)
        terms = terms_from(table, with_party=True)
        check_terms(terms, label, FIRST_YEAR.get(state, 1890), 6 if short else 10)
        colour_terms(terms, page, label)
        premiers[state] = {"source": wiki_url(page), "terms": terms}

    return {
        "prime_ministers": {"source": wiki_url(pm_page), "terms": pms},
        "governors_general": {"source": wiki_url(gg_page), "terms": ggs},
        "premiers": premiers,
    }


# ---------------------------------------------------------------- Elections

# Wikipedia's results table starts in 1910. Dates of the first three elections.
EARLY_ELECTIONS = {"1901": "1901-03-30", "1903": "1903-12-16", "1906": "1906-12-12"}


def number(text) -> int | None:
    match = re.match(r"\s*(\d+)", clean(text))
    return int(match.group(1)) if match else None


def percent(text) -> float | None:
    match = re.match(r"\s*(\d+(?:\.\d+)?)\s*%", clean(text))
    return float(match.group(1)) if match else None


# Elections that followed a double dissolution, which dissolves the Senate too.
# An election counts as called early when the House was dissolved at least this many
# months before its three years ran out. Most parliaments are dissolved a month or
# three early to line up with the Senate; six months is clearly a choice.
EARLY_MONTHS = 6


def parliament_terms() -> list[dict]:
    """Each parliament's first sitting and dissolution, in order, from the
    Parliamentary Handbook. The House's term is three years from its first meeting
    (section 28 of the Constitution)."""
    terms = [
        {
            "number": p["Number"],
            "opened": official_day((p["Sessions"] or [{}])[0].get("DateOpening")),
            "dissolved": official_day(p["DateDissolution"]),
            "double_dissolution": bool(p["DoubleDissolution"]),
        }
        for p in sorted(
            get(HANDBOOK_API + "StatisticalInformation/Parliaments").json(),
            key=lambda p: p["Number"],
        )
    ]
    if [t["number"] for t in terms] != list(range(1, len(terms) + 1)):
        raise ValueError("Parliaments: numbering has gaps")
    return terms


def months_between(a: str, b: str) -> int:
    """Whole months from date a to date b."""
    x, y = date.fromisoformat(a), date.fromisoformat(b)
    return (y.year - x.year) * 12 + (y.month - x.month) - (y.day < x.day)


def build_elections(pms: list[dict]) -> dict:
    page = "List_of_Australian_federal_elections"
    tables = wiki_tables(page)
    results = next(t for t in tables if "Election Date" in " ".join(t.columns))
    by_year = {}
    for _, row in results.iterrows():
        cells = [clean(v) for v in row.tolist()]
        try:
            when = parse_date(cells[0])
        except ValueError:
            continue
        if when is None:
            continue
        by_year[when[:4]] = {
            "date": when,
            "primary": {"Labor": percent(cells[1]), "Coalition": percent(cells[2])},
            "two_party": {"Labor": percent(cells[4]), "Coalition": percent(cells[5])},
            "seats": {
                "Labor": number(cells[6]),
                "Coalition": number(cells[7]),
                "Other": number(cells[8]) or 0,
            },
            "total_seats": number(cells[9]),
        }
    summary = next(t for t in tables if "Election Year" in " ".join(t.columns))
    year_col = summary.columns[1]
    for _, row in summary.iterrows():
        year = clean(row[year_col])
        if year in EARLY_ELECTIONS and year not in by_year:
            by_year[year] = {"date": EARLY_ELECTIONS[year]}

    elections = []
    for number_, year in enumerate(sorted(by_year), start=1):
        election = by_year[year]
        election["parliament"] = number_
        # The government formed afterwards: whoever was PM six weeks on.
        after = date.fromisoformat(election["date"]).toordinal() + 42
        pm = next(
            p
            for p in pms
            if date.fromisoformat(p["start"]).toordinal() <= after
            and (p["end"] is None or after < date.fromisoformat(p["end"]).toordinal())
        )
        election["winner"] = {
            "name": pm["name"],
            "party": pm["party"],
            "colour": pm["colour"],
        }
        elections.append(election)

    if len(elections) < 48 or elections[0]["date"] != "1901-03-30":
        raise ValueError(
            f"Elections: found {len(elections)}, from {elections[0]['date']}"
        )
    # Whether each election was called early: how long the outgoing House still had.
    terms = {t["number"]: t for t in parliament_terms()}
    for election in elections[1:]:
        before = terms.get(election["parliament"] - 1)
        if not before or not before["opened"] or not before["dissolved"]:
            raise ValueError(
                f"Elections: no dates for parliament before {election['date']}"
            )
        opened = date.fromisoformat(before["opened"])
        expires = opened.replace(year=opened.year + 3).isoformat()
        left = max(0, months_between(before["dissolved"], expires))
        election["called"] = {
            "dissolved": before["dissolved"],
            "months_left": left,
            "early": left >= EARLY_MONTHS,
            "double_dissolution": before["double_dissolution"],
        }
    # Each election returns a new parliament: the 2022 election made the 47th.
    by_date = {e["date"]: e["parliament"] for e in elections}
    if by_date.get("2022-05-21") != 47:
        raise ValueError(
            f"Elections: 2022 numbered {by_date.get('2022-05-21')}, not 47"
        )
    for election in elections:
        seats = election.get("seats")
        if (
            seats
            and election["total_seats"]
            and sum(v or 0 for v in seats.values()) != election["total_seats"]
        ):
            raise ValueError(f"Elections: seats don't add up in {election['date']}")
    return {
        "source": wiki_url(page),
        "parliaments_source": HANDBOOK + "/resources/chronology",
        "elections": elections,
    }


# ---------------------------------------------------------------- Statistics


def abs_series(key: str) -> list[tuple[str, float]]:
    response = get(
        ABS_API + key, headers={"Accept": "application/vnd.sdmx.data+csv;labels=id"}
    )
    rows = list(csv.DictReader(io.StringIO(response.text)))
    out = [(r["TIME_PERIOD"], float(r["OBS_VALUE"])) for r in rows if r["OBS_VALUE"]]
    if not out:
        raise ValueError(f"ABS {key}: no data")
    return sorted(out)


def period_to_year(period: str) -> float:
    """'2024' -> 2024.5, '2024-Q1' -> mid-quarter, '2024-03' -> mid-month."""
    if re.fullmatch(r"\d{4}", period):
        return int(period) + 0.5
    match = re.fullmatch(r"(\d{4})-Q([1-4])", period)
    if match:
        return int(match.group(1)) + (int(match.group(2)) * 3 - 1.5) / 12
    match = re.fullmatch(r"(\d{4})-(\d{2})", period)
    if match:
        return int(match.group(1)) + (int(match.group(2)) - 0.5) / 12
    raise ValueError(f"Unknown period {period}")


def points(pairs, digits: int) -> list[list[float]]:
    return [[round(period_to_year(p), 3), round(v, digits)] for p, v in pairs]


def historical_sheet(book: str, sheet: str) -> list[tuple]:
    path = DATA / ".cache" / f"{book}.xlsx"
    if not path.exists():
        path.parent.mkdir(exist_ok=True)
        path.write_bytes(get(ABS_HISTORICAL + f"{book}.xlsx").content)
    workbook = openpyxl.load_workbook(path, read_only=True, data_only=True)
    return list(workbook[sheet].iter_rows(values_only=True))


LIFE_EXPECTANCY = "https://www.abs.gov.au/statistics/people/population/life-expectancy"


HDR = "https://hdr.undp.org"


def hdi_series(iso3: str) -> list[list[float]]:
    """A country's Human Development Index by year, from the latest UNDP time series."""
    page = get(HDR + "/data-center/documentation-and-downloads").text
    link = re.search(
        r'(https?://[^"]+Composite_indices_complete_time_series\.csv)', page
    )
    if not link:
        raise ValueError("HDI: no time series link")
    rows = csv.DictReader(io.StringIO(get(link.group(1)).content.decode("latin-1")))
    row = next(r for r in rows if r["iso3"] == iso3)
    return [
        [int(key[4:]) + 0.5, float(value)]
        for key, value in row.items()
        if re.fullmatch(r"hdi_\d{4}", key) and value
    ]


def life_expectancy_latest() -> dict[str, list[tuple[float, float]]]:
    """Life expectancy at birth for Australia from the latest ABS release, as
    three-year averages placed at their middle year: {"Males": [...], "Females": [...]}."""
    page = get(LIFE_EXPECTANCY + "/latest-release").text
    link = re.search(r'href="([^"]+DO002[^"]+\.xlsx)"', page)
    if not link:
        raise ValueError("life expectancy: no SA4 data cube on the latest release")
    book = pd.read_excel(
        io.BytesIO(get("https://www.abs.gov.au" + link.group(1)).content),
        sheet_name="Table 1",
        header=None,
    )
    periods, sexes = book.iloc[4], book.iloc[6]
    row = next(r for _, r in book.iterrows() if str(r[1]).strip() == "Australia")
    out: dict[str, list[tuple[float, float]]] = {"Males": [], "Females": []}
    period = None
    for col in range(2, book.shape[1]):
        if isinstance(periods[col], str):
            period = periods[col]
        if sexes[col] in out and period and pd.notna(row[col]):
            out[sexes[col]].append(
                (year_of(period.replace("\u2013", "-")), float(row[col]))
            )
    if not all(out.values()):
        raise ValueError("life expectancy: no Australia row")
    return out


def extend(hist, newer) -> list[tuple[float, float]]:
    """A historical series carried on by a newer one, from where the history stops."""
    last = hist[-1][0]
    return list(hist) + [(y, v) for y, v in newer if y > last]


def year_of(heading) -> float | None:
    """A column heading as a year: 1901 -> 1901.5, '1881-1890' -> its midpoint."""
    if isinstance(heading, (int, float)):
        return int(heading) + 0.5
    if isinstance(heading, str):
        match = re.fullmatch(r"\s*(\d{4})(?:\s*-\s*(\d{4}))?\s*", heading)
        if match:
            first = int(match.group(1))
            last = int(match.group(2) or first)
            return (first + last + 1) / 2
    return None


def label(cell) -> str:
    """Row labels without footnote marks: 'Australia(e) ' -> 'australia'."""
    return re.sub(r"\([a-z]\)", "", str(cell or "")).strip().lower()


def historical_wide(book: str, sheet: str, *labels: str) -> list[tuple[float, float]]:
    """One row of an ABS Historical Population table (years run across the columns),
    picked by its leading labels, e.g. ('Person', 'Australia')."""
    rows = historical_sheet(book, sheet)
    header = next(r for r in rows[:10] if sum(year_of(c) is not None for c in r) > 3)
    wanted = [w.lower() for w in labels]
    for row in rows:
        if [label(c) for c in row[: len(wanted)]] == wanted:
            out = [
                (year_of(h), float(v))
                for h, v in zip(header, row)
                if year_of(h) is not None and isinstance(v, (int, float))
            ]
            # Where the ABS changed method the periods overlap (single years to 1995,
            # then three-year averages from 1993-1995). Keep the earlier figures and
            # pick up the new ones once they move past them.
            kept = []
            for year, value in out:
                if not kept or year > kept[-1][0]:
                    kept.append((year, value))
            if kept:
                return kept
    raise ValueError(f"{book} {sheet}: no row {labels}")


def pbo_row(
    rows: list[tuple], section: str, label: str, unit: str
) -> list[tuple[str, float]]:
    """A series from the PBO's long-term table, years as '1953-54'."""
    header = next(r for r in rows if r[1] == "Units")
    years = list(header)
    in_section = False
    current = None
    for row in rows:
        if isinstance(row[0], str) and row[0].startswith(section):
            in_section = True
            continue
        if not in_section:
            continue
        if isinstance(row[0], str) and row[0].strip():
            current = row[0].strip()
        if current == label and row[1] == unit:
            return [
                (years[i], float(v))
                for i, v in enumerate(row)
                if i >= 4 and isinstance(v, (int, float)) and isinstance(years[i], str)
            ]
    raise ValueError(f"PBO: no {label} ({unit})")


def financial_year_mid(label: str) -> float:
    """'1953-54' is July 1953 to June 1954, so it sits at 1 January 1954."""
    return int(label[:4]) + 1.0


def yearly_change(pairs: list[tuple[str, float]], lag: int) -> list[tuple[str, float]]:
    return [
        (pairs[i][0], (pairs[i][1] / pairs[i - lag][1] - 1) * 100)
        for i in range(lag, len(pairs))
    ]


def metric(
    id_, name, unit, category, source, source_url, note, data, digits=2, **extra
):
    """One series. Series sharing a `panel` are drawn on the same axes, each
    named by its `series` label."""
    if len(data) < 10:
        raise ValueError(f"{name}: only {len(data)} points")
    return {
        **extra,
        "id": id_,
        "name": name,
        "unit": unit,
        "category": category,
        "source": source,
        "source_url": source_url,
        "note": note,
        "data": data,
    }


# The AEC turns this server away for every page, so its turnout table is read
# from the Internet Archive's copy (`id_` gives the page as captured; Gavin
# approved this on 2026-12-19). Move the timestamp on for a newer capture.
ARCHIVE = "https://web.archive.org/web/{}id_/{}"
AEC_TURNOUT = "https://www.aec.gov.au/Elections/federal_elections/voter-turnout.htm"
AEC_TURNOUT_CAPTURE = "20261214105558"
AEC_TURNOUT_2025 = (
    "https://results.aec.gov.au/31496/Website/HouseTurnoutByState-31496.htm"
)
AEC_TURNOUT_2025_CAPTURE = "20260926071908"
NGGI = "https://www.dcceew.gov.au/climate-change/publications/national-greenhouse-gas-inventory-quarterly-update-{}"


def html_table(text: str, first_cell: str) -> list[list[str]]:
    """The rows of the first table whose rows include one starting first_cell."""
    page = BeautifulSoup(text, "html.parser")
    for table in page.find_all("table"):
        rows = [
            [c.get_text(" ", strip=True) for c in r.find_all(["td", "th"])]
            for r in table.find_all("tr")
        ]
        if any(r and r[0].startswith(first_cell) for r in rows):
            return rows
    raise ValueError(f"No table with a row {first_cell!r}")


def election_dates() -> dict[int, str]:
    """Each Parliament's election day, from elections.json."""
    elections = json.loads((DATA / "elections.json").read_text())["elections"]
    return {e["parliament"]: e["date"] for e in elections}


def voter_turnout() -> list[list[float]]:
    """House of Representatives turnout at each federal election: votes cast as a
    share of enrolment. The AEC's table, plus 2025 from its results site."""
    rows = html_table(
        get(ARCHIVE.format(AEC_TURNOUT_CAPTURE, AEC_TURNOUT)).text, "1901"
    )
    # A year can carry a footnote marker: "1917 [ 1 ]".
    by_year = {
        int(r[0][:4]): float(r[2])
        for r in rows
        if len(r) > 2 and re.match(r"\d{4}", r[0]) and re.fullmatch(r"[\d.]+", r[2])
    }
    if 2025 not in by_year:
        total = html_table(
            get(ARCHIVE.format(AEC_TURNOUT_2025_CAPTURE, AEC_TURNOUT_2025)).text,
            "Total",
        )
        by_year[2025] = float(next(r for r in total if r[0] == "Total")[3])
    days = {int(d[:4]): d for d in election_dates().values()}
    if set(by_year) - set(days) or min(by_year) != 1901:
        raise ValueError(f"Turnout: no election date for {set(by_year) - set(days)}")
    return [[year_of_day(days[y]), by_year[y]] for y in sorted(by_year)]


def nggi_workbook() -> tuple[str, bytes]:
    """The latest National Greenhouse Gas Inventory quarterly update's data
    workbook, and its page. The department's site puts a JavaScript check in
    front of scripts, so this goes through a headless browser."""
    from playwright.sync_api import sync_playwright

    months = ["march", "june", "september", "december"]
    today = date.today()
    now = (today.month - 1) // 3
    # Newest first: this quarter's update (if out yet), then back three years.
    quarters = [
        (today.year + (now - back) // 4, months[(now - back) % 4]) for back in range(12)
    ]
    with sync_playwright() as p:
        browser = p.chromium.launch()
        context = browser.new_context(locale="en-AU")
        page = context.new_page()
        for year, month in quarters:
            url = NGGI.format(f"{month}-{year}")
            page.goto(url, timeout=90000)
            page.wait_for_timeout(2500)
            link = page.locator('a[href$="data-sources.xlsx"]')
            if link.count():
                href = link.first.get_attribute("href")
                response = context.request.get(
                    href
                    if href.startswith("http")
                    else "https://www.dcceew.gov.au" + href,
                    timeout=180000,
                )
                if response.ok:
                    body = response.body()
                    browser.close()
                    return url, body
        browser.close()
    raise ValueError("Emissions: no quarterly update found")


def emissions(workbook: bytes) -> list[list[float]]:
    """National inventory emissions over the year to each quarter (the sum of
    four quarters of actual emissions, including land use), from Data Table 1A,
    leaving out the preliminary quarter its title names."""
    book = openpyxl.load_workbook(io.BytesIO(workbook), read_only=True, data_only=True)
    rows = list(book["Data Table 1A"].iter_rows(values_only=True))
    title = next(
        str(c)
        for r in rows
        for c in r
        if isinstance(c, str) and c.startswith("Data Table 1A")
    )
    preliminary = re.search(r"preliminary (\w+ \d{4})", title)
    cutoff = (
        datetime.strptime(preliminary.group(1), "%B %Y")
        if preliminary
        else datetime.max
    )
    header = next(r for r in rows if r and "National Inventory Total" in r)
    total = header.index("National Inventory Total")
    quarters = [
        (r[1], float(r[total]))
        for r in rows
        if len(r) > total
        and isinstance(r[1], datetime)
        and isinstance(r[total], (int, float))
        and r[1] < cutoff
    ]
    data = []
    for i in range(3, len(quarters)):
        when = quarters[i][0]
        # A quarter is listed by its last month, and ends with it.
        end = when.year + when.month / 12
        data.append(
            [round(end, 3), round(sum(q[1] for q in quarters[i - 3 : i + 1]), 1)]
        )
    if len(data) < 60:
        raise ValueError("Emissions: too few quarters")
    return data


def year_of_day(day: str) -> float:
    d = date.fromisoformat(day)
    return round(d.year + (d.timetuple().tm_yday - 1) / 365.25, 4)


def women_in_parliament() -> list[list[float]]:
    """Women as a share of everyone who sat in each Parliament (House and Senate
    together, counting members who came in at by-elections or casual vacancies),
    from each parliamentarian's record in the Parliamentary Handbook, plotted at
    the election that formed it."""
    counts: dict[int, list[int]] = {}
    skip = 0
    while True:
        page = get(f"{HANDBOOK_API}Individuals?$top=100&$skip={skip}").json()["value"]
        for person in page:
            for number in person.get("RepresentedParliaments") or []:
                tally = counts.setdefault(number, [0, 0])
                tally[0] += person["Gender"] == "Female"
                tally[1] += 1
        if len(page) < 100:
            break
        skip += 100
        time.sleep(0.2)
    if sum(t[1] for t in counts.values()) < 5000 or counts.get(1, [1])[0]:
        raise ValueError("Women in Parliament: unexpected Handbook data")
    days = election_dates()
    return [
        [year_of_day(days[n]), round(100 * w / total, 1)]
        for n, (w, total) in sorted(counts.items())
        if n in days
    ]


YEAR_BOOK_2012_TENURE = (
    "https://www.abs.gov.au/ausstats/abs@.nsf/Lookup/by%20Subject/"
    "1301.0~2012~Main%20Features~Home%20Owners%20and%20Renters~129"
)
QUICKSTATS = "https://www.abs.gov.au/census/find-census-data/quickstats/{}"
# Year Book Australia 2001, "Changing tenure status": 49% of households in 1911
# and 53% by 1947. Earlier censuses aren't tabulated on a matching basis.
EARLY_OWNERSHIP = {1911: 49.0, 1947: 53.0}
CENSUS_DAYS = {
    1911: "1911-04-03",
    1947: "1947-06-30",
    1966: "1966-06-30",
    1971: "1971-06-30",
    1976: "1976-06-30",
    1981: "1981-06-30",
    1986: "1986-06-30",
    1991: "1991-08-06",
    1996: "1996-08-06",
    2001: "2001-08-07",
    2006: "2006-08-08",
    2011: "2011-08-09",
    2016: "2016-08-09",
    2021: "2021-08-10",
}


def home_ownership() -> list[list[float]]:
    """Owner-occupied homes (owned outright or with a mortgage) as a share of
    occupied private dwellings whose tenure was stated, at each Census."""
    by_year = dict(EARLY_OWNERSHIP)
    rows = html_table(get(YEAR_BOOK_2012_TENURE).text, "1966")
    for r in rows:
        match = re.match(r"(\d{4})", r[0] if r else "")
        if match and len(r) >= 8:
            by_year[int(match.group(1))] = float(re.match(r"[\d.]+", r[7]).group(0))
    for year, code in ((2011, "2011/0"), (2016, "2016/036"), (2021, "2021/AUS")):
        tenure = html_table(get(QUICKSTATS.format(code)).text, "Owned outright")
        count = {
            r[0].split(" (")[0]: float(r[1].replace(",", ""))
            for r in tenure[1:]
            if len(r) > 1
        }
        owned = count["Owned outright"] + count["Owned with a mortgage"]
        stated = owned + count["Rented"] + count["Other tenure type"]
        by_year[year] = round(100 * owned / stated, 1)
    if not {1966, 2006, 2021} <= set(by_year):
        raise ValueError(f"Home ownership: years {sorted(by_year)}")
    return [[year_of_day(CENSUS_DAYS[y]), by_year[y]] for y in sorted(by_year)]


UNIONS = (
    "https://www.abs.gov.au/statistics/labour/earnings-and-working-conditions/"
    "trade-union-membership/latest-release"
)


def union_membership() -> list[list[float]]:
    """Employees who are trade union members, in August each survey year, from the
    ABS chart data (1976 to 2003 and 2004 on, joined)."""
    rows = html_table(get(UNIONS).text, "1976")
    header = next(r for r in rows if any("Persons (pre-2004)" in c for c in r))
    early = next(i for i, c in enumerate(header) if c.startswith("Persons (pre-2004)"))
    late = next(i for i, c in enumerate(header) if c.startswith("Persons (2004+)"))
    data = []
    for r in rows:
        if r and r[0].isdigit():
            value = r[early] or r[late]
            if value:
                data.append([int(r[0]) + 0.6, float(value)])
    if data[0][0] > 1977 or len(data) < 25:
        raise ValueError("Union membership: unexpected table")
    return data


HIW = "https://www.abs.gov.au/statistics/economy/finance/household-income-and-wealth-australia"
# The latest release only reaches back to 2007-08; the 2017-18 one has the
# years from 1994-95.
GINI_TABLES = [
    f"{HIW}/2017-18/Household%20income%20and%20income%20distribution%2C%20Australia.xlsx",
    f"{HIW}/2019-20/1.%20Household%20income%20and%20income%20distribution%2C%20Australia.xlsx",
]


def gini() -> list[list[float]]:
    """The Gini coefficient of equivalised disposable household income, from the
    ABS Survey of Income and Housing, by financial year (plotted at 1 January,
    the middle of it). A later release's figure wins where both have a year."""
    by_year: dict[int, float] = {}
    for url in GINI_TABLES:
        book = openpyxl.load_workbook(
            io.BytesIO(get(url).content), read_only=True, data_only=True
        )
        rows = list(book["Table 1.1"].iter_rows(values_only=True))
        year = re.compile(r"(\d{4})[–-]\d{2}")
        header = next(
            r for r in rows if any(isinstance(c, str) and year.match(c) for c in r)
        )
        line = next(r for r in rows if r and r[0] == "Gini coefficient")
        # Each year's figure sits in the same column as its label.
        for label, value in zip(header, line):
            match = isinstance(label, str) and year.match(label)
            if match and isinstance(value, (int, float)):
                by_year[int(match.group(1)) + 1] = value
    if min(by_year) > 1996 or max(by_year) < 2020:
        raise ValueError(f"Gini: unexpected years {sorted(by_year)}")
    return [[float(year), round(value, 3)] for year, value in sorted(by_year.items())]


RBA_CASH_RATE = "https://www.rba.gov.au/statistics/cash-rate/"
RBA_F11 = "https://www.rba.gov.au/statistics/tables/csv/f1.1-data.csv"


def cash_rate() -> list[list[float]]:
    """The RBA cash rate: the monthly average overnight interbank rate from 1976,
    then from January 1990, when the Bank began announcing a target, the target
    itself, stepping on the day each change took effect (an early-1990 target
    given as a range sits at its midpoint)."""
    page = BeautifulSoup(get(RBA_CASH_RATE).text, "html.parser")
    changes = []
    for row in page.find("table").find_all("tr"):
        cells = [c.get_text(" ", strip=True) for c in row.find_all(["td", "th"])]
        if len(cells) < 3 or not cells[0][:1].isdigit():
            continue
        when = datetime.strptime(cells[0], "%d %b %Y").date()
        values = [float(x) for x in re.findall(r"\d+(?:\.\d+)?", cells[2])]
        changes.append((when, sum(values) / len(values)))
    changes.sort()
    if len(changes) < 100 or changes[0][0].year != 1990:
        raise ValueError(f"Cash rate: unexpected table ({len(changes)} rows)")
    first = changes[0][0]
    to_year = lambda d: round(d.year + (d.timetuple().tm_yday - 1) / 365.25, 4)

    rows = csv.reader(io.StringIO(get(RBA_F11).content.decode("utf-8-sig")))
    titles = next(r for r in rows if r and r[0] == "Title")
    column = titles.index("Interbank Overnight Cash Rate")
    data = []
    for row in rows:
        if not row or not row[0][:2].isdigit() or not row[column].strip():
            continue
        month = datetime.strptime(row[0], "%d/%m/%Y").date()
        if month < first.replace(day=1):
            # A month's average sits at the middle of the month.
            data.append(
                [round(month.year + (month.month - 0.5) / 12, 4), float(row[column])]
            )

    level = None
    for when, rate in changes:
        if rate == level:
            continue
        if level is not None:
            data.append([round(to_year(when) - 0.0001, 4), level])
        data.append([to_year(when), rate])
        level = rate
    data.append([to_year(datetime.now().date()), level])
    return data


def build_metrics() -> dict:
    hp = (
        "https://www.abs.gov.au/statistics/people/population/historical-population/2021"
    )
    out = []

    log("Population")
    early = historical_wide("HPDC1", "Table 1", "Person", "Australia")
    erp = abs_series("ABS,ERP_Q,1.0.0/1.3.TOT.AUS.Q")
    # Historical figures are at 31 December; use them until the quarterly series starts.
    first_erp = period_to_year(erp[0][0])
    # 31 December of year y sits at y + 1.0; year_of() gave y + 0.5.
    population = [[y + 0.5, round(v / 1e6, 4)] for y, v in early if y + 0.5 < first_erp]
    population += [[round(period_to_year(p), 3), round(v / 1e6, 4)] for p, v in erp]
    out.append(
        metric(
            "population",
            "Population",
            "million people",
            "People",
            "ABS Historical Population, 2021, and National, state and territory population",
            hp,
            "Before 1961 the figures leave out Aboriginal and Torres Strait Islander "
            "people, as the ABS series does.",
            population,
            4,
        )
    )

    log("Life expectancy")
    latest_life = life_expectancy_latest()
    for sex, label in (("Males", "men"), ("Females", "women")):
        series = extend(
            historical_wide("HPDC6", "Table 1", sex[:-1], "Australia"),
            latest_life[sex],
        )
        out.append(
            metric(
                f"life-expectancy-{label}",
                "Life expectancy at birth",
                "years",
                "Health",
                "ABS Historical Population, 2021, and Life expectancy",
                LIFE_EXPECTANCY + "/latest-release",
                "Before 1971 these come from life tables made around a census, so the line "
                "joins figures years apart. From 1996 each figure is a three-year average.",
                [[y, round(v, 1)] for y, v in series],
                1,
                panel="life-expectancy",
                connect=True,
                series=label.capitalize(),
            )
        )

    log("Fertility")
    hist = historical_wide("HPDC4", "Table 3", "Total fertility rate")
    api = abs_series("ABS,FERTILITY_AGE_STATE,1.0.0/11.TOT.AUS.A")
    first_api = int(api[0][0])
    tfr = [[y, round(v, 3)] for y, v in hist if y < first_api]
    tfr += [[int(p) + 0.5, round(v, 3)] for p, v in api]
    out.append(
        metric(
            "fertility",
            "Fertility rate",
            "babies per woman",
            "People",
            "ABS Historical Population, 2021, and Births, Australia",
            "https://www.abs.gov.au/statistics/people/population/births-australia",
            "Total fertility rate: the babies a woman would have at that year's birth rates.",
            tfr,
            3,
        )
    )

    log("Infant mortality")
    infant = extend(
        historical_wide("HPDC5", "Table 5", "Australia"),
        [
            (int(p) + 0.5, v)
            for p, v in abs_series(
                "ABS,INFANTDEATHS_REGISTRATIONYEAR,1.0.0/9.3.TOT.AUS.A"
            )
        ],
    )
    out.append(
        metric(
            "infant-mortality",
            "Infant mortality",
            "deaths per 1,000 births",
            "Health",
            "ABS Historical Population, 2021, and Deaths, Australia",
            "https://www.abs.gov.au/statistics/people/population/deaths-australia",
            "Deaths of babies under one year old per 1,000 live births.",
            [[y, round(v, 2)] for y, v in infant],
        )
    )

    log("Migration")
    migration = extend(
        historical_wide("HPDC7", "Table 4", "Australia", "NOM"),
        [(int(p) + 0.5, v) for p, v in abs_series("ABS,NOM_CY,1.0.0/3.TOT.3.AUS.A")],
    )
    out.append(
        metric(
            "net-migration",
            "Net overseas migration",
            "thousand people",
            "People",
            "ABS Historical Population, 2021, and Overseas migration",
            "https://www.abs.gov.au/statistics/people/population/overseas-migration",
            "Arrivals minus departures, year to 31 December. Methods changed over time, "
            "so early figures are rougher.",
            [[y, round(v / 1000, 2)] for y, v in migration],
        )
    )

    log("Human Development Index")
    out.append(
        metric(
            "hdi",
            "Human Development Index",
            "index, 0 to 1",
            "People",
            "UNDP Human Development Reports",
            HDR + "/data-center/human-development-index",
            "The UN's summary of a long and healthy life, education and a decent "
            "standard of living, from 0 to 1.",
            hdi_series("AUS"),
            3,
        )
    )

    log("Inflation")
    cpi = abs_series("ABS,CPI,2.0.0/1.10001.10.50.Q")
    out.append(
        metric(
            "inflation",
            "Inflation",
            "% a year",
            "Economy",
            "ABS Consumer Price Index",
            "https://www.abs.gov.au/statistics/economy/price-indexes-and-inflation/"
            "consumer-price-index-australia",
            "Change in the all groups CPI from the same quarter a year earlier, worked "
            "out from the index.",
            points(yearly_change(cpi, 4), 2),
        )
    )

    log("Unemployment")
    out.append(
        metric(
            "unemployment",
            "Unemployment rate",
            "%",
            "Economy",
            "ABS Labour Force",
            "https://www.abs.gov.au/statistics/labour/employment-and-unemployment/"
            "labour-force-australia",
            "Seasonally adjusted, monthly.",
            points(abs_series("ABS,LF,1.0.0/M13.3.1599.20.AUS.M"), 2),
        )
    )

    log("Wages")
    out.append(
        metric(
            "wages",
            "Wages growth",
            "% a year",
            "Economy",
            "ABS Wage Price Index",
            "https://www.abs.gov.au/statistics/economy/price-indexes-and-inflation/"
            "wage-price-index-australia",
            "Hourly rates of pay excluding bonuses, all industries, seasonally adjusted, "
            "change from a year earlier.",
            points(abs_series("ABS,WPI,1.2.0/3.THRPEB.7.TOT.20.AUS.Q"), 2),
        )
    )

    log("Economic growth")
    real = abs_series("ABS,ANA_AGG,1.0.0/M1.GPM.20.AUS.Q")
    out.append(
        metric(
            "gdp-growth",
            "Economic growth",
            "% a year",
            "Economy",
            "ABS National Accounts",
            "https://www.abs.gov.au/statistics/economy/national-accounts/"
            "australian-national-accounts-national-income-expenditure-and-product",
            "Change in real (chain volume) GDP from the same quarter a year earlier, "
            "seasonally adjusted. Below zero, the economy shrank.",
            [
                [round(period_to_year(p), 3), round(100 * (v / real[i - 4][1] - 1), 2)]
                for i, (p, v) in enumerate(real)
                if i >= 4
            ],
        )
    )

    log("Union membership")
    out.append(
        metric(
            "union-membership",
            "Union membership",
            "% of employees",
            "Economy",
            "ABS Trade union membership",
            UNIONS,
            "Employees who were trade union members, in August of each survey year. "
            "The ABS changed its survey in 2004, so the two parts don't line up exactly.",
            union_membership(),
            1,
            connect=True,
        )
    )

    log("Home ownership")
    out.append(
        metric(
            "home-ownership",
            "Home ownership",
            "% of homes",
            "People",
            "ABS Census, via Year Book Australia 2001 and 2012, and Census QuickStats",
            YEAR_BOOK_2012_TENURE,
            "Homes owned outright or with a mortgage, as a share of occupied private "
            "dwellings, at each Census. 1911 and 1947 are rounded figures from the ABS "
            "Year Book; the line joins Census years.",
            home_ownership(),
            1,
            connect=True,
        )
    )

    log("Voter turnout")
    out.append(
        metric(
            "voter-turnout",
            "Voter turnout",
            "% of enrolled voters",
            "Government",
            "Australian Electoral Commission",
            AEC_TURNOUT,
            "Votes cast for the House of Representatives as a share of those enrolled, "
            "at each federal election. Voting became compulsory from the 1925 election.",
            voter_turnout(),
            2,
            connect=True,
        )
    )

    log("Emissions")
    nggi_page, workbook = nggi_workbook()
    out.append(
        metric(
            "emissions",
            "Greenhouse gas emissions",
            "million tonnes CO2-e a year",
            "Environment",
            "National Greenhouse Gas Inventory quarterly update, DCCEEW",
            nggi_page,
            "Emissions over the year to each quarter, including land use and forestry, "
            "in carbon dioxide equivalent. The quarterly inventory starts in 2004.",
            emissions(workbook),
            1,
        )
    )

    log("Women in Parliament")
    out.append(
        metric(
            "women-in-parliament",
            "Women in Parliament",
            "% of parliamentarians",
            "Government",
            "Parliamentary Handbook",
            HANDBOOK + "/parliamentarians",
            "Women as a share of everyone who sat in each Parliament, House and Senate "
            "together, counting those who came in at by-elections or to fill Senate "
            "vacancies. Plotted at the election that formed the Parliament.",
            women_in_parliament(),
            1,
            connect=True,
        )
    )

    log("Gini coefficient")
    out.append(
        metric(
            "gini",
            "Gini coefficient",
            "index, 0 to 1",
            "Economy",
            "ABS Household Income and Wealth, 2017-18 and 2019-20",
            f"{HIW}/latest-release",
            "Gini coefficient of equivalised disposable household income: 0 if "
            "every household had the same income, 1 if one had it all. From 2007-08 "
            "the ABS measured income more fully, which lifted the figure, so years "
            "either side of that don't compare exactly. The survey runs every two "
            "years or so; 2019-20 is the latest.",
            gini(),
            3,
        )
    )

    log("Cash rate")
    out.append(
        metric(
            "cash-rate",
            "Cash rate",
            "%",
            "Economy",
            "Reserve Bank of Australia cash rate target, and table F1.1",
            RBA_CASH_RATE,
            "The Reserve Bank's cash rate target, which steps on the day each change "
            "took effect. Before 1990 the Bank didn't announce a target, so the line "
            "shows the average overnight interbank cash rate each month.",
            cash_rate(),
            2,
            connect=True,
        )
    )

    log("GDP per capita")
    gdp = abs_series("ABS,ANA_AGG,1.0.0/M1.GPM_PCA.20.AUS.Q")
    out.append(
        metric(
            "gdp-per-person",
            "GDP per capita",
            "$ a year, real",
            "Economy",
            "ABS National Accounts",
            "https://www.abs.gov.au/statistics/economy/national-accounts/"
            "australian-national-accounts-national-income-expenditure-and-product",
            "Real (chain volume) GDP per capita, seasonally adjusted. Each quarter is "
            "multiplied by four to give a yearly figure.",
            [[round(period_to_year(p), 3), round(v * 4)] for p, v in gdp],
            0,
        )
    )

    log("Budget balance")
    workbook = openpyxl.load_workbook(
        io.BytesIO(get(PBO_URL).content), read_only=True, data_only=True
    )
    table8 = list(workbook["Table 8"].iter_rows(values_only=True))
    balance = pbo_row(
        table8, "Calculated series", "Underlying cash balance", "% of GDP"
    )
    out.append(
        metric(
            "budget-balance",
            "Budget balance",
            "% of GDP",
            "Government",
            "Parliamentary Budget Office historical fiscal data",
            PBO_SOURCE,
            "Australian Government underlying cash balance by financial year. Below zero "
            "is a deficit.",
            [[financial_year_mid(y), round(v, 2)] for y, v in balance],
        )
    )
    payments = pbo_row(
        table8,
        "Calculated series",
        "Payments (excluding net cash flows from investments in financial assets "
        "for policy purposes)",
        "% of GDP",
    )
    out.append(
        metric(
            "payments",
            "Government spending",
            "% of GDP",
            "Government",
            "Parliamentary Budget Office historical fiscal data",
            PBO_SOURCE,
            "Australian Government cash payments by financial year.",
            [[financial_year_mid(y), round(v, 2)] for y, v in payments],
        )
    )
    # Table 2 runs on into Budget projections; keep the years with outcomes.
    last = balance[-1][0]
    table2 = list(workbook["Table 2"].iter_rows(values_only=True))
    debt = [
        (y, v)
        for y, v in pbo_row(table2, "Debt, net interest", "Net debt", "% of GDP")
        if y <= last
    ]
    out.append(
        metric(
            "net-debt",
            "Net debt",
            "% of GDP",
            "Government",
            "Parliamentary Budget Office historical fiscal data",
            PBO_SOURCE,
            "Australian Government net debt at 30 June: borrowings less cash, loans and "
            "other financial assets. Below zero, the government held more than it owed.",
            [[financial_year_mid(y) + 0.5, round(v, 2)] for y, v in debt],
        )
    )
    receipts = pbo_row(table8, "Calculated series", "Receipts", "% of GDP")
    out.append(
        metric(
            "receipts",
            "Government receipts",
            "% of GDP",
            "Government",
            "Parliamentary Budget Office historical fiscal data",
            PBO_SOURCE,
            "Australian Government cash receipts (mostly tax) by financial year.",
            [[financial_year_mid(y), round(v, 2)] for y, v in receipts],
        )
    )
    return {"built": date.today().isoformat(), "metrics": out}


# ---------------------------------------------------------------- Portraits

PORTRAITS = HERE / "portraits"
MONARCH_PAGES = {
    "George III": "George III",
    "George IV": "George IV",
    "William IV": "William IV",
    "Victoria": "Queen Victoria",
    "Edward VII": "Edward VII",
    "George V": "George V",
    "Edward VIII": "Edward VIII",
    "George VI": "George VI",
    "Elizabeth II": "Elizabeth II",
    "Charles III": "Charles III",
}
TAGS = re.compile(r"<[^>]+>")
# Events and wars whose article's lead image would mislead or distress more than it
# helps: a generic coat of arms or flag, a picture from somewhere else, a chart, or
# a depiction of a massacre. These show no picture.
# Events to show without a picture (none at present; EVENT_IMAGES chooses one
# where the article has no good lead image).
NO_PICTURE: set[str] = set()
# Each war's picture is a flag or a map of where it was fought, rather than a
# battlefield photograph.
WAR_IMAGES = {
    "Frontier wars": "Australian Aboriginal Flag.svg",
    "Sudan": "Suakin and defences, January 1885.png",
    "Second Boer War": "South Africa late19thC map.png",
    "First World War": "Map Europe alliances 1914-en.svg",
    "Second World War": "Second world war asia 1937-1942 map en6.png",
    "Korean War": "Flag of the United Nations.svg",
    "Malayan Emergency": "Flag of Malaya (1950–1963).svg",
    "Indonesian Confrontation": "Flag of Malaysia.svg",
    "Vietnam War": "Map of Phuoc Tuy Province South Vietnam.png",
    "Gulf War": "DesertStormMap v2.svg",
    "East Timor": "Flag of East Timor.svg",
    "Afghanistan": "Flag of the International Security Assistance Force.svg",
    "Iraq War": "Iraq War 2003 Map1.PNG",
}


# Chief Justices whose Wikipedia article has no free picture of them (Gibbs's
# shows a flag graphic). These are the High Court's own portraits, which its
# terms of use let anyone reuse with credit, cropped and kept in the portraits
# folder; the build uses them as they are and doesn't fetch them.
HCA_PORTRAITS = {
    "Harry Gibbs": "https://www.hcourt.gov.au/justices/s/sir-harry-talbot-gibbs-pc-ac-gcmg-kbe-qc",
    "Gerard Brennan": "https://www.hcourt.gov.au/justices/s/sir-francis-gerard-brennan-ac-kbe-qc",
}
# A better Commons picture than the article's lead image.
PORTRAIT_FILES = {"Stephen Gageler": "Stephen Gageler 2012.jpg"}


def hca_portraits() -> dict:
    """Credits for the High Court portraits kept in the portraits folder."""
    out = {}
    for title, page in HCA_PORTRAITS.items():
        path = PORTRAITS / f"hca-{slug(title)}.jpg"
        if not path.exists():
            raise ValueError(
                f"Portraits: {path.name} is missing; it's kept in the repo"
            )
        out[title] = {
            "src": f"portraits/{path.name}",
            "author": "High Court of Australia",
            "licence": "copy from hcourt.gov.au",
            "url": page,
        }
    return out


# Pictures chosen for events whose article has no free lead image, or a poor
# one: a Commons file ("File:..."), or another article whose lead image fits
# better (the minister behind a reform, say).
EVENT_IMAGES = {
    "Whitlam dismissal": "File:Gough Whitlam speaking after dismissal.jpg",
    "People reach Australia": "File:Aboriginal rock art, Nourlangie Rock, Kakadu - panoramio.jpg",
    "Mungo Lady and Mungo Man": "File:Lake Mungo lunette.jpg",
    "Budj Bim eel traps": "File:Budj Bim ‐ Mt Eccles National Park, Victoria, Australia 39.jpg",
    "Smallpox epidemic": "File:SLNSW 826105 Botany Bay New South Wales ca 1789 watercolour by Charles Gore.jpg",
    "Swan River Colony founded": "File:The Foundation of Perth 1829.jpg",
    "South Australia founded": "File:Charles Hill The Proclamation of South Australia 1836.jpg",
    "Myall Creek massacre": "File:1844 - Myall Creek Massacre and Memorial Site - Bronze plaque commemorating the massacre (5056626b4).jpg",
    "Victoria separates from New South Wales": "File:Charles La Trobe Portrait.jpg",
    "The secret ballot": "File:Historical ballot boxes for South Australia.JPG",
    "Bank crash and depression": "File:Commercial Bank of Aust Adelaide June1889.jpg",
    "Women's vote federally": "File:Portrait- Goldstein, Vida 1903 (cropped).jpg",
    "Harvester judgment": "H. B. Higgins",
    "Spanish flu": "File:Women wearing surgical masks during the influenza epidemic, 1919 (29245747812).jpg",
    "Compulsory voting": "File:Miss E. S. O'Brien putting her vote into the box at the City Hall Brisbane 1947 (27895206401).jpg",
    "Post-war migration program": "File:Bonegilla camp 1954.jpg",
    "Snowy Mountains Scheme begins": "File:Tumut3GeneratingStation.jpg",
    "Television arrives": "File:ABC van 1956.jpg",
    "Melbourne Olympics": "File:State Library of Victoria - Joy of Museums - 1956 Olympic Games Torch.jpg",
    "Aboriginal Land Rights Act": "File:Prime Minister Gough Whitlam pours soil into the hand of traditional land owner Vincent Lingiari 1975 Mervyn Bishop.jpg",
    "The dollar floats": "File:Australian $5 note paper front.jpg",
    "Medicare begins": "File:MedicareCard 1988anon.jpg",
    "Australia Act": "File:Australia Act 1986.jpg",
    "Newcastle earthquake": "File:USGS Shakemap - 1989 Newcastle earthquake.jpg",
    "Mabo decision": "File:Eddie Mabo Monument, Townsville, Queensland, Australia 03.jpg",
    "National Firearms Agreement": "File:Port Arthur Memorial Garden.jpg",
    "Bringing Them Home report": "File:Stolen Generations Memorial in Sherwood Arboretum 01.JPG",
    "GST begins": "File:ABS-5206.0-AustralianNationalAccounts-NationalIncomeExpenditureProduct-TaxesCurrentPrices-GoodsServicesTax-A2302199T.svg",
    "Sydney Olympics": "File:2000 Summer Olympics opening ceremony 1.JPEG",
    "Same-sex marriage": "File:Melbourne Rally for Marriage Equality 2017 (35976256214).jpg",
    "COVID-19 pandemic": "File:Novel Coronavirus SARS-CoV-2 (50098378372).jpg",
    "Eight-hour day": "File:8hoursday banner 1856.jpg",
    "Engineers' case": "File:Sir Adrian Knox 1923 SLNSW FL19858616.jpg",
    "Aboriginal people get the federal vote": "File:Harold Holt and FCAATSI.jpg",
    "Gallipoli landing": "File:Remembrance poppy on a memorial of veterans.jpg",
    "Voice referendum": "File:Polling Booth at the 2023 Voice to Parliament Referendum.jpg",
    "1967 referendum": "File:Badge vote yes for aborigines 1967.jpg",
    "First conscription referendum": "File:The Blood Vote Marquet and Winspear SLV FL19562870.jpg",
}


# Event pictures kept in the repo, for images no free host carries. The
# Decimal Currency Board's 1965 "Dollar Bill" advertisement and the 1975
# photograph of Whitlam signing a Medibank agreement are Commonwealth works,
# and Crown copyright in films and photographs lasted 50 years from making.
EVENT_FILES = {
    "Decimal currency": {
        "src": "portraits/event-dollar-bill.jpg",
        "author": "Decimal Currency Board, Dollar Bill advertisement, 1965",
        "licence": "Public domain in Australia (Crown copyright expired)",
        "url": "https://www.youtube.com/watch?v=GtyNLwqljzI",
    },
    "Medibank begins": {
        "src": "portraits/event-medibank-agreement.jpg",
        "author": "Australian Information Service, 1975 (NAA: A6180, 20/6/75/43)",
        "licence": "Public domain in Australia (Crown copyright expired)",
        "url": "https://trove.nla.gov.au/work/231223762",
    },
}


def event_images(events: list[dict], people: dict) -> dict:
    """The chosen picture for each event in EVENT_IMAGES, keyed by the event's
    title (two events can share a source article). Article choices come from
    `people`, which already holds each article's lead image."""
    by_title = {e["title"]: e for e in events}
    unknown = set(EVENT_IMAGES) - set(by_title)
    if unknown:
        raise ValueError(f"Event images: unknown events {unknown}")
    files = sorted({f for f in EVENT_IMAGES.values() if f.startswith("File:")})
    found = {}
    for i in range(0, len(files), 20):
        found.update(
            wiki_query(
                titles="|".join(files[i : i + 20]),
                prop="imageinfo",
                iiprop="extmetadata|url",
                iiurlwidth=160,
                iiextmetadatafilter="Artist|LicenseShortName",
                redirects=1,
            )
        )
    out = {}
    for title, chosen in EVENT_FILES.items():
        if title not in by_title or not (PORTRAITS.parent / chosen["src"]).exists():
            raise ValueError(f"Event images: no {chosen['src']} for {title}")
        out[title] = chosen
    for title, choice in EVENT_IMAGES.items():
        if not choice.startswith("File:"):
            if choice not in people:
                raise ValueError(f"Event images: no picture on {choice}")
            out[title] = people[choice]
            continue
        page = found.get(found.get(choice, {}).get("redirect", choice), {})
        image = (page.get("imageinfo") or [{}])[0]
        if not image.get("thumburl"):
            raise ValueError(f"Event images: no file {choice}")
        meta = image.get("extmetadata", {})
        ext = Path(image["thumburl"].split("?")[0]).suffix.lower()
        if ext not in {".png", ".jpg", ".jpeg", ".gif"}:
            ext = ".jpg"
        path = PORTRAITS / f"event-{slug(title)}{ext}"
        if not path.exists():
            path.write_bytes(get(image["thumburl"]).content)
            time.sleep(0.2)
        artist = once(
            clean(html.unescape(TAGS.sub("", meta.get("Artist", {}).get("value", ""))))
        )
        out[title] = {
            "src": f"portraits/{path.name}",
            "author": artist[:120] or "Unknown",
            "licence": meta.get("LicenseShortName", {}).get("value", ""),
            "url": image.get("descriptionurl", ""),
        }
    return out


def war_images(wars: list[dict]) -> dict:
    """The chosen flag or map for each war, keyed by the war's source article."""
    titles = {w["title"] for w in wars}
    if set(WAR_IMAGES) != titles:
        raise ValueError(f"War images: {set(WAR_IMAGES) ^ titles}")
    names = [f"File:{f}" for f in WAR_IMAGES.values()]
    found = wiki_query(
        titles="|".join(names),
        prop="imageinfo",
        iiprop="extmetadata|url",
        iiurlwidth=160,
        iiextmetadatafilter="Artist|LicenseShortName",
        redirects=1,
    )
    out = {}
    for war in wars:
        name = f"File:{WAR_IMAGES[war['title']]}"
        page = found.get(found.get(name, {}).get("redirect", name), {})
        image = (page.get("imageinfo") or [{}])[0]
        if not image.get("thumburl"):
            raise ValueError(f"War images: no file {name}")
        meta = image.get("extmetadata", {})
        ext = Path(image["thumburl"].split("?")[0]).suffix.lower()
        if ext not in {".png", ".jpg", ".jpeg", ".gif"}:
            ext = ".png"
        path = PORTRAITS / f"war-{slug(war['title'])}{ext}"
        if not path.exists():
            path.write_bytes(get(image["thumburl"]).content)
            time.sleep(0.2)
        artist = once(
            clean(html.unescape(TAGS.sub("", meta.get("Artist", {}).get("value", ""))))
        )
        out[war["source"]] = {
            "src": f"portraits/{path.name}",
            "author": artist[:120] or "Unknown",
            "licence": meta.get("LicenseShortName", {}).get("value", ""),
            "url": image.get("descriptionurl", ""),
        }
    return out


def once(text: str) -> str:
    """Commons sometimes repeats a credit back to back: 'Unknown authorUnknown author'."""
    text = re.sub(r"(Unknown author)\s*\1", r"\1", text)
    match = re.fullmatch(r"(.+?)\s*\1", text)
    return match.group(1) if match else text


def wiki_query(**params) -> dict:
    """A Wikipedia query, following continuation, merged by page."""
    pages: dict[str, dict] = {}
    params = {"action": "query", "format": "json", "formatversion": 2, **params}
    while True:
        data = get(WIKI_API, params=params).json()
        for page in data.get("query", {}).get("pages", []):
            pages.setdefault(page["title"], {}).update(page)
        for item in data.get("query", {}).get("redirects", []):
            pages.setdefault(item["from"], {})["redirect"] = item["to"]
        time.sleep(0.5)
        if "continue" not in data:
            return pages
        params.update(data["continue"])


def slug(title: str) -> str:
    return re.sub(r"[^a-z0-9]+", "-", title.lower()).strip("-")


def build_portraits(offices: dict) -> dict:
    """A small free-licensed picture for each monarch, Governor-General, prime
    minister and premier, and for each event and war: the lead image of the
    Wikipedia article, saved next to the page so visitors don't load anything from
    elsewhere, with its author and licence for the credit."""
    history = json.loads((DATA / "history.json").read_text())
    terms = (
        offices["prime_ministers"]["terms"]
        + offices["governors_general"]["terms"]
        + [t for p in offices["premiers"].values() for t in p["terms"]]
    )
    titles = {t["wiki"] for t in terms if t.get("wiki")}
    titles |= {j["wiki"] for j in history["chief_justices"]}
    titles |= set(MONARCH_PAGES.values())
    items = history["events"]
    unknown = NO_PICTURE - {item["title"] for item in items}
    if unknown:
        raise ValueError(f"Portraits: NO_PICTURE names unknown items {unknown}")
    titles |= {
        item["source"]
        for item in items
        if item["title"] not in NO_PICTURE and item["title"] not in EVENT_IMAGES
    }
    titles |= {f for f in EVENT_IMAGES.values() if not f.startswith("File:")}
    known = {m["name"] for m in history["monarchs"]}
    if known - set(MONARCH_PAGES):
        raise ValueError(f"Portraits: no page for {known - set(MONARCH_PAGES)}")

    images: dict[str, dict] = {}
    titles -= set(HCA_PORTRAITS)
    titles = sorted(titles)
    for i in range(0, len(titles), 50):
        found = wiki_query(
            titles="|".join(titles[i : i + 50]),
            prop="pageimages",
            piprop="thumbnail|name",
            pithumbsize=96,
            pilicense="free",
            redirects=1,
        )
        for title in titles[i : i + 50]:
            page = found.get(found.get(title, {}).get("redirect", title), {})
            if page.get("thumbnail") and page.get("pageimage"):
                images[title] = {
                    "file": page["pageimage"],
                    "thumb": page["thumbnail"]["source"],
                }

    for title, name in PORTRAIT_FILES.items():
        found = wiki_query(
            titles=f"File:{name}", prop="imageinfo", iiprop="url", iiurlwidth=96
        )
        info = next(iter(found.values()))["imageinfo"][0]
        images[title] = {"file": name, "thumb": info.get("thumburl") or info["url"]}
    files = sorted({f"File:{v['file']}" for v in images.values()})
    credits: dict[str, dict] = {}
    for i in range(0, len(files), 50):
        found = wiki_query(
            titles="|".join(files[i : i + 50]),
            prop="imageinfo",
            iiprop="extmetadata|url",
            iiextmetadatafilter="Artist|LicenseShortName",
        )
        for title, page in found.items():
            info = (page.get("imageinfo") or [{}])[0]
            meta = info.get("extmetadata", {})
            artist = once(
                clean(
                    html.unescape(TAGS.sub("", meta.get("Artist", {}).get("value", "")))
                )
            )
            credits[title.removeprefix("File:").replace(" ", "_")] = {
                "author": artist[:120] or "Unknown",
                "licence": meta.get("LicenseShortName", {}).get("value", ""),
                "url": info.get("descriptionurl", ""),
            }

    PORTRAITS.mkdir(exist_ok=True)
    people = {}
    for title, image in sorted(images.items()):
        ext = Path(image["thumb"].split("?")[0]).suffix.lower()
        if ext not in {".jpg", ".jpeg", ".png", ".webp", ".gif"}:
            ext = ".jpg"
        path = PORTRAITS / f"{slug(title)}{ext}"
        if not path.exists():
            path.write_bytes(get(image["thumb"]).content)
            time.sleep(0.2)
        credit = credits.get(image["file"].replace(" ", "_"), {})
        people[title] = {"src": f"portraits/{path.name}", **credit}

    PORTRAITS.mkdir(exist_ok=True)
    people.update(war_images(history["wars"]))
    events = event_images(items, people)
    people.update(hca_portraits())
    wanted = {t["wiki"] for t in offices["prime_ministers"]["terms"] if t.get("wiki")}
    missing = sorted(wanted - set(people))
    if missing:
        raise ValueError(f"Portraits: no free image for prime ministers {missing}")
    logos = party_logos(history["parties"])
    # Pictures no longer used (a person's article changed its image, say) go, so
    # the folder holds only what the page shows.
    used = {
        Path(p["src"]).name
        for p in [*people.values(), *events.values(), *logos.values()]
    }
    for old in PORTRAITS.iterdir():
        if old.name not in used:
            old.unlink()
    log(
        f"  {len(people)} pictures for {len(titles)} articles, {len(logos)} party logos"
    )
    return {
        "source": "https://commons.wikimedia.org",
        "monarchs": MONARCH_PAGES,
        "pages": people,
        "events": events,
        "logos": logos,
    }


LOGO_FIELD = re.compile(
    r"\|\s*logo\s*=\s*(?:\[\[)?(?:File:|Image:)?\s*([^|\]\n]+?\.(?:svg|png|jpe?g|gif))",
    re.IGNORECASE,
)


def party_logos(parties: list[dict]) -> dict:
    """Each party article's infobox logo, as a small thumbnail. Many are on Wikipedia
    as non-free logos; the chart uses them the same way, to identify the party in a
    reference work, and credits them as such."""
    titles = sorted({party["source"] for party in parties})
    files: dict[str, str] = {}
    for i in range(0, len(titles), 20):
        found = wiki_query(
            titles="|".join(titles[i : i + 20]),
            prop="revisions",
            rvprop="content",
            rvslots="main",
            redirects=1,
        )
        for title in titles[i : i + 20]:
            page = found.get(found.get(title, {}).get("redirect", title), {})
            text = (
                (page.get("revisions") or [{}])[0]
                .get("slots", {})
                .get("main", {})
                .get("content", "")
            )
            match = LOGO_FIELD.search(text)
            if match:
                files[title] = "File:" + match.group(1).strip()
    logos: dict[str, dict] = {}
    names = sorted(set(files.values()))
    info: dict[str, dict] = {}
    for i in range(0, len(names), 50):
        found = wiki_query(
            titles="|".join(names[i : i + 50]),
            prop="imageinfo",
            iiprop="extmetadata|url",
            iiurlwidth=96,
            iiextmetadatafilter="Artist|LicenseShortName|NonFree",
            redirects=1,
        )
        for name in names[i : i + 50]:
            page = found.get(found.get(name, {}).get("redirect", name), {})
            info[name] = page
    for title, name in files.items():
        page = info.get(name, {})
        image = (page.get("imageinfo") or [{}])[0]
        meta = image.get("extmetadata", {})
        free = page.get("imagerepository") == "shared" and not meta.get(
            "NonFree", {}
        ).get("value")
        if not image.get("thumburl"):
            continue
        # Thumbnail URLs can carry a query string; the file type is before it.
        ext = Path(image["thumburl"].split("?")[0]).suffix.lower()
        if ext not in {".png", ".jpg", ".jpeg", ".gif"}:
            ext = ".png"
        path = PORTRAITS / f"logo-{slug(title)}{ext}"
        if not path.exists():
            path.write_bytes(get(image["thumburl"]).content)
            time.sleep(0.2)
        artist = once(
            clean(html.unescape(TAGS.sub("", meta.get("Artist", {}).get("value", ""))))
        )[:120]
        logos[title] = {
            "src": f"portraits/{path.name}",
            "author": (artist or "Unknown") if free else title,
            "licence": meta.get("LicenseShortName", {}).get("value", "")
            if free
            else "used to identify the party",
            "url": image.get("descriptionurl", ""),
        }
    missing = sorted(set(titles) - set(logos))
    if missing:
        log(
            f"  no logo in the infobox for {len(missing)} parties: {', '.join(missing)}"
        )
    return logos


# ---------------------------------------------------------------- Main


def write(name: str, payload: dict) -> None:
    path = DATA / f"{name}.json"
    path.write_text(
        json.dumps(payload, ensure_ascii=False, separators=(",", ":")) + "\n"
    )
    log(f"Wrote {path.relative_to(HERE.parent)}")


# ---------------------------------------------------------------- Parliamentary Handbook

# Royal commissions newer than the Handbook's list, from each commission's own site.
LATER_COMMISSIONS = [
    {
        "title": "Royal Commission into the Robodebt Scheme",
        "start": "2022-08-25",
        "end": "2023-07-07",
        "source": "https://robodebt.royalcommission.gov.au/",
    },
    {
        "title": "Royal Commission on Antisemitism and Social Cohesion",
        "start": "2026-01-09",
        "end": "2026-12-18",
        "source": "https://asc.royalcommission.gov.au/",
    },
]
COMMISSION_PREFIX = re.compile(
    r"^(?:.*?—\s*)?(?:Royal Commissions?|Commission|Inquiry)(?:\s+\(\w+\))?\s+"
    r"(?:(?:appointed|of inquiry|to inquire|and report|on|into|of|upon|in relation to|"
    r"in connection with|in the matter of|for|respecting|regarding|concerning|as to|"
    r"an inquiry|and)\s+)*(?:the\s+)?",
    re.IGNORECASE,
)


def handbook(path: str):
    return get(HANDBOOK_API + path).json()


def commission_link(commission: dict) -> str | None:
    """The best place to read about a commission. The Handbook lists each part
    of the report, and the record of the government's response. In order: the
    report as a tabled paper on ParlInfo; the response (Hansard or a media
    release, also ParlInfo); any other report link; then the National Archives
    and the Parliamentary Library catalogue, which ParlInfo no longer finds and
    whose National Archives links only work inside a search session."""
    links = [
        r.get("Link") or "" for r in commission.get("RoyalCommissionReports") or []
    ]
    links = [u.replace("query%3DId", "query=Id") for u in links if u.startswith("http")]
    response = commission.get("GovernmentResponse") or ""

    def rank(url: str) -> int:
        if "tabledpapers" in url:
            return 0
        if url == response:
            return 1
        if "lcatalog" in url:
            return 4
        if "naa.gov.au" in url:
            return 3
        return 2

    candidates = links + ([response] if response.startswith("http") else [])
    if not candidates:
        return None
    best = min(candidates, key=rank)
    barcode = re.search(r"naa\.gov\.au.*?(?:Barcode|B)=(\d+)", best)
    if barcode:
        # The Archives' permanent item link; the search-session links time out.
        best = (
            "https://recordsearch.naa.gov.au/scripts/AutoSearch.asp?O=I&Number="
            + barcode.group(1)
        )
    return best


def commission_name(title: str) -> str:
    """A short label: 'Royal Commission into Aged Care Quality and Safety' ->
    'Aged Care Quality and Safety'."""
    title = re.sub(r"\s+", " ", title.replace("\xa0", " ")).strip()
    short = COMMISSION_PREFIX.sub("", title.rstrip(" …."), count=1)
    # A bracketed aside is for the tooltip's full title, not the label.
    short = re.sub(r"\s*\(.*\)$", "", short)
    short = short or title
    return short[0].upper() + short[1:]


def composition(kind: str) -> dict[str, list]:
    """Each Parliament's party numbers in one chamber, largest first."""
    rows = handbook(
        f"StatisticalInformation/PartyRepresentation?parliamentariantype={kind}"
    )
    out = {}
    for row in rows["Rows"]:
        parties = [
            [p["Party"], p["PartyAbbrev"].strip(), p["Count"], p["PartyColour"]]
            for p in row["Parties"]
            if p["Party"] != "Total" and p["Count"]
        ]
        out[str(row["Parliament"])] = sorted(parties, key=lambda p: -p[2])
    return out


def build_handbook(offices: dict, history: dict) -> dict:
    """Facts from the Parliament's own Handbook: each Parliament's House and Senate
    by party, prime ministers' numbers, and royal commissions. Our office holders'
    dates are checked against it, and any difference is logged."""
    day = official_day
    pms = handbook("HistoricalInformation/PrimeMinisters")
    numbers = {}
    for pm in pms:
        for service in pm["Service"]:
            numbers[day(service["DateStart"])] = pm["Number"]
    pm_terms = offices["prime_ministers"]["terms"]
    for before, term in zip([None, *pm_terms], pm_terms, strict=False):
        carried_on = (
            before and before["name"] == term["name"] and before["end"] == term["start"]
        )
        if not carried_on and term["start"] not in numbers:
            log(
                f"  Handbook has no prime minister starting {term['start']} ({term['name']})"
            )
    gg_numbers = {
        day(h["DateStart"]): h["Number"]
        for h in handbook("HistoricalInformation/OfficeHolders?officeType=6")
    }
    for kind, ours, code in (
        ("Governor-General", offices["governors_general"]["terms"], 6),
        ("monarch", history["monarchs"], 9),
    ):
        theirs = {
            day(h["DateStart"])
            for h in handbook(f"HistoricalInformation/OfficeHolders?officeType={code}")
        }
        for prev, term in zip([None, *ours], ours):
            # A reign split by a house rename (George V, 1917) isn't a new reign.
            continued = prev is not None and prev["name"] == term["name"]
            if term["start"] >= "1901" and term["start"] not in theirs and not continued:
                log(
                    f"  Handbook has no {kind} starting {term['start']} ({term['name']})"
                )
    commissions = [
        {
            "title": re.sub(r"\s+", " ", c["Title"].replace("\xa0", " ")).strip(),
            "name": commission_name(c["Title"]),
            "start": day(c["DateLettersPatent"]),
            "end": day(c["DateFinalReportPresented"]),
            "report": commission_link(c),
        }
        for c in handbook("RoyalCommissions/RoyalCommissions")
        if c["DateLettersPatent"] and c["DateLettersPatent"] >= "1901"
    ]
    have = {c["title"].lower() for c in commissions}
    for later in LATER_COMMISSIONS:
        if later["title"].lower() not in have:
            commissions.append({**later, "name": commission_name(later["title"])})
    commissions.sort(key=lambda c: c["start"])
    log(f"  {len(commissions)} royal commissions, {len(numbers)} prime ministerships")
    return {
        "source": HANDBOOK,
        "pm_numbers": numbers,
        "gg_numbers": gg_numbers,
        "house": composition("mp"),
        "senate": composition("senator"),
        "royal_commissions": commissions,
    }


def main(parts: list[str]) -> int:
    parts = parts or ["offices", "elections", "portraits", "metrics", "handbook"]
    failed = []
    offices = None
    if "offices" in parts:
        try:
            offices = build_offices()
            write("offices", offices)
        except Exception as error:  # noqa: BLE001 - keep the old file, report, go on
            log(f"Offices failed, kept the old file: {error}")
            failed.append("offices")
    if "elections" in parts:
        try:
            if offices is None:
                offices = json.loads((DATA / "offices.json").read_text())
            write("elections", build_elections(offices["prime_ministers"]["terms"]))
        except Exception as error:  # noqa: BLE001
            log(f"Elections failed, kept the old file: {error}")
            failed.append("elections")
    if "portraits" in parts:
        try:
            if offices is None:
                offices = json.loads((DATA / "offices.json").read_text())
            write("portraits", build_portraits(offices))
        except Exception as error:  # noqa: BLE001
            log(f"Portraits failed, kept the old file: {error}")
            failed.append("portraits")
    if "metrics" in parts:
        try:
            write("metrics", build_metrics())
        except Exception as error:  # noqa: BLE001
            log(f"Metrics failed, kept the old file: {error}")
            failed.append("metrics")
    if "handbook" in parts:
        try:
            if offices is None:
                offices = json.loads((DATA / "offices.json").read_text())
            history = json.loads((DATA / "history.json").read_text())
            write("handbook", build_handbook(offices, history))
        except Exception as error:  # noqa: BLE001
            log(f"Handbook failed, kept the old file: {error}")
            failed.append("handbook")
    return 1 if failed else 0


if __name__ == "__main__":
    sys.exit(main(sys.argv[1:]))
