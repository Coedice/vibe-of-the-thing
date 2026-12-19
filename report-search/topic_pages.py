"""Who wants what: one page per topic, listing which organisations recommend what.

Called by build_pages.py after `jekyll build`. Every recommendation is tagged
with up to SENTENCE_LIMIT topics by the keyword lists in topics.yml (see
harvest/topics.py): no AI, and each listed recommendation says which words
tagged it. Writes into the built site:

  report-search/topics/index.html       every topic, with counts
  report-search/topics/<topic-id>.html  organisations and their recommendations
  report-search/topics/topics.json      names and counts, for Report Search's
                                        Topic filter labels and topic chips

The pages take the site's header, nav and footer from report-search/topic-shell.html,
a Jekyll page rendered through the default layout that exists only to be
copied here; it is deleted from the build output once used. Unlike the
per-report pages these are meant to be found, so they're indexable and added
to the sitemap.
"""

import html
import json
import re
from pathlib import Path
from urllib.parse import urlencode

from harvest.topics import SENTENCE_LIMIT, explain, tag

OUT_DIR = "report-search/topics"
SHELL = "report-search/topic-shell.html"
SHELL_SLOT = '<div id="topic-shell-content"></div>'
SITE_NAME = "Vibe of the Thing"
SHOWN = 8  # recommendations shown per organisation before "show more"
MONTHS = "Jan Feb Mar Apr May Jun Jul Aug Sep Oct Nov Dec".split()


def e(text) -> str:
    return html.escape(str(text), quote=True)


# ---------- Tagging and grouping (pure; tested in tests/test_topic_pages.py) ----------


def tag_recommendations(
    reports: list[dict], topics, limit: int = SENTENCE_LIMIT
) -> None:
    """Give each recommendation `topics` (best first) and `why` (topic id -> matched
    words), and add the topics its recommendations have to the report's own."""
    for report in reports:
        found = list(report.get("topics") or [])
        for rec in report["recommendations"]:
            ids = tag(rec["text"], topics)[:limit]
            rec["topics"] = ids
            rec["why"] = {t: explain(rec["text"], topics, t) for t in ids}
            found += [t for t in ids if t not in found]
        report["topics"] = found


def topic_entries(reports: list[dict], topic_id: str) -> list[dict]:
    """Every recommendation tagged with the topic, flattened with its report's details."""
    out = []
    for report in reports:
        for rec in report["recommendations"]:
            if topic_id in rec.get("topics", []):
                out.append(
                    {
                        "org": report["org"],
                        "title": report["title"],
                        "date": report["date"],
                        "source_url": report["source_url"],
                        "text": rec["text"],
                        "page": rec.get("page"),
                        "n": rec["n"],
                        "why": rec.get("why", {}).get(topic_id, []),
                    }
                )
    return out


def newest_first(entries: list[dict]) -> list[dict]:
    """Newest first, undated last; ties keep their order (report, then position in it)."""
    return sorted(entries, key=lambda x: x["date"] or "", reverse=True)


def group_by_org(entries: list[dict]) -> list[dict]:
    """Organisations with the most recommendations first, then the most recent, then A to Z."""
    by_org: dict[str, list[dict]] = {}
    for entry in entries:
        by_org.setdefault(entry["org"] or "Unknown organisation", []).append(entry)
    groups = []
    for org, items in by_org.items():
        items = newest_first(items)
        groups.append(
            {
                "org": org,
                "entries": items,
                "count": len(items),
                "latest": items[0]["date"],
            }
        )
    groups.sort(key=lambda g: g["org"].casefold())
    groups.sort(key=lambda g: (g["count"], g["latest"] or ""), reverse=True)
    return groups


def topic_stats(groups: list[dict]) -> dict:
    dates = [g["latest"] for g in groups if g["latest"]]
    return {
        "recommendations": sum(g["count"] for g in groups),
        "organisations": len(groups),
        "latest": max(dates) if dates else None,
    }


def source_link(url: str, page) -> str:
    """The report's URL, opened at the page when the recommendation's page is known."""
    if not re.match(r"https?://", url or "", re.IGNORECASE):
        return ""
    return f"{url.split('#')[0]}#page={int(page)}" if page else url


def search_url(topic_id: str, org: str | None = None) -> str:
    params = {"topic": topic_id}
    if org:
        params["org"] = org
    return "/report-search/?" + urlencode(params)


