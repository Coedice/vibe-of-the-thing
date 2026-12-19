"""Organisations whose sites run iMIS with Causeis' "Smart Library" (AMA, ACCI).

The library pages load their records from the site's own query API, which only
answers requests carrying the page's anti-forgery token, so this runs in a
browser: open the library, take the token from the page's first API call, then
ask the API for every submission, report and position statement, and for each
one's file.
"""

import time
from urllib.parse import quote

from ..classify import parse_iso
from ..sources import Candidate

QUERY = (
    "/api/query?queryname=$/Causeis/Smart%20Suite/Smart%20Library/Website%20Queries/"
)
LIST = (
    QUERY
    + "Search%20Page/Smart%20Library%20API%20-%20All%20Resources&CategoryOrdinal={category}&SubCategoryOrdinal={sub}&Topics=%22%22&LibraryOrdinal={library}&limit=500"
)
FILES = (
    QUERY
    + "View%20Page/Smart%20Library%20API%20-%20Resource%20Documents&Ordinal={ordinal}"
)

FETCH = """async ([url, token]) => {
  const r = await fetch(url, {headers: {RequestVerificationToken: token, Accept: "application/json",
                                        "Content-Type": "application/json"}});
  return r.ok ? (await r.json()).Items.$values : null;
}"""


def candidates(fetch, source) -> list[Candidate]:
    """`source` gives the site `root`, its `library` page, and `collections`:
    [{category, sub (optional), kind}] naming the library's categories to read."""
    from playwright.sync_api import sync_playwright

    root = source["root"].rstrip("/")
    library = quote(source.get("library_ordinals", '"1","0"'))

    out = []
    with sync_playwright() as p:
        browser = p.chromium.launch(headless=True)
        page = browser.new_page()
        token = {}
        page.on(
            "request",
            lambda r: (
                token.setdefault("value", r.headers.get("requestverificationtoken"))
                if "/api/query" in r.url
                else None
            ),
        )
        page.goto(root + source["library"], wait_until="networkidle", timeout=60000)
        if not token.get("value"):
            fetch.log.append("no API token on the library page")
            return []
        for wanted in source["collections"]:
            url = LIST.format(
                category=wanted["category"], sub=wanted.get("sub", ""), library=library
            )
            records = page.evaluate(FETCH, [url, token["value"]]) or []
            for record in records:
                ordinals = str(record.get("AttachmentOrdinals") or "").split(",")
                if not ordinals or not ordinals[0].strip().isdigit():
                    continue
                time.sleep(fetch.delay)
                files = (
                    page.evaluate(
                        FETCH,
                        [FILES.format(ordinal=ordinals[0].strip()), token["value"]],
                    )
                    or []
                )
                pdfs = [
                    f for f in files if str(f.get("Name", "")).lower().endswith(".pdf")
                ]
                if not pdfs:
                    continue
                out.append(
                    Candidate(
                        url=f"{root}{source.get('files', '/Common/Uploaded%20files/')}{quote(pdfs[0]['Path'])}",
                        title=str(record.get("Title", "")),
                        date=parse_iso(record.get("ResourceDate")),
                        page=f"{root}{source.get('item_page', '/resource?resource=')}{record.get('Ordinal')}",
                        date_source="page",
                        kind=wanted["kind"],
                    )
                )
        browser.close()
    return out
