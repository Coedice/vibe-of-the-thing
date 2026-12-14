#!/usr/bin/env python3
"""Mirror the data Vibe of the Thing needs from sites that block cloud runners.

Runs on public-things (Oracle Cloud, Melbourne) from systemd timers and writes into
/var/www/vott, which nginx serves read-only at https://130.162.198.184/vott/.

  fetch.py minutes   APH live minutes for both chambers -> minutes.json (When Talk)
  fetch.py pbo       PBO historical fiscal data -> pbo/historical-fiscal-data.xlsx

Standard library only. Files are replaced atomically, and only when they change.
"""

from __future__ import annotations

import json
import os
import sys
import tempfile
import urllib.request
from datetime import datetime
from pathlib import Path
from zoneinfo import ZoneInfo

OUT = Path(os.environ.get("VOTT_OUT", "/var/www/vott"))
CANBERRA = ZoneInfo("Australia/Sydney")
MINUTES = {
    "house": "https://www.aph.gov.au/Parliamentary_Business/Chamber_documents/Live_Minutes?fullscreen=1",
    "federationChamber": "https://www.aph.gov.au/Parliamentary_Business/Chamber_documents/Live_Federation_Chamber_Minutes?fullscreen=1",
}
# APH's firewall refuses non-browser clients, so the minutes are fetched as a browser
# (agreed with Gavin, 2026-12-15). Kept light: once a minute, sitting hours only.
BROWSER_UA = "Mozilla/5.0 (X11; Linux x86_64; rv:133.0) Gecko/20100101 Firefox/133.0"
PBO_URL = os.environ.get(
    "PBO_URL",
    "https://www.pbo.gov.au/sites/default/files/2025-04/"
    "PBO%20Historical%20fiscal%20data%20-%202025-26%20Budget%20update.xlsx",
)


def get(url: str, user_agent: str | None = None) -> bytes:
    request = urllib.request.Request(url)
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


def pbo() -> str:
    data = get(PBO_URL)
    if not data.startswith(b"PK"):
        raise SystemExit(f"PBO returned something that is not a spreadsheet ({len(data)} bytes)")
    changed = write_if_changed(OUT / "pbo" / "historical-fiscal-data.xlsx", data)
    write_if_changed(OUT / "pbo" / "source.txt", (PBO_URL + "\n").encode())
    return f"{'updated' if changed else 'unchanged'} ({len(data)} bytes)"


if __name__ == "__main__":
    job = sys.argv[1] if len(sys.argv) > 1 else ""
    if job == "minutes":
        print(minutes(force="--force" in sys.argv))
    elif job == "pbo":
        print(pbo())
    else:
        raise SystemExit(__doc__)
