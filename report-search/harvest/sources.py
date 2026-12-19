"""Where each organisation's documents are found.

Three kinds of source, picked per organisation in _data/think_tanks.yml:

- wp_media: a WordPress site's own list of uploaded PDFs, which carries each
  file's title and upload date, plus the date and address of the post it was
  attached to when there is one.
- pages: report pages, found from listing pages or the sitemap, each read for
  its title, publication date and the PDFs it links to.
- Either can run through a real browser (`browser: true`) for sites that build
  pages in JavaScript or turn away plain HTTP clients.

Every source yields Candidate records; nothing is downloaded but HTML and XML.
"""

import json
import os
import re
import time
from dataclasses import dataclass
from datetime import date
from urllib.parse import urljoin, urlparse

import requests
from bs4 import BeautifulSoup

from . import relay

from .classify import clean_text, parse_iso

USER_AGENT = "Mozilla/5.0 (X11; Linux x86_64; rv:128.0) Gecko/20100101 Firefox/128.0"


@dataclass
class Candidate:
    url: str
    title: str
    date: "date | None" = None  # quoted: the field name shadows the type on Python 3.13
    page: str | None = None
    date_source: str = ""
    kind: str | None = None  # when the source itself says what the document is


class Fetcher:
    """HTTP for one organisation: a polite pace, a few retries, and a real
    browser instead when the organisation needs one."""

    def __init__(self, browser: bool = False, delay: float = 0.4, timeout: int = 30):
        self.session = requests.Session()
        self.session.headers.update(
            {"User-Agent": USER_AGENT, "Accept-Language": "en-AU,en;q=0.9"}
        )
        self.delay = delay
        self.timeout = timeout
        self.use_browser = browser
        self._playwright = None
        self._browser = None
        self._last = 0.0
        self.log: list[str] = []

    def _wait(self):
        gap = time.monotonic() - self._last
        if gap < self.delay:
            time.sleep(self.delay - gap)
        self._last = time.monotonic()

    def get(self, url: str, **kwargs) -> requests.Response | None:
        target, extra = relay.route(url)
        if extra:
            kwargs["headers"] = {**kwargs.get("headers", {}), **extra}
        for attempt in range(3):
            self._wait()
            try:
                response = self.session.get(target, timeout=self.timeout, **kwargs)
            except requests.RequestException as error:
                last = f"{type(error).__name__}"
            else:
                if response.status_code < 400:
                    response.url = relay.unroute(response.url)
                    return response
                last = f"HTTP {response.status_code}"
                if response.status_code in (401, 403, 404, 410):
                    break
            time.sleep(2 * (attempt + 1))
        self.log.append(f"{last}: {url}")
        return None

    def html(self, url: str) -> tuple[str, str] | None:
        """(final URL, HTML) of a page, through the browser if this organisation needs it."""
        if self.use_browser:
            return self._browser_html(url)
        response = self.get(url)
        if response is None:
            return None
        # With no charset declared, requests assumes Latin-1; these sites are UTF-8.
        if "charset" not in response.headers.get("content-type", "").lower():
            response.encoding = "utf-8"
        return response.url, response.text

    def _browser_html(self, url: str) -> tuple[str, str] | None:
        if self._browser is None:
            from playwright.sync_api import sync_playwright

            self._playwright = sync_playwright().start()
            self._browser = self._playwright.chromium.launch(headless=True)
            self._context = self._browser.new_context(
                user_agent="Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36"
            )
        self._wait()
        page = self._context.new_page()
        try:
            response = page.goto(
                url, wait_until="domcontentloaded", timeout=self.timeout * 1000
            )
            page.wait_for_timeout(1500)
            if response is None or response.status >= 400:
                self.log.append(
                    f"HTTP {response.status if response else '?'} (browser): {url}"
                )
                return None
            return page.url, page.content()
        except Exception as error:  # noqa: BLE001 - any browser failure just skips the page
            self.log.append(f"{type(error).__name__} (browser): {url}")
            return None
        finally:
            page.close()

    def close(self):
        if self._browser is not None:
            self._browser.close()
            self._playwright.stop()


def host_of(url: str) -> str:
    return urlparse(url).netloc.lower().removeprefix("www.")


def is_pdf_link(url: str) -> bool:
    path = urlparse(url).path.lower()
    return (
        path.endswith(".pdf") or "/pdf/" in path and not path.endswith((".html", "/"))
    )


# ---------- WordPress ----------