def format_date(iso: str | None) -> str:
    """ "2024-06-14" -> "14 Jun 2024"; "2024-06-01" -> "Jun 2024", as Report Search shows them."""
    match = re.match(r"(\d{4})-(\d{2})-(\d{2})", iso or "")
    if not match:
        return ""
    y, m, d = match.groups()
    if not 1 <= int(m) <= 12:
        return y
    return (
        f"{MONTHS[int(m) - 1]} {y}"
        if d == "01"
        else f"{int(d)} {MONTHS[int(m) - 1]} {y}"
    )


def plural(n: int, one: str, many: str) -> str:
    return f"{n:,} {one if n == 1 else many}"


def slug(text: str) -> str:
    return re.sub(r"[^a-z0-9]+", "-", text.lower()).strip("-") or "org"


# ---------- Rendering ----------


def stats_line(stats: dict) -> str:
    if not stats["recommendations"]:
        return "No recommendations tagged yet."
    line = (
        f"{plural(stats['recommendations'], 'recommendation', 'recommendations')} from "
        f"{plural(stats['organisations'], 'organisation', 'organisations')}"
    )
    if stats["latest"]:
        line += f", latest {format_date(stats['latest'])}"
    return line + "."


def rec_html(entry: dict) -> str:
    link = source_link(entry["source_url"], entry["page"])
    title = e(entry["title"])
    source = f'<a href="{e(link)}" rel="noopener">{title}</a>' if link else title
    if entry["page"]:
        source += f", page {int(entry['page'])}"
    if entry["date"]:
        source += f', <time datetime="{e(entry["date"])}">{e(format_date(entry["date"]))}</time>'
    why = (
        f'<p class="rec-why">Tagged because: {e(", ".join(entry["why"]))}</p>'
        if entry["why"]
        else ""
    )
    return f'<li><p class="rec-text">{e(entry["text"])}</p><p class="rec-source">{source}</p>{why}</li>'


def org_html(topic, group: dict) -> str:
    items = group["entries"]
    facts = plural(group["count"], "recommendation", "recommendations")
    if group["latest"]:
        facts += f", latest {format_date(group['latest'])}"
    parts = [
        f'<section class="org-group" id="{e(slug(group["org"]))}">',
        f'<header class="org-head"><h2>{e(group["org"])}</h2><p>{e(facts)}</p></header>',
        f'<ol class="topic-recs">{"".join(rec_html(x) for x in items[:SHOWN])}</ol>',
    ]
    rest = items[SHOWN:]
    if rest:
        parts.append(
            f'<details class="more-recs"><summary>Show {plural(len(rest), "more", "more")}</summary>'
            f'<ol class="topic-recs" start="{SHOWN + 1}">{"".join(rec_html(x) for x in rest)}</ol></details>'
        )
    parts.append(
        f'<p class="org-search"><a href="{e(search_url(topic.id, group["org"]))}">'
        f"{e(group['org'])} reports on {e(topic.name)} in Report Search</a></p></section>"
    )
    return "".join(parts)


def topic_body(topic, groups: list[dict]) -> str:
    stats = topic_stats(groups)
    out = [
        '<div class="page topic-view">',
        '<div class="crumbs" role="navigation" aria-label="Breadcrumb"><a href="/report-search/">Report Search</a>'
        f' <span aria-hidden="true">/</span> <a href="/report-search/topics/">Topics</a>'
        f' <span aria-hidden="true">/</span> <span aria-current="page">{e(topic.name)}</span></div>',
        '<header class="hero topic-hero">',
        f"<h1>{e(topic.name)}: who wants what</h1>",
        f"<p>{e(topic.description)}</p>" if topic.description else "",
        f'<p class="topic-stats">{e(stats_line(stats))}</p>',
        '<div class="hero-actions">'
        f'<a class="button button-primary" href="{e(search_url(topic.id))}">Search {e(topic.name)} reports</a>'
        '<a class="button button-secondary" href="/report-search/topics/">All topics</a></div>',
        '<p class="topic-note">Recommendations are sorted into topics by lists of keywords, not by AI.'
        " Each one shows the words that put it here, so some will be loose fits.</p>",
        "</header>",
    ]
    if groups:
        chips = "".join(
            f'<li><a href="#{e(slug(g["org"]))}">{e(g["org"])} <span class="count">{g["count"]:,}</span></a></li>'
            for g in groups
        )
        out.append(
            f'<details class="org-index"><summary>Jump to an organisation ({len(groups):,})</summary>'
            f'<ul class="chip-list">{chips}</ul></details>'
        )
        out += [org_html(topic, g) for g in groups]
    else:
        out.append(
            '<p class="empty-state">No recommendations are tagged with this topic yet.</p>'
        )
    out.append("</div>")
    return "".join(out)


