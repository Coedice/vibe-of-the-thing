"""Read each recorded document's text, keep the reports, find their recommendations.

    uv run python -m harvest.extract                  # every document not yet read
    uv run python -m harvest.extract grattan ahuri    # just these organisations
    uv run python -m harvest.extract --limit 10       # at most 10 new documents per organisation
    uv run python -m harvest.extract --sample 3       # also print per-organisation counts and samples
    uv run python -m harvest.extract --no-fetch       # just rebuild the output from the cache

Run from report-search/ after `python -m harvest`. For each document in
data/documents.json the PDF is downloaded into memory, its text read page by
page with PyMuPDF, and the PDF thrown away; only the text is kept, gzipped, in
.cache/text/. A failed download is cached as an error and tried again after 30
days. Then every cached document passes through the content filter (is it a
report at all?) and recommend.find(), and _data/recommendations.yml is
rewritten from the whole cache, so tuning the rules needs no new downloads.
"""

import argparse
import concurrent.futures
import gzip
import hashlib
import itertools
import json
import re
import sys
import threading
import time
from collections import Counter, defaultdict
from dataclasses import dataclass
from datetime import date, timedelta
from pathlib import Path

import pymupdf
import requests
import yaml

from . import recommend, relay
from .sources import USER_AGENT, host_of

HERE = Path(__file__).resolve().parent.parent
DOCUMENTS = HERE / "data" / "documents.json"
TANKS = HERE.parent / "_data" / "think_tanks.yml"
OUTPUT = HERE.parent / "_data" / "recommendations.yml"
CACHE = HERE / ".cache" / "text"

TIMEOUT = 60
HOST_DELAY = 0.5  # seconds between requests to one host
MAX_BYTES = 40 * 1024 * 1024
RETRY_AFTER = timedelta(days=30)
TRANSIENT = re.compile(r"HTTP (?:429|5\d\d)|Timeout|ConnectionError")

MIN_PAGES = 2
MIN_WORDS = 600
MIN_PROSE_SHARE = 0.35  # share of words in lines that read like sentences

pymupdf.TOOLS.mupdf_display_errors(False)


# ---------- Cache ----------


def cache_path(url: str) -> Path:
    return CACHE / f"{hashlib.sha1(url.encode()).hexdigest()}.json.gz"


def read_cache(url: str) -> dict | None:
    path = cache_path(url)
    if not path.exists():
        return None
    try:
        with gzip.open(path, "rt", encoding="utf-8") as f:
            return json.load(f)
    except (OSError, ValueError):
        return None


def write_cache(entry: dict) -> None:
    CACHE.mkdir(parents=True, exist_ok=True)
    path = cache_path(entry["url"])
    tmp = path.with_suffix(".tmp")
    with gzip.open(tmp, "wt", encoding="utf-8") as f:
        json.dump(entry, f, ensure_ascii=False)
    tmp.replace(path)


def needs_fetch(entry: dict | None, today: date) -> bool:
    if entry is None:
        return True
    if not entry.get("error"):
        return False
    if TRANSIENT.search(entry["error"]):
        return True  # rate limits, server errors and timeouts: try again next run
    try:
        fetched = date.fromisoformat(entry.get("fetched", ""))
    except ValueError:
        return True
    return today - fetched >= RETRY_AFTER


# ---------- Download and read ----------


class HostPacer:
    """One request at a time per host, HOST_DELAY apart, across all threads."""

    def __init__(self, delay: float = HOST_DELAY):
        self.delay = delay
        self._locks: dict[str, threading.Lock] = defaultdict(threading.Lock)
        self._last: dict[str, float] = {}
        self._guard = threading.Lock()

    def lock(self, host: str) -> threading.Lock:
        with self._guard:
            return self._locks[host]

    def wait(self, host: str) -> None:
        gap = time.monotonic() - self._last.get(host, 0.0)
        if gap < self.delay:
            time.sleep(self.delay - gap)

    def done(self, host: str) -> None:
        self._last[host] = time.monotonic()


def pdf_date(metadata: dict | None) -> str | None:
    """'D:20230512093000+10'00'' -> '2023-05-12'."""
    match = re.match(
        r"(?:D:)?(\d{4})(\d{2})(\d{2})", (metadata or {}).get("creationDate") or ""
    )
    if not match:
        return None
    try:
        return date(*map(int, match.groups())).isoformat()
    except ValueError:
        return None


def read_pdf(data: bytes) -> tuple[list[str], str | None]:
    """Page texts and creation date of a PDF held in memory."""
    with pymupdf.open(stream=data, filetype="pdf") as doc:
        pages = [page.get_text("text") for page in doc]
        return pages, pdf_date(doc.metadata)


class Refused(Exception):
    """The server answered, but not with a PDF we can take."""


