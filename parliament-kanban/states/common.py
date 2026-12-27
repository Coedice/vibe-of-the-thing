"""Shared pieces for the State and Territory boards.

Each parliament module has a `fetch(get) -> Board` that reads that parliament's
own bills pages. `get(url)` is an HTTP GET that goes through the relay server
relay for parliaments that refuse GitHub's addresses (see RELAYED), when
VOTT_RELAY_TOKEN is set; otherwise it fetches directly.
"""

import os
import re
import time
from dataclasses import asdict, dataclass, field
from datetime import date, datetime
from pathlib import Path
from urllib.parse import urlsplit

import requests
import yaml

ROOT = Path(__file__).resolve().parents[2]  # the site
DATA = ROOT / "_data" / "state_bills"

USER_AGENT = "Mozilla/5.0 (X11; Linux x86_64; rv:128.0) Gecko/20100101 Firefox/128.0"

# Must match the relay's host map in /etc/nginx/conf.d/vott-relay.conf on the relay server.
RELAY = "https://130.162.198.184/vott/relay/"
RELAYED = {
    "www.parliament.wa.gov.au": "wa",
    "www.parliament.tas.gov.au": "tas",
    "www.parliament.act.gov.au": "act",
    "www.parliament.qld.gov.au": "qld",
}


def relay_route(url: str, token: str) -> tuple[str, dict]:
    parts = urlsplit(url)
    site = RELAYED.get(parts.netloc.lower())
    if not token or not site or parts.scheme != "https":
        return url, {}
    rest = url[len(f"{parts.scheme}://{parts.netloc}") :] or "/"
    return f"{RELAY}{site}{rest}", {"X-Relay-Token": token}


class Getter:
    """Polite GET with retries; relayed where needed."""

    def __init__(self, delay: float = 0.5, token: str | None = None):
        self.session = requests.Session()
        self.session.headers["User-Agent"] = USER_AGENT
        self.delay = delay
        self.token = os.environ.get("VOTT_RELAY_TOKEN", "") if token is None else token
        self._last = 0.0

    def __call__(
        self, url: str, headers: dict | None = None, **kwargs
    ) -> requests.Response:
        target, relay_headers = relay_route(url, self.token)
        headers = {**relay_headers, **(headers or {})}
        for attempt in range(3):
            wait = self.delay - (time.monotonic() - self._last)
            if wait > 0:
                time.sleep(wait)
            self._last = time.monotonic()
            try:
                response = self.session.get(
                    target, headers=headers, timeout=60, **kwargs
                )
            except requests.RequestException:
                if attempt == 2:
                    raise
            else:
                if response.status_code < 400:
                    return response
                if response.status_code in (401, 403, 404) or attempt == 2:
                    response.raise_for_status()
            time.sleep(3 * (attempt + 1))
        raise RuntimeError("unreachable")


@dataclass
class Bill:
    id: str  # unique across parliaments: "<code>-<slug>"
    title: str
    url: str
    origin: str | None = None  # "lower" or "upper": where the bill started
    stage: str | None = None  # the parliament's own words for where it's up to
    passed_origin: bool = False
    passed_other: bool = False
    failed: bool = False
    assent: str | None = None  # ISO dates throughout
    introduced: str | None = None
    last_updated: str | None = None
    introducer: str | None = None
    introducer_role: str | None = None  # "Treasurer", when the bill pages give one
    introducer_url: str | None = None  # their member page
    party: str | None = None  # as in _data/parties.yml
    photo: str | None = None
    type: str | None = None  # "Government", "Private member's" or None if unknown
    summary: str | None = None
    pdf_url: str | None = None

    @property
    def column(self) -> str:
        if self.failed:
            return "failed"
        if self.assent or (self.passed_origin and self.passed_other):
            return "passed"
        return "pending"


