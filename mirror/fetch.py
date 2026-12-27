#!/usr/bin/env python3
"""Mirror the data Vibe of the Thing needs from sites that block cloud runners.

Runs on the relay server from systemd timers and writes into
/var/www/vott, which nginx serves read-only at https://130.162.198.184/vott/.

  fetch.py minutes   APH live minutes for both chambers -> minutes.json (When Talk)
  fetch.py pbo       PBO historical fiscal data -> pbo/historical-fiscal-data.xlsx
                     (finds the newest release itself, see pbo())

Standard library only. Files are replaced atomically, and only when they change.
"""

from __future__ import annotations

import io
import json
import os
import re
import sys
import tempfile
import urllib.error
import urllib.parse
import urllib.request
import zipfile
from datetime import date, datetime, timedelta
from pathlib import Path
from zoneinfo import ZoneInfo

OUT = Path(os.environ.get("VOTT_OUT", "/var/www/vott"))
CANBERRA = ZoneInfo("Australia/Sydney")
MINUTES = {
    "house": "https://www.aph.gov.au/Parliamentary_Business/Chamber_documents/Live_Minutes?fullscreen=1",
    "federationChamber": "https://www.aph.gov.au/Parliamentary_Business/Chamber_documents/Live_Federation_Chamber_Minutes?fullscreen=1",
}
# APH's firewall refuses non-browser clients, so the minutes are fetched as a browser. Kept light: once a minute, sitting hours only.
BROWSER_UA = "Mozilla/5.0 (X11; Linux x86_64; rv:133.0) Gecko/20100101 Firefox/133.0"
# The last release known when this was written. Used until a newer one is found.
PBO_FALLBACK_URL = (
    "https://www.pbo.gov.au/sites/default/files/2026-07/"
    "PBO%20-%20Historical%20Fiscal%20Data%20-%202026-27%20Budget.xlsx"
)
PBO_FILES = "https://www.pbo.gov.au/sites/default/files/"
# The data portal page sits behind a bot check, but the files themselves don't.
# The Internet Archive's index of PBO's files lists past release names, and
# each new release is also looked for under the names PBO has used before.
ARCHIVE_INDEX = (
    "https://web.archive.org/cdx/search/cdx?url=www.pbo.gov.au/sites/default/files/"
    "&matchType=prefix&collapse=urlkey&fl=original&filter=urlkey:.*historical.{0,6}fiscal.{0,6}data.*"
)
PBO_NAMES = [
    "PBO - Historical Fiscal Data - {fy} {release}.xlsx",
    "{fy} {release} Historical Fiscal Data.xlsx",
    "PBO Historical fiscal data - {fy} {release}.xlsx",
    "PBO Historical fiscal data - {fy} {release} update.xlsx",
    "Historical Fiscal Data - {fy} {release}.xlsx",
    "Historical fiscal data - {fy} {release}.xlsx",
]
# Sheets the site reads; a file without them is not used.
PBO_SHEETS = {"Table 1", "Table 6", "Table 7", "Table 8"}
# Order of releases within a financial year
RELEASES = {"Budget": 0, "PEFO": 1, "MYEFO": 2}
# A release this old with nothing newer found is reported once a month
STALE_AFTER = timedelta(days=270)
NTFY_TOPIC_FILE = Path(os.environ.get("VOTT_NTFY_TOPIC_FILE", "/etc/vott-fetch/ntfy-topic"))


def get(url: str, user_agent: str | None = None, method: str = "GET") -> bytes:
    request = urllib.request.Request(url, method=method)
    if user_agent:
        request.add_header("User-Agent", user_agent)
    with urllib.request.urlopen(request, timeout=60) as response:
        return response.read()


def write_if_changed(path: Path, data: bytes) -> bool:
    if path.exists() and path.read_bytes() == data:
        return False
    path.parent.mkdir(parents=True, exist_ok=True)
    fd, tmp = tempfile.mkstemp(dir=path.parent, prefix=".tmp-")
    with os.fdopen(fd, "wb") as handle:
        handle.write(data)
    os.chmod(tmp, 0o644)
    os.replace(tmp, path)
    return True


def sitting_hours(now: datetime) -> bool:
    local = now.astimezone(CANBERRA)
    return local.weekday() < 5 and (8, 0) <= (local.hour, local.minute) <= (23, 30)


def minutes(force: bool = False) -> str:
    target = OUT / "minutes.json"
    now = datetime.now(CANBERRA)
    if not force and target.exists() and not sitting_hours(now):
        return "outside sitting hours, skipped"
    pages = {key: get(url, BROWSER_UA).decode("utf-8", "replace") for key, url in MINUTES.items()}
    old = json.loads(target.read_text()) if target.exists() else {}
    if all(old.get(key) == html for key, html in pages.items()):
        return "unchanged"
    body = {**pages, "fetchedAt": now.isoformat(timespec="seconds")}
    write_if_changed(target, json.dumps(body).encode())
    return f"updated ({sum(len(p) for p in pages.values())} chars)"