def wp_media(fetch: Fetcher, root: str, since: date) -> list[Candidate]:
    """Every PDF in a WordPress media library uploaded since `since`, newest first,
    with the post each was attached to (for its publication date and page)."""
    api = urljoin(root, "/wp-json/wp/v2/")
    items, page = [], 1
    while True:
        response = fetch.get(
            api + "media",
            params={
                "mime_type": "application/pdf",
                "per_page": 100,
                "page": page,
                "after": f"{since.isoformat()}T00:00:00",
                "_fields": "date,title,source_url,post",
            },
        )
        if response is None:
            break
        try:
            batch = response.json()
        except ValueError:
            fetch.log.append(f"Not JSON: {response.url}")
            break
        if not isinstance(batch, list) or not batch:
            break
        items.extend(batch)
        if page >= int(response.headers.get("X-WP-TotalPages", page)):
            break
        page += 1
    parents = _wp_parents(fetch, api, {m["post"] for m in items if m.get("post")})
    out = []
    for m in items:
        parent = parents.get(m.get("post"))
        out.append(
            Candidate(
                url=urljoin(root, m["source_url"]),  # some sites give a path
                title=clean_text(m["title"]["rendered"]),
                date=parse_iso(parent["date"]) if parent else parse_iso(m["date"]),
                page=parent["link"] if parent else None,
                date_source="post" if parent else "upload",
            )
        )
    return out


def _wp_parents(fetch: Fetcher, api: str, ids: set[int]) -> dict[int, dict]:
    """Posts (or pages) by id: {id: {date, link}}."""
    found: dict[int, dict] = {}
    pending = sorted(ids)
    for kind in ("posts", "pages"):
        for i in range(0, len(pending), 100):
            chunk = [p for p in pending[i : i + 100] if p not in found]
            if not chunk:
                continue
            response = fetch.get(
                api + kind,
                params={
                    "include": ",".join(map(str, chunk)),
                    "per_page": 100,
                    "_fields": "id,date,link",
                },
            )
            if response is None:
                continue
            try:
                for post in response.json():
                    found[post["id"]] = post
            except (ValueError, TypeError, KeyError):
                continue
    return found


# ---------- Sitemaps ----------


def sitemap_urls(
    fetch: Fetcher, start: str, include: str, limit: int = 5000
) -> list[tuple[str, date | None]]:
    """(URL, lastmod) for every page in a sitemap (and the sitemaps it lists) whose
    address matches `include`."""
    pattern = re.compile(include, re.I)
    seen, out, queue = set(), [], [start]
    while queue and len(out) < limit:
        url = queue.pop(0)
        if url in seen:
            continue
        seen.add(url)
        response = fetch.get(url)
        if response is None:
            continue
        soup = BeautifulSoup(response.content, "xml")
        for sm in soup.find_all("sitemap"):
            loc = sm.find("loc")
            if loc and loc.text.strip():
                queue.append(loc.text.strip())
        for entry in soup.find_all("url"):
            loc = entry.find("loc")
            if loc and pattern.search(loc.text):
                lastmod = entry.find("lastmod")
                out.append(
                    (loc.text.strip(), parse_iso(lastmod.text) if lastmod else None)
                )
    return out


def robots_sitemaps(fetch: Fetcher, root: str) -> list[str]:
    response = fetch.get(urljoin(root, "/robots.txt"))
    found = (
        re.findall(r"(?im)^\s*sitemap:\s*(\S+)", response.text)
        if response is not None
        else []
    )
    return found or [urljoin(root, "/sitemap.xml")]


# ---------- Listing and report pages ----------


def listing_links(
    fetch: Fetcher, listings: list[str], item: str, pages: int
) -> list[str]:
    """Report page addresses found on listing pages. A listing containing "{page}"
    is followed for page 1, 2, ... until a page adds nothing new or `pages` is reached."""
    pattern = re.compile(item, re.I)
    found: list[str] = []
    for listing in listings:
        numbers = range(1, pages + 1) if "{page}" in listing else [None]
        for n in numbers:
            url = listing.replace("{page}", str(n)) if n is not None else listing
            got = fetch.html(url)
            if got is None:
                break
            final, text = got
            before = len(found)
            for a in BeautifulSoup(text, "html.parser").find_all("a", href=True):
                link = urljoin(final, a["href"]).split("#")[0]
                if pattern.search(link) and link not in found:
                    found.append(link)
            if n is not None and len(found) == before:
                break
    return found