@dataclass
class Board:
    code: str
    name: str  # "Parliament of South Australia"
    lower: str  # "House of Assembly"
    upper: str | None  # None for single-house parliaments
    source_url: str
    bills: list[Bill] = field(default_factory=list)
    note: str | None = None

    def as_data(self, today: date) -> dict:
        columns = {"pending": [], "passed": [], "failed": []}
        for bill in self.bills:
            if not bill.last_updated:
                bill.last_updated = latest(bill.assent, bill.introduced)
            columns[bill.column].append(
                {**asdict(bill), "initials": initials(bill.introducer)}
            )
        for bills in columns.values():
            bills.sort(
                key=lambda b: (b["last_updated"] or "", b["title"]), reverse=True
            )
        return {
            "code": self.code,
            "name": self.name,
            "lower": self.lower,
            "upper": self.upper,
            "source_url": self.source_url,
            "note": self.note,
            "updated": today.isoformat(),
            "parties": sorted({b.party for b in self.bills if b.party}),
            **columns,
        }


# ---------- Small helpers ----------

MONTHS = {
    m: i
    for i, m in enumerate(
        [
            "jan",
            "feb",
            "mar",
            "apr",
            "may",
            "jun",
            "jul",
            "aug",
            "sep",
            "oct",
            "nov",
            "dec",
        ],
        1,
    )
}


def parse_date(text: str | None) -> str | None:
    """'21/10/26', '21/10/2026', '21-10-26', '21 Oct 2026', '2026-10-21T..' -> '2026-10-21'."""
    if not text:
        return None
    text = text.strip()
    if m := re.match(r"(\d{4})-(\d{2})-(\d{2})", text):
        return f"{m[1]}-{m[2]}-{m[3]}"
    if m := re.search(r"\b(\d{1,2})[/-](\d{1,2})[/-](\d{2}|\d{4})\b", text):
        d, mo, y = int(m[1]), int(m[2]), int(m[3])
    elif m := re.search(r"\b(\d{1,2}) ([A-Za-z]{3})[a-z]* (\d{4})\b", text):
        d, mo, y = int(m[1]), MONTHS.get(m[2].lower()), int(m[3])
    else:
        return None
    if y < 100:
        y += 2000
    try:
        return date(y, mo, d).isoformat() if mo else None
    except ValueError:
        return None


def latest(*dates: str | None) -> str | None:
    found = [d for d in dates if d]
    return max(found) if found else None


def slug(text: str) -> str:
    return re.sub(r"[^a-z0-9]+", "-", text.lower()).strip("-")[:90]


def clean(text: str | None) -> str | None:
    if text is None:
        return None
    text = re.sub(r"\s+", " ", text.replace("\xa0", " ")).strip()
    return text or None


def today() -> date:
    return datetime.now().date()


MINISTER = re.compile(
    r"\b(?:minister|treasurer|premier|attorney[- ]general|chief minister|leader of the government)\b",
    re.IGNORECASE,
)


def government_if_minister(introducer: str | None) -> str | None:
    """'Government' when a minister brought the bill in; otherwise unknown (None),
    since a named member can also be carrying a government bill."""
    if (
        introducer
        and MINISTER.search(introducer)
        and "shadow" not in introducer.lower()
    ):
        return "Government"
    return None


TITLES = {
    "hon",
    "the",
    "dr",
    "mr",
    "mrs",
    "ms",
    "miss",
    "mx",
    "prof",
    "professor",
    "mp",
    "mlc",
    "mla",
    "am",
    "sc",
}


def initials(introducer: str | None) -> str | None:
    """'Hon Robert Simms MLC' -> 'RS', 'Mr Steel (Treasurer)' -> 'S'; None for a
    role with no name ('Minister for Justice', 'the Treasurer')."""
    if not introducer or MINISTER.search(re.sub(r"\(.*?\)", "", introducer)):
        return None
    words = [
        w
        for w in re.sub(r"\(.*?\)", "", introducer).replace(",", " ").split()
        if w.lower().strip(".") not in TITLES
    ]
    if not words:
        return None
    return (words[0][0] + (words[-1][0] if len(words) > 1 else "")).upper()


def previous(code: str) -> dict[str, dict]:
    """Last run's bills by id, so slow per-bill lookups (PDFs, bill pages) for
    bills that haven't changed can be reused rather than fetched every run."""
    path = DATA / f"{code}.yml"
    if not path.exists():
        return {}
    data = yaml.safe_load(path.read_text()) or {}
    return {
        b["id"]: b for c in ("pending", "passed", "failed") for b in data.get(c) or []
    }