def notify(title: str, message: str) -> None:
    """Push an alert if a ntfy topic is configured. Never fails the job."""
    try:
        topic = NTFY_TOPIC_FILE.read_text().strip()
    except OSError:
        return
    request = urllib.request.Request(
        f"https://ntfy.sh/{topic}", data=message.encode(), headers={"Title": title}
    )
    try:
        urllib.request.urlopen(request, timeout=10).close()
    except OSError:
        pass


def release_of(url: str) -> tuple[int, int, str] | None:
    """(financial year start, release order, upload month) from a PBO file URL."""
    path = urllib.parse.unquote(urllib.parse.urlsplit(url).path)
    name = path.rsplit("/", 1)[-1]
    if not re.search(r"historical[\s_-]*fiscal[\s_-]*data", name, re.I):
        return None
    if re.search(r"forecast", name, re.I) or not name.lower().endswith(".xlsx"):
        return None
    fy = re.search(r"(20\d\d)-\d\d", name)
    release = re.search(r"\b(Budget|PEFO|MYEFO)\b", name, re.I)
    month = re.search(r"/files/(20\d\d-\d\d)/", path)
    if not (fy and release and month):
        return None
    order = RELEASES[{k.lower(): k for k in RELEASES}[release.group(1).lower()]]
    return int(fy.group(1)), order, month.group(1)


def next_releases(fy: int, order: int) -> list[tuple[int, str]]:
    """The releases that can follow one, as (financial year start, name)."""
    if order == RELEASES["MYEFO"]:
        return [(fy + 1, "Budget"), (fy + 1, "PEFO")]
    return [(fy, "MYEFO"), (fy, "PEFO"), (fy + 1, "Budget")]


def months_since(month: str, today: date) -> list[str]:
    year, mon = map(int, month.split("-"))
    out = []
    while (year, mon) <= (today.year, today.month):
        out.append(f"{year}-{mon:02d}")
        year, mon = (year + 1, 1) if mon == 12 else (year, mon + 1)
    return out


def archived_urls() -> list[str]:
    try:
        text = get(ARCHIVE_INDEX).decode("utf-8", "replace")
    except OSError:
        return []
    return [line.strip().replace("http://", "https://", 1) for line in text.splitlines() if line.strip()]


def exists(url: str) -> bool:
    try:
        get(url, method="HEAD")
        return True
    except urllib.error.HTTPError:
        return False


def probed_urls(current: str, today: date) -> list[str]:
    known = release_of(current)
    if not known:
        return []
    fy, order, month = known
    found = []
    for next_fy, release in next_releases(fy, order):
        label = f"{next_fy}-{(next_fy + 1) % 100:02d}"
        for upload in months_since(month, today):
            for name in PBO_NAMES:
                url = PBO_FILES + upload + "/" + urllib.parse.quote(name.format(fy=label, release=release))
                if exists(url):
                    found.append(url)
    return found


def valid_workbook(data: bytes) -> bool:
    try:
        with zipfile.ZipFile(io.BytesIO(data)) as book:
            names = set(re.findall(r'<sheet [^>]*name="([^"]+)"', book.read("xl/workbook.xml").decode()))
    except (zipfile.BadZipFile, KeyError):
        return False
    return PBO_SHEETS <= names


def pbo(today: date | None = None) -> str:
    today = today or date.today()
    folder = OUT / "pbo"
    state_file = folder / "state.json"
    state = json.loads(state_file.read_text()) if state_file.exists() else {}
    source = folder / "source.txt"
    current = source.read_text().strip() if source.exists() else PBO_FALLBACK_URL
    if (release_of(PBO_FALLBACK_URL) or ()) > (release_of(current) or ()):
        current = PBO_FALLBACK_URL

    # Look for a newer release once a day
    if state.get("checked") != today.isoformat():
        candidates = archived_urls() + probed_urls(current, today)
        newer = sorted(
            (release_of(u), u) for u in candidates
            if release_of(u) and release_of(u) > (release_of(current) or ())
        )
        for _, url in reversed(newer):
            try:
                data = get(url)
            except OSError:
                continue
            if valid_workbook(data):
                current = url
                notify("PBO data: new release", urllib.parse.unquote(url.rsplit("/", 1)[-1]))
                break
        state["checked"] = today.isoformat()

    data = get(current)
    if not valid_workbook(data):
        raise SystemExit(f"PBO file is not the expected workbook ({len(data)} bytes): {current}")
    changed = write_if_changed(folder / "historical-fiscal-data.xlsx", data)
    write_if_changed(source, (current + "\n").encode())

    # Say so once a month when no newer release has turned up for a long time
    month = (release_of(current) or (0, 0, today.strftime("%Y-%m")))[2]
    age = today - date.fromisoformat(month + "-01")
    if age > STALE_AFTER and state.get("stale_warned") != today.strftime("%Y-%m"):
        notify("PBO data may be out of date", f"No release newer than {month} found.")
        state["stale_warned"] = today.strftime("%Y-%m")
    write_if_changed(state_file, json.dumps(state).encode())
    return f"{'updated' if changed else 'unchanged'} ({len(data)} bytes) from {current}"

if __name__ == "__main__":
    job = sys.argv[1] if len(sys.argv) > 1 else ""
    if job == "minutes":
        print(minutes(force="--force" in sys.argv))
    elif job == "pbo":
        print(pbo())
    else:
        raise SystemExit(__doc__)