def index_body(rows: list[tuple]) -> str:
    """rows: (topic, stats), in the order to show them."""
    cards = []
    for topic, stats in rows:
        cards.append(
            f'<li><a class="topic-card" href="/report-search/topics/{e(topic.id)}.html">'
            f"<h2>{e(topic.name)}</h2>"
            f"<p>{e(topic.description)}</p>"
            f'<p class="topic-stats">{e(stats_line(stats))}</p></a></li>'
        )
    return (
        '<div class="page topic-view">'
        '<div class="crumbs" role="navigation" aria-label="Breadcrumb"><a href="/report-search/">Report Search</a>'
        ' <span aria-hidden="true">/</span> <span aria-current="page">Topics</span></div>'
        '<header class="hero topic-hero"><h1>Who wants what, by topic</h1>'
        "<p>Pick a policy area to see which organisations are asking for what, drawn from the"
        " recommendations in their reports and submissions.</p>"
        '<p class="topic-note">Recommendations are sorted into topics by lists of keywords, not by AI,'
        " and each page shows the words behind every match.</p></header>"
        f'<ul class="topic-grid">{"".join(cards)}</ul></div>'
    )


FALLBACK_SHELL = (
    '<!DOCTYPE html>\n<html lang="en"><head><meta charset="utf-8">'
    '<meta name="viewport" content="width=device-width, initial-scale=1">'
    "<title>Topics</title>"
    '<link rel="stylesheet" href="/assets/css/main.css">'
    '<link rel="stylesheet" href="/assets/css/report-search.css">'
    f'</head><body><main class="page-content">{SHELL_SLOT}</main></body></html>\n'
)


def fill_shell(shell: str, title: str, description: str, body: str) -> str:
    page = re.sub(
        r"<title>.*?</title>",
        lambda _: f"<title>{e(title)}</title>",
        shell,
        count=1,
        flags=re.S,
    )
    page = page.replace(
        "</head>", f'<meta name="description" content="{e(description)}"></head>', 1
    )
    return page.replace(SHELL_SLOT, body, 1)


def add_to_sitemap(site: Path, paths: list[str]) -> None:
    """Add the topic pages to jekyll-sitemap's sitemap.xml, on the same host as Report Search."""
    sitemap = site / "sitemap.xml"
    if not sitemap.exists():
        return
    text = sitemap.read_text()
    match = re.search(r"<loc>(.*?)/report-search/</loc>", text)
    if not match:
        return
    base = match.group(1)
    entries = "".join(f"<url>\n<loc>{e(base + '/' + p)}</loc>\n</url>\n" for p in paths)
    sitemap.write_text(text.replace("</urlset>", entries + "</urlset>", 1))


def write_topic_pages(site: str | Path, reports: list[dict], topics) -> None:
    """Write the topic pages; reports must already be tagged."""
    site = Path(site)
    out = site / OUT_DIR
    out.mkdir(parents=True, exist_ok=True)
    shell_file = site / SHELL
    shell = shell_file.read_text() if shell_file.exists() else FALLBACK_SHELL
    if SHELL_SLOT not in shell:
        shell = FALLBACK_SHELL

    rows = []
    for topic in topics:
        groups = group_by_org(topic_entries(reports, topic.id))
        stats = topic_stats(groups)
        rows.append((topic, stats))
        description = f"Which organisations are recommending what on {topic.name.lower()}: {stats_line(stats)}"
        (out / f"{topic.id}.html").write_text(
            fill_shell(
                shell,
                f"{topic.name}: who wants what | {SITE_NAME}",
                description,
                topic_body(topic, groups),
            )
        )
    rows.sort(
        key=lambda r: -r[1]["recommendations"]
    )  # stable: topics.yml order on ties
    (out / "index.html").write_text(
        fill_shell(
            shell,
            f"Who wants what, by topic | {SITE_NAME}",
            "Which organisations are asking for what, topic by topic, from think tank and advocacy reports.",
            index_body(rows),
        )
    )
    (out / "topics.json").write_text(
        json.dumps(
            [
                {"id": t.id, "name": t.name, "recommendations": s["recommendations"]}
                for t, s in rows
            ],
            separators=(",", ":"),
        )
    )
    if shell_file.exists():
        shell_file.unlink()
    add_to_sitemap(
        site,
        ["report-search/topics/"]
        + [f"report-search/topics/{t.id}.html" for t in topics],
    )