def download(session: requests.Session, url: str) -> bytes:
    target, headers = relay.route(url)
    with session.get(target, timeout=TIMEOUT, stream=True, headers=headers) as response:
        if response.status_code >= 400:
            raise Refused(f"HTTP {response.status_code}")
        size = int(response.headers.get("content-length") or 0)
        if size > MAX_BYTES:
            raise Refused(f"too big ({size // 1_000_000} MB)")
        chunks, total = [], 0
        for chunk in response.iter_content(1 << 16):
            total += len(chunk)
            if total > MAX_BYTES:
                raise Refused(f"too big (over {MAX_BYTES // 1_000_000} MB)")
            chunks.append(chunk)
    data = b"".join(chunks)
    if not data.lstrip()[:5].startswith(b"%PDF"):
        kind = response.headers.get("content-type", "unknown").split(";")[0]
        raise Refused(f"not a PDF ({kind})")
    return data


def fetch_one(session: requests.Session, url: str, pacer: HostPacer) -> dict:
    entry = {"url": url, "fetched": date.today().isoformat()}
    host = host_of(url)
    with pacer.lock(host):
        pacer.wait(host)
        try:
            data = download(session, url)
        except requests.RequestException as error:
            entry["error"] = type(error).__name__
            return entry
        except Refused as error:
            entry["error"] = str(error)
            return entry
        finally:
            pacer.done(host)
    try:
        pages, created = read_pdf(data)
    except Exception as error:  # noqa: BLE001 - a broken PDF is just an error entry
        entry["error"] = f"unreadable PDF ({type(error).__name__})"
        return entry
    finally:
        del data  # never kept: the PDF exists only in memory, only until it's read
    entry.update(
        pages=pages,
        page_count=len(pages),
        words=sum(len(p.split()) for p in pages),
        pdf_date=created,
    )
    return entry


# ---------- Content filter ----------


@dataclass
class Verdict:
    accepted: bool
    reason: str = ""


def prose_share(pages: list[str]) -> float:
    """Share of words on lines of 7+ words: tables, forms and slides come out
    of PyMuPDF as short lines (one cell or field each), prose as long ones."""
    total = prose = 0
    for page in pages:
        for line in page.splitlines():
            n = len(line.split())
            total += n
            if n >= 7:
                prose += n
    return prose / total if total else 0.0


def assess(pages: list[str]) -> Verdict:
    """Is this document a report worth showing? Rules only."""
    if len(pages) < MIN_PAGES:
        return Verdict(False, "single page")
    words = sum(len(p.split()) for p in pages)
    if words < MIN_WORDS:
        return Verdict(False, "too little text (scanned or very short)")
    blanks = sum(len(re.findall(r"_{5,}|☐|□|\[ \]", p)) for p in pages)
    if blanks >= max(10, len(pages) * 3):
        return Verdict(False, "a form")
    if prose_share(pages) < MIN_PROSE_SHARE:
        return Verdict(False, "mostly tables or slides")
    return Verdict(True)


def verdict_of(entry: dict | None) -> Verdict:
    if entry is None:
        return Verdict(False, "not read yet")
    if entry.get("error"):
        return Verdict(False, f"download failed: {entry['error']}")
    return assess(entry.get("pages") or [])


# ---------- Output ----------


def report_record(doc: dict, tank_name: str, entry: dict) -> dict:
    found = recommend.find(entry["pages"])
    return {
        "think_tank": tank_name,
        "slug": doc["slug"],
        "source_url": doc["url"],
        "page_url": doc.get("page"),
        "title": doc["title"],
        "kind": doc["kind"],
        "date": doc.get("date") or entry.get("pdf_date"),
        "pages": entry["page_count"],
        "recommendations": [
            {"text": r.text, "page": r.page, "rule": r.rule} for r in found
        ],
    }


def previous_reports(path: Path = OUTPUT) -> dict[str, dict]:
    """Last run's report records by source URL (new schema only)."""
    try:
        data = yaml.safe_load(path.read_text()) or {}
    except OSError:
        return {}
    reports = data.get("reports") or []
    return {
        r["source_url"]: r
        for r in reports
        if isinstance(r, dict) and r.get("source_url")
    }


def build(
    documents: list[dict], tanks: list[dict], previous: dict[str, dict] | None = None
) -> tuple[list[dict], dict]:
    """Report records for every accepted cached document, and per-org stats.

    A document that can't be read this run (not cached, or the download failed)
    keeps its record from the last run, so a site blocking us for a week, or a
    CI run starting with an empty cache, doesn't wipe what's published."""
    previous = previous or {}
    names = {t["slug"]: t["name"] for t in tanks}
    order = {t["slug"]: i for i, t in enumerate(tanks)}
    reports, stats = (
        [],
        defaultdict(lambda: {"documents": 0, "read": 0, "rejected": Counter()}),
    )
    for doc in documents:
        s = stats[doc["slug"]]
        s["documents"] += 1
        entry = read_cache(doc["url"])
        unreadable = entry is None or bool(entry.get("error"))
        if unreadable and doc["url"] in previous:
            kept = dict(previous[doc["url"]])
            kept.update(title=doc["title"], kind=doc["kind"], page_url=doc.get("page"))
            kept["date"] = doc.get("date") or kept.get("date")
            reports.append(kept)
            s["kept"] = s.get("kept", 0) + 1
            continue
        if entry is None:
            continue
        s["read"] += 1
        verdict = verdict_of(entry)
        if not verdict.accepted:
            s["rejected"][verdict.reason] += 1
            continue
        reports.append(report_record(doc, names.get(doc["slug"], doc["slug"]), entry))
    reports.sort(key=lambda r: r["date"] or "", reverse=True)
    reports.sort(key=lambda r: order.get(r["slug"], len(order)))
    return reports, stats


