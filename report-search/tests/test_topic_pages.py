"""Grouping and sorting for the "who wants what" topic pages (topic_pages.py).

Run from report-search/: uv run python -m unittest discover tests
"""

import tempfile
import unittest
from pathlib import Path

from harvest.topics import load_topics
from topic_pages import (
    fill_shell,
    format_date,
    group_by_org,
    newest_first,
    search_url,
    source_link,
    tag_recommendations,
    topic_entries,
    topic_stats,
    write_topic_pages,
)

TOPICS = load_topics()


def entry(org, date, text="x"):
    return {"org": org, "date": date, "text": text}


def report(org, date, *texts, url="https://example.org/a.pdf"):
    return {
        "org": org,
        "title": f"{org} report",
        "date": date,
        "source_url": url,
        "topics": [],
        "recommendations": [
            {"n": i, "text": t, "page": None} for i, t in enumerate(texts, 1)
        ],
    }


class Sorting(unittest.TestCase):
    def test_newest_first_with_undated_last_and_ties_kept(self):
        items = [
            entry("A", None, "u"),
            entry("A", "2023-01-01", "a"),
            entry("A", "2024-05-01", "b"),
            entry("A", "2023-01-01", "c"),
        ]
        self.assertEqual([x["text"] for x in newest_first(items)], ["b", "a", "c", "u"])

    def test_orgs_by_count_then_latest_then_name(self):
        items = [
            entry("Small", "2025-01-01"),
            entry("Big", "2020-01-01"),
            entry("Big", "2019-01-01"),
            entry("Older", "2018-01-01"),
            entry("Beta", None),
            entry("Alpha", None),
        ]
        groups = group_by_org(items)
        self.assertEqual(
            [g["org"] for g in groups], ["Big", "Small", "Older", "Alpha", "Beta"]
        )
        self.assertEqual(groups[0]["count"], 2)
        self.assertEqual(groups[0]["latest"], "2020-01-01")
        self.assertIsNone(groups[-1]["latest"])

    def test_stats(self):
        groups = group_by_org(
            [entry("A", "2021-03-01"), entry("B", "2024-02-01"), entry("B", None)]
        )
        self.assertEqual(
            topic_stats(groups),
            {"recommendations": 3, "organisations": 2, "latest": "2024-02-01"},
        )
        self.assertEqual(
            topic_stats([]), {"recommendations": 0, "organisations": 0, "latest": None}
        )


class Tagging(unittest.TestCase):
    def test_recommendations_get_topics_and_reasons(self):
        reports = [
            report(
                "Grattan",
                "2024-01-01",
                "Abolish negative gearing and raise social housing supply.",
                "Thank the committee for the opportunity.",
            ),
        ]
        tag_recommendations(reports, TOPICS)
        first, second = reports[0]["recommendations"]
        self.assertIn("housing", first["topics"])
        self.assertLessEqual(len(first["topics"]), 3)
        self.assertIn("negative gearing", [w.lower() for w in first["why"]["housing"]])
        self.assertEqual(second["topics"], [])
        self.assertIn("housing", reports[0]["topics"])

        entries = topic_entries(reports, "housing")
        self.assertEqual(len(entries), 1)
        self.assertEqual(entries[0]["org"], "Grattan")
        self.assertEqual(entries[0]["title"], "Grattan report")


class Links(unittest.TestCase):
    def test_source_link_opens_at_the_page(self):
        self.assertEqual(
            source_link("https://x.org/a.pdf#foo", 12), "https://x.org/a.pdf#page=12"
        )
        self.assertEqual(
            source_link("https://x.org/a.pdf", None), "https://x.org/a.pdf"
        )
        self.assertEqual(source_link("javascript:alert(1)", 3), "")

    def test_search_url(self):
        self.assertEqual(search_url("housing"), "/report-search/?topic=housing")
        self.assertEqual(
            search_url("housing", "Grattan Institute"),
            "/report-search/?topic=housing&org=Grattan+Institute",
        )

    def test_dates(self):
        self.assertEqual(format_date("2024-06-01"), "Jun 2024")
        self.assertEqual(format_date("2024-06-14"), "14 Jun 2024")
        self.assertEqual(format_date(None), "")


class Pages(unittest.TestCase):
    def test_shell_gets_title_description_and_body(self):
        shell = '<html><head><title>Vibe of the Thing | Topics</title></head><body><div id="topic-shell-content"></div></body></html>'
        page = fill_shell(shell, "Housing: who wants what | Vibe", "A & B", "<p>hi</p>")
        self.assertIn("<title>Housing: who wants what | Vibe</title>", page)
        self.assertIn('content="A &amp; B"', page)
        self.assertIn("<p>hi</p>", page)

    def test_writes_index_topic_pages_and_json(self):
        reports = [report("Grattan", "2024-01-01", "Abolish negative gearing.")]
        tag_recommendations(reports, TOPICS)
        with tempfile.TemporaryDirectory() as site:
            write_topic_pages(site, reports, TOPICS)
            out = Path(site) / "report-search" / "topics"
            housing = (out / "housing.html").read_text()
            self.assertIn(
                "<title>Housing: who wants what | Vibe of the Thing</title>", housing
            )
            self.assertNotIn("noindex", housing)
            self.assertIn("Tagged because: negative gearing", housing)
            index = (out / "index.html").read_text()
            # busiest topic first
            self.assertLess(index.index("housing.html"), index.index("gambling.html"))
            self.assertIn(
                "1 recommendation from 1 organisation, latest Jan 2024.", index
            )
            self.assertTrue((out / "topics.json").exists())
            self.assertEqual(len(list(out.glob("*.html"))), len(TOPICS) + 1)


if __name__ == "__main__":
    unittest.main()