META_DATES = [
    ("meta", {"property": "article:published_time"}),
    ("meta", {"name": "citation_publication_date"}),
    ("meta", {"name": "dc.date"}),
    ("meta", {"name": "DC.date.issued"}),
    ("meta", {"itemprop": "datePublished"}),
    ("meta", {"name": "date"}),
]


def page_date(soup: BeautifulSoup) -> date | None:
    """The publication date a page declares about itself."""
    for tag, attrs in META_DATES:
        el = soup.find(tag, attrs=attrs)
        if el and (when := parse_iso(el.get("content"))):
            return when
    for script in soup.find_all("script", type="application/ld+json"):
        try:
            data = json.loads(script.string or "")
        except ValueError:
            continue
        for node in data if isinstance(data, list) else data.get("@graph", [data]):
            if isinstance(node, dict) and (
                when := parse_iso(node.get("datePublished"))
            ):
                return when
    el = soup.find("time", datetime=True)
    return parse_iso(el["datetime"]) if el else None


def page_title(soup: BeautifulSoup) -> str:
    og = soup.find("meta", property="og:title")
    if og and og.get("content"):
        return clean_text(og["content"])
    h1 = soup.find("h1")
    if h1:
        return clean_text(h1.get_text(" "))
    return clean_text(soup.title.get_text()) if soup.title else ""


def report_page(
    fetch: Fetcher, url: str, pdf_hosts: set[str], fallback: date | None = None
) -> list[Candidate]:
    """The PDFs a report page links to, titled and dated from the page."""
    got = fetch.html(url)
    if got is None:
        return []
    final, text = got
    soup = BeautifulSoup(text, "html.parser")
    title = page_title(soup)
    when = page_date(soup)
    out, seen = [], set()
    for a in soup.find_all("a", href=True):
        link = urljoin(final, a["href"]).split("#")[0]
        if (
            link in seen
            or not is_pdf_link(link)
            or not any(host_of(link).endswith(h) for h in pdf_hosts)
        ):
            continue
        seen.add(link)
        label = clean_text(a.get_text(" "))
        out.append(
            Candidate(
                url=link,
                title=label
                if len(label) > 20
                and not re.match(r"(?i)(download|read|view|pdf)\b", label)
                else "",
                date=when or fallback,
                page=final,
                date_source="page" if when else ("sitemap" if fallback else ""),
            )
        )
    # One PDF on the page: it is the report, so it takes the page's title.
    if len(out) == 1 or (out and not any(c.title for c in out)):
        out[0].title = out[0].title or title
    for c in out:
        c.title = c.title or ""
    return out


GENERIC_LABEL = re.compile(
    r"(?i)^(?:download|read|view|open|click|here|pdf|more|full|the)\b|^.{0,12}$"
)


def pdf_label(a) -> str:
    """What a PDF link is called: its text, else its title attribute, else the
    nearest heading or text before it (for "Download" buttons)."""
    for text in (a.get_text(" "), a.get("title", ""), a.get("aria-label", "")):
        text = clean_text(text)
        if text and not GENERIC_LABEL.search(text):
            return text
    node = a
    for _ in range(4):
        node = node.parent
        if node is None:
            break
        heading = node.find(["h1", "h2", "h3", "h4", "h5", "strong"])
        if heading and not GENERIC_LABEL.search(clean_text(heading.get_text(" "))):
            return clean_text(heading.get_text(" "))
        text = clean_text(node.get_text(" "))
        if 20 < len(text) < 200 and not GENERIC_LABEL.search(text):
            return text
    return ""


def listed_pdfs(
    fetch: Fetcher, listings: list[str], pdf_hosts: set[str], pages: int = 30
) -> list[Candidate]:
    """PDFs linked straight from listing pages, named by their links."""
    out: dict[str, Candidate] = {}
    for listing in listings:
        numbers = range(1, pages + 1) if "{page}" in listing else [None]
        for n in numbers:
            url = listing.replace("{page}", str(n)) if n is not None else listing
            got = fetch.html(url)
            if got is None:
                break
            final, text = got
            before = len(out)
            for a in BeautifulSoup(text, "html.parser").find_all("a", href=True):
                link = urljoin(final, a["href"]).split("#")[0]
                if (
                    link in out
                    or not is_pdf_link(link)
                    or not any(host_of(link).endswith(h) for h in pdf_hosts)
                ):
                    continue
                out[link] = Candidate(url=link, title=pdf_label(a), page=final)
            if n is not None and len(out) == before:
                break
    return list(out.values())