def write_output(reports: list[dict]) -> None:
    text = yaml.safe_dump(
        {"reports": reports}, sort_keys=False, allow_unicode=True, width=1000
    )
    OUTPUT.write_text(text)


def print_summary(
    reports: list[dict], stats: dict, slugs: list[str], samples: int
) -> None:
    by_slug = defaultdict(list)
    for r in reports:
        by_slug[r["slug"]].append(r)
    for slug in slugs or sorted(stats):
        s, rs = stats.get(slug), by_slug.get(slug, [])
        if not s:
            continue
        recs = [(r, rec) for r in rs for rec in r["recommendations"]]
        rules = Counter(rec["rule"] for _, rec in recs)
        rejected = (
            ", ".join(f"{n} {why}" for why, n in s["rejected"].most_common()) or "none"
        )
        print(
            f"\n== {slug}: {s['documents']} documents, {s['read']} read, {len(rs)} accepted, "
            f"rejected: {rejected}\n   {len(recs)} recommendations in "
            f"{sum(1 for r in rs if r['recommendations'])} reports ({dict(rules)})"
        )
        if samples:
            step = max(1, len(recs) // samples)
            for r, rec in recs[::step][:samples]:
                print(f"   - [{rec['rule']}, p{rec['page']}] {rec['text'][:220]}")
                print(f"     ({r['title'][:70]})")


# ---------- Main ----------


def chosen_documents(
    documents: list[dict], slugs: list[str], limit: int, today: date
) -> list[dict]:
    """Documents to download: not cached (or a stale error), newest first,
    at most `limit` per organisation."""
    out, per_org = [], Counter()
    for doc in sorted(documents, key=lambda d: d.get("date") or "", reverse=True):
        if slugs and doc["slug"] not in slugs:
            continue
        if not needs_fetch(read_cache(doc["url"]), today):
            continue
        if limit and per_org[doc["slug"]] >= limit:
            continue
        per_org[doc["slug"]] += 1
        out.append(doc)
    return out


def main(argv=None) -> int:
    parser = argparse.ArgumentParser(
        description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter
    )
    parser.add_argument("slugs", nargs="*", help="only these organisations")
    parser.add_argument(
        "--limit", type=int, default=0, help="new documents per organisation"
    )
    parser.add_argument("--workers", type=int, default=6)
    parser.add_argument(
        "--sample",
        type=int,
        default=0,
        help="sample recommendations to print per organisation",
    )
    parser.add_argument(
        "--no-fetch",
        action="store_true",
        help="download nothing; rebuild the output from the cache",
    )
    args = parser.parse_args(argv)

    documents = json.loads(DOCUMENTS.read_text())["documents"]
    tanks = yaml.safe_load(TANKS.read_text())["think_tanks"]
    todo = (
        []
        if args.no_fetch
        else chosen_documents(documents, args.slugs, args.limit, date.today())
    )
    print(f"{len(todo)} documents to read", flush=True)

    session = requests.Session()
    session.headers.update({"User-Agent": USER_AGENT, "Accept": "application/pdf,*/*"})
    adapter = requests.adapters.HTTPAdapter(pool_maxsize=args.workers)
    session.mount("https://", adapter)
    session.mount("http://", adapter)
    pacer = HostPacer()
    # Spread the queue across hosts so the workers aren't all queued on one site.
    by_host = defaultdict(list)
    for doc in todo:
        by_host[host_of(doc["url"])].append(doc)
    queue = [
        d for group in itertools.zip_longest(*by_host.values()) for d in group if d
    ]
    failed = 0
    with concurrent.futures.ThreadPoolExecutor(args.workers) as pool:
        futures = {pool.submit(fetch_one, session, d["url"], pacer): d for d in queue}
        for n, future in enumerate(concurrent.futures.as_completed(futures), 1):
            entry = future.result()
            write_cache(entry)
            failed += bool(entry.get("error"))
            if n % 25 == 0 or n == len(futures):
                print(f"  {n}/{len(futures)} read, {failed} failed", flush=True)

    reports, stats = build(documents, tanks, previous_reports())
    write_output(reports)
    recs = sum(len(r["recommendations"]) for r in reports)
    with_recs = sum(1 for r in reports if r["recommendations"])
    print(
        f"\n{len(reports)} reports ({with_recs} with recommendations, {recs} recommendations) "
        f"written to {OUTPUT.relative_to(HERE.parent)}"
    )
    print_summary(reports, stats, args.slugs, args.sample)
    return 0


if __name__ == "__main__":
    sys.exit(main())
