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
NO_PICTURE = {
    "Swan River Colony founded",
    "The secret ballot",
    "Women's vote federally",
    "Harvester judgment",
    "Spanish flu",
    "Post-war migration program",
    "Snowy Mountains Scheme begins",
    "Whitlam dismissal",
    "Aboriginal Land Rights Act",
    "Australia Act",
    "Mabo decision",
    "GST begins",
    "Myall Creek massacre",
}
# Each war's picture is a flag or a map of where it was fought, rather than a
# battlefield photograph.
WAR_IMAGES = {
    "Frontier wars": "Australian Aboriginal Flag.svg",
    "Sudan": "Suakin and defences, January 1885.png",
    "Boer War": "South Africa late19thC map.png",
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
    titles |= set(MONARCH_PAGES.values())
    items = history["events"]
    unknown = NO_PICTURE - {item["title"] for item in items}
    if unknown:
        raise ValueError(f"Portraits: NO_PICTURE names unknown items {unknown}")
    titles |= {item["source"] for item in items if item["title"] not in NO_PICTURE}
    known = {m["name"] for m in history["monarchs"]}
    if known - set(MONARCH_PAGES):
        raise ValueError(f"Portraits: no page for {known - set(MONARCH_PAGES)}")

    images: dict[str, dict] = {}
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
    wanted = {t["wiki"] for t in offices["prime_ministers"]["terms"] if t.get("wiki")}
    missing = sorted(wanted - set(people))
    if missing:
        raise ValueError(f"Portraits: no free image for prime ministers {missing}")
    logos = party_logos(history["parties"])
    # Pictures no longer used (a person's article changed its image, say) go, so
    # the folder holds only what the page shows.
    used = {Path(p["src"]).name for p in [*people.values(), *logos.values()]}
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
    for kind, ours, code in (
        ("Governor-General", offices["governors_general"]["terms"], 6),
        ("monarch", history["monarchs"], 9),
    ):
        theirs = {
            day(h["DateStart"])
            for h in handbook(f"HistoricalInformation/OfficeHolders?officeType={code}")
        }
        for term in ours:
            if term["start"] >= "1901" and term["start"] not in theirs:
                log(
                    f"  Handbook has no {kind} starting {term['start']} ({term['name']})"
                )
    commissions = [
        {
            "title": re.sub(r"\s+", " ", c["Title"].replace("\xa0", " ")).strip(),
            "name": commission_name(c["Title"]),
            "start": day(c["DateLettersPatent"]),
            "end": day(c["DateFinalReportPresented"]),
            "report": (c.get("RoyalCommissionReports") or [{}])[0].get("Link"),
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
