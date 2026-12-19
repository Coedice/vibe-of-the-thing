"""Find each organisation's policy documents and record them in documents.json.

    uv run python -m harvest                 # every organisation
    uv run python -m harvest grattan bca     # just these
    uv run python -m harvest --report        # summary of what's recorded

Run from report-search/. Each organisation's `source` in _data/think_tanks.yml
says where to look (see sources.py). Documents already recorded are kept, so a
site that is down for a week doesn't lose its history, and report pages already
read aren't fetched again.
"""

import argparse
import importlib
import concurrent.futures
import json
import re
import sys
from collections import Counter
from datetime import date
from pathlib import Path
from urllib.parse import urljoin, urlparse

import yaml

from . import sources
from .classify import date_in, file_title, kind_of, tidy_title, upload_month

HERE = Path(__file__).resolve().parent.parent
TANKS = HERE.parent / "_data" / "think_tanks.yml"
OUTPUT = HERE / "data" / "documents.json"
DEFAULT_SINCE = 2015
SHOW_UNLABELLED = False
LIMIT = 0  # --limit: report pages read per organisation, for trying a source out


def load_tanks() -> list[dict]:
    return yaml.safe_load(TANKS.read_text())["think_tanks"]


def load_recorded() -> dict:
    if OUTPUT.exists():
        return json.loads(OUTPUT.read_text())
    return {"documents": [], "pages_read": {}}


def normalise_url(url: str) -> str:
    """Strip fragments and cache-busting queries so one file is one record."""
    parsed = urlparse(url)
    query = (
        ""
        if re.fullmatch(r"(?:v|ver|version|u|t|ts|time|_)=\w+", parsed.query or "")
        else parsed.query
    )
    return parsed._replace(fragment="", query=query).geturl()


def find_candidates(
    tank: dict, source: dict, fetch: sources.Fetcher, pages_read: set[str]
) -> tuple[list, list[str]]:
    """Candidates from this organisation's source, and the report pages read for them."""
    site = tank["website"]
    root = source.get("root") or f"{urlparse(site).scheme}://{urlparse(site).netloc}"
    since = date(source.get("since", DEFAULT_SINCE), 1, 1)
    kind = source["type"]
    if kind == "wp_media":
        return sources.wp_media(fetch, root, since), []
    if kind == "custom":
        module = importlib.import_module(f".custom.{source['module']}", __package__)
        return module.candidates(fetch, source), []
    if kind != "pages":
        raise ValueError(f"unknown source type {kind!r}")

    hosts = {sources.host_of(root), *source.get("pdf_hosts", [])}
    if source.get("pdf_listings"):
        listings = [urljoin(root, u) for u in source["pdf_listings"]]
        return sources.listed_pdfs(fetch, listings, hosts, source.get("pages", 30)), []
    links: list[tuple[str, date | None]] = []
    if source.get("listings"):
        listings = [urljoin(root, u) for u in source["listings"]]
        links += [
            (u, None)
            for u in sources.listing_links(
                fetch, listings, source["item"], source.get("pages", 30)
            )
        ]
    if source.get("sitemap"):
        starts = [
            urljoin(root, s) for s in source.get("sitemaps", [])
        ] or sources.robots_sitemaps(fetch, root)
        for start in starts:
            links += sources.sitemap_urls(fetch, start, source["sitemap"])
    out, read, seen = [], [], set()
    cap = LIMIT or source.get("max_pages_per_run", 300)
    for url, lastmod in links:
        if url in seen or url in pages_read:
            continue
        seen.add(url)
        if lastmod and lastmod < since:
            continue
        if len(read) >= cap:
            break
        out += sources.report_page(fetch, url, hosts, lastmod)
        read.append(url)
    return out, read


def accept(tank: dict, source: dict, candidates: list[sources.Candidate]) -> list[dict]:
    """Candidates that are policy documents, as records."""
    since = date(source.get("since", DEFAULT_SINCE), 1, 1)
    include = re.compile(source["include"], re.I) if source.get("include") else None
    exclude = re.compile(source["exclude"], re.I) if source.get("exclude") else None
    labelled_only = source.get("labelled_only", True) and not SHOW_UNLABELLED
    for c in candidates:
        if not c.date and (month := upload_month(c.url)):
            c.date, c.date_source = month, "upload"
    # A site migration stamps hundreds of files with the same upload date, which
    # then says nothing about when they were published.
    upload_days = Counter(c.date for c in candidates if c.date_source == "upload")
    bulk = {day for day, n in upload_days.items() if n >= 15}
    out = {}
    for c in candidates:
        if c.date_source == "upload" and c.date in bulk:
            c.date, c.date_source = None, ""
        url = normalise_url(c.url)
        text = f"{c.title} {file_title(url)}"
        if include and not include.search(text) or exclude and exclude.search(text):
            continue
        kind = kind_of(c.title, url, tank["name"])
        # A source can say what its unlabelled documents are (`kind: working paper`
        # for a working paper series whose files are named only by their titles).
        if kind == "document" and source.get("kind"):
            kind = source["kind"]
        if kind is None or kind == "document" and labelled_only and not c.kind:
            continue
        kind = c.kind or kind
        # A date written into the title or file name beats an upload date.
        written = date_in(c.title) or date_in(url)
        when = c.date
        source_of_date = c.date_source
        if written and (c.date_source in ("upload", "sitemap", "") or not when):
            when, source_of_date = written, "name"
        if when and when < since:
            continue
        out[url] = {
            "slug": tank["slug"],
            "url": url,
            "title": tidy_title(c.title, url, tank["name"]),
            "kind": kind,
            "date": when.isoformat() if when else None,
            "date_from": source_of_date or None,
            "page": c.page,
        }
    return list(out.values())


