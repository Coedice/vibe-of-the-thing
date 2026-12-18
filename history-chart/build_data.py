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
}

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
    "UAP": "United Australia",
    "United Australia Party": "United Australia",
    "Commonwealth Liberal Party": "Commonwealth Liberal",
    "Free Trade Party": "Free Trade",
    "Anti-Socialist": "Free Trade",
    "Protectionist Party": "Protectionist",
    "Kidston; Liberal": "Kidstonite",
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
    "National Labor": "#E2826B",
    "Liberal": "#1C4F9C",
    "Liberal National": "#1456F1",
    "Liberal and Country": "#080CAB",
    "Liberal and Country League": "#0095B6",
    "Country": "#008000",
    "National": "#008000",
    "United Country": "#006644",
    "Country and Progressive National": "#008B8B",
    "Nationalist": "#6495ED",
    "United Australia": "#2A2A80",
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
        ("1932-01-06", "United Australia", False),
        ("1934-11-09", "United Australia", True),
    ],
    ("Robert Menzies", "1939-04-26"): [
        ("1939-04-26", "United Australia", False),
        ("1940-03-14", "United Australia", True),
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


def row_colours(page: str) -> list[tuple[str, str, str]]:
    """Each table row's party colour, with the row's first full date (the day the
    term began) and its text, as (start, text, colour)."""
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
        if not colour or not colour.startswith("#"):
            continue
        if len(colour) == 4:
            colour = "#" + "".join(c * 2 for c in colour[1:])
        text = clean(row.get_text(" "))
        for day in re.findall(r"\d{1,2} [A-Z][a-z]+ \d{4}", text):
            try:
                start = parse_date(day)
            except ValueError:
                continue
            found.append((start, text, colour.upper()))
            break
    return found


def colour_terms(terms: list[dict], page: str, label: str) -> None:
    """Give each term its party colour: the colour of its row on Wikipedia, or the
    party's usual colour when the row can't be matched."""
    rows = row_colours(page)
    missing = []
    matched = 0
    for term in terms:
        surname = term["name"].split()[-1]
        colour = None
        if not term.get("split"):
            colour = next(
                (
                    c
                    for start, text, c in rows
                    if start == term["start"] and surname in text
                ),
                None,
            )
        matched += colour is not None
        colour = colour or PARTY_COLOURS.get(term["party"])
        if colour is None:
            missing.append(f"{term['name']} ({term['party']})")
        term["colour"] = colour
        term.pop("split", None)
    if missing:
        raise ValueError(f"{label}: no colour for {', '.join(missing)}")
    log(f"  {matched} of {len(terms)} coloured from their row")
    if matched < len(terms) * 0.6:
        raise ValueError(f"{label}: only {matched} of {len(terms)} rows matched")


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
    r"(?:\d+(?:st|nd|rd|th) )?(?:Earl|Baron|Viscount|Marquess) (?:of )?(\w+)"
)


def person_name(text) -> str:
    """The person's name, without birth years, seat or titles."""
    text = clean(text)
    peer = PEERAGE.search(text)
    if peer:
        return "Lord " + peer.group(1)
    text = re.split(
        r" \(| MP for| MLA for| MHA for| MLC for| Councillor| MP,| born ", text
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


def office_table(tables: list[pd.DataFrame]) -> pd.DataFrame:
    for table in tables:
        columns = " ".join(table.columns).lower()
        if ("took office" in columns or "term start" in columns) and len(table) > 10:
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


def check_terms(terms: list[dict], label: str, first_year: int) -> None:
    if len(terms) < 10:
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


def build_offices() -> dict:
    log("Prime ministers")
    pm_page = "List_of_prime_ministers_of_Australia"
    pms = split_pms(terms_from(office_table(wiki_tables(pm_page)), with_party=True))
    check_terms(pms, "Prime ministers", 1901)
    colour_terms(pms, pm_page, "Prime ministers")

    log("Governors-General")
    gg_page = "List_of_governors-general_of_Australia"
    ggs = terms_from(office_table(wiki_tables(gg_page)), with_party=False)
    check_terms(ggs, "Governors-General", 1901)

    premiers = {}
    for state, page in STATES.items():
        log(f"Premiers of {state}")
        terms = terms_from(office_table(wiki_tables(page)), with_party=True)
        check_terms(terms, f"Premiers of {state}", 1890)
        colour_terms(terms, page, f"Premiers of {state}")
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
    return {"source": wiki_url(page), "elections": elections}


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
    for sex, label in (("Males", "men"), ("Females", "women")):
        series = historical_wide("HPDC6", "Table 1", sex[:-1], "Australia")
        out.append(
            metric(
                f"life-expectancy-{label}",
                "Life expectancy at birth",
                "years",
                "Health",
                "ABS Historical Population, 2021",
                hp,
                "Before 1971 these come from life tables made around a census, so there "
                "are years between figures. From 1996 each figure is a three-year average.",
                [[y, round(v, 1)] for y, v in series],
                1,
                panel="life-expectancy",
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
    infant = historical_wide("HPDC5", "Table 5", "Australia")
    out.append(
        metric(
            "infant-mortality",
            "Infant mortality",
            "deaths per 1,000 births",
            "Health",
            "ABS Historical Population, 2021",
            hp,
            "Deaths of babies under one year old per 1,000 live births.",
            [[y, round(v, 2)] for y, v in infant],
        )
    )

    log("Migration")
    migration = historical_wide("HPDC7", "Table 4", "Australia", "NOM")
    out.append(
        metric(
            "net-migration",
            "Net overseas migration",
            "thousand people",
            "People",
            "ABS Historical Population, 2021",
            hp,
            "Arrivals minus departures, year to 31 December. Methods changed over time, "
            "so early figures are rougher.",
            [[y, round(v / 1000, 2)] for y, v in migration],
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

    log("GDP per person")
    gdp = abs_series("ABS,ANA_AGG,1.0.0/M1.GPM_PCA.20.AUS.Q")
    out.append(
        metric(
            "gdp-per-person",
            "GDP per person",
            "$ a year, real",
            "Economy",
            "ABS National Accounts",
            "https://www.abs.gov.au/statistics/economy/national-accounts/"
            "australian-national-accounts-national-income-expenditure-and-product",
            "Real (chain volume) GDP per person, seasonally adjusted. Each quarter is "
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


# ---------------------------------------------------------------- Main


def write(name: str, payload: dict) -> None:
    path = DATA / f"{name}.json"
    path.write_text(
        json.dumps(payload, ensure_ascii=False, separators=(",", ":")) + "\n"
    )
    log(f"Wrote {path.relative_to(HERE.parent)}")


def main(parts: list[str]) -> int:
    parts = parts or ["offices", "elections", "metrics"]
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
    if "metrics" in parts:
        try:
            write("metrics", build_metrics())
        except Exception as error:  # noqa: BLE001
            log(f"Metrics failed, kept the old file: {error}")
            failed.append("metrics")
    return 1 if failed else 0


if __name__ == "__main__":
    sys.exit(main(sys.argv[1:]))