def still_wanted(tank: dict, doc: dict) -> bool:
    if not doc["url"].startswith(("https://", "http://")):
        return False
    source = tank.get("source") or {}
    text = f"{doc['title']} {file_title(doc['url'])}"
    if source.get("include") and not re.search(source["include"], text, re.I):
        return False
    if source.get("exclude") and re.search(source["exclude"], text, re.I):
        return False
    kind = kind_of(doc["title"], doc["url"], tank["name"])
    if kind is None:
        return False
    return not (
        kind == "document"
        and doc["kind"] == "document"
        and source.get("labelled_only", True)
    )


def harvest_one(
    tank: dict, recorded: dict
) -> tuple[dict, list[dict], list[str], list[str]]:
    source = tank.get("source")
    if not source:
        return tank, [], [], ["no source configured"]
    fetch = sources.Fetcher(
        browser=source.get("browser", False), delay=source.get("delay", 0.4)
    )
    try:
        pages_read = set(recorded["pages_read"].get(tank["slug"], []))
        candidates, read = find_candidates(tank, source, fetch, pages_read)
        return tank, accept(tank, source, candidates), read, fetch.log
    except Exception as error:  # noqa: BLE001 - one broken site mustn't stop the rest
        return tank, [], [], [*fetch.log, f"{type(error).__name__}: {error}"]
    finally:
        fetch.close()


def report(recorded: dict, tanks: list[dict]) -> None:
    by = Counter(d["slug"] for d in recorded["documents"])
    kinds: dict[str, Counter] = {}
    for d in recorded["documents"]:
        kinds.setdefault(d["slug"], Counter())[d["kind"]] += 1
    for t in tanks:
        k = kinds.get(t["slug"], Counter())
        years = sorted(
            d["date"][:4]
            for d in recorded["documents"]
            if d["slug"] == t["slug"] and d["date"]
        )
        span = f"{years[0]}-{years[-1]}" if years else "no dates"
        detail = ", ".join(f"{n} {kind}" for kind, n in k.most_common())
        print(f"{t['slug']:24}{by.get(t['slug'], 0):5}  {span:10} {detail}")


def main(argv=None) -> int:
    parser = argparse.ArgumentParser(
        description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter
    )
    parser.add_argument("slugs", nargs="*", help="only these organisations")
    parser.add_argument(
        "--report", action="store_true", help="summarise documents.json and stop"
    )
    parser.add_argument(
        "--fresh", action="store_true", help="re-read report pages already read"
    )
    parser.add_argument("--workers", type=int, default=6)
    parser.add_argument(
        "--limit",
        type=int,
        default=0,
        help="read at most this many report pages per organisation",
    )
    parser.add_argument(
        "--unlabelled",
        action="store_true",
        help="with --dry-run: keep and show untyped documents",
    )
    parser.add_argument(
        "--dry-run",
        action="store_true",
        help="print a sample of what was found; save nothing",
    )
    args = parser.parse_args(argv)

    tanks = load_tanks()
    recorded = load_recorded()
    if args.report:
        report(recorded, tanks)
        return 0
    chosen = [t for t in tanks if not args.slugs or t["slug"] in args.slugs]
    if args.fresh:
        for t in chosen:
            recorded["pages_read"].pop(t["slug"], None)

    global LIMIT, SHOW_UNLABELLED
    LIMIT = args.limit
    SHOW_UNLABELLED = args.unlabelled
    problems = 0
    with concurrent.futures.ThreadPoolExecutor(args.workers) as pool:
        for tank, docs, read, log in pool.map(
            lambda t: harvest_one(t, recorded), chosen
        ):
            slug = tank["slug"]
            if args.dry_run:
                print(
                    f"== {slug}: {len(docs)} documents from {len(read)} pages",
                    *log[:3],
                    sep="\n   ",
                )
                shown = (
                    [d for d in docs if d["kind"] == "document"][:12]
                    if SHOW_UNLABELLED
                    else docs[:8]
                )
                for d in shown:
                    print(
                        f"   {d['kind'][:10]:10} {d['date']} {d['title'][:70]} | {d['url'][-50:]}"
                    )
                continue
            # Earlier finds are kept (a page read once isn't read again), but only
            # while they still pass today's rules.
            known = {
                d["url"]: d
                for d in recorded["documents"]
                if d["slug"] == slug and still_wanted(tank, d)
            }
            added = [d for d in docs if d["url"] not in known]
            known.update({d["url"]: {**known.get(d["url"], {}), **d} for d in docs})
            recorded["documents"] = [
                d for d in recorded["documents"] if d["slug"] != slug
            ] + list(known.values())
            recorded["pages_read"][slug] = sorted(
                set(recorded["pages_read"].get(slug, [])) | set(read)
            )
            status = f"{len(docs):4} found, {len(added):4} new"
            if not docs and not known:
                status += "  NOTHING"
                problems += 1
            print(
                f"{slug:24}{status}"
                + (f"  ({len(log)} fetch problems, e.g. {log[0]})" if log else ""),
                flush=True,
            )

    if args.dry_run:
        return 0
    recorded["documents"].sort(
        key=lambda d: (d["slug"], d["date"] or "", d["url"]), reverse=False
    )
    OUTPUT.parent.mkdir(exist_ok=True)
    OUTPUT.write_text(json.dumps(recorded, indent=1, ensure_ascii=False) + "\n")
    print(
        f"\n{len(recorded['documents'])} documents recorded; {problems} organisations with nothing."
    )
    return 0


if __name__ == "__main__":
    sys.exit(main())
