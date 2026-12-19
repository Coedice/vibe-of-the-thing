"""The content filter that decides whether a document is a report, and the
small helpers of the extraction stage.

Run from report-search/: uv run python -m unittest discover tests
"""

import unittest
from datetime import date

from harvest.extract import assess, needs_fetch, pdf_date, verdict_of

PROSE = (
    "Australia's housing has become steadily less affordable over the past three "
    "decades, and the main reason is that we have not built enough homes where "
    "people want to live, close to jobs, transport and services.\n"
)


def prose_pages(n_pages: int, lines_per_page: int = 12) -> list[str]:
    return [PROSE * lines_per_page for _ in range(n_pages)]


class ContentFilter(unittest.TestCase):
    def test_a_report_is_accepted(self):
        verdict = assess(prose_pages(4))
        self.assertTrue(verdict.accepted, verdict.reason)

    def test_single_page(self):
        verdict = assess(prose_pages(1, 40))
        self.assertFalse(verdict.accepted)
        self.assertEqual(verdict.reason, "single page")

    def test_scanned_document_has_no_text(self):
        verdict = assess(["", " \n", "", ""])
        self.assertFalse(verdict.accepted)
        self.assertIn("too little text", verdict.reason)

    def test_short_document(self):
        self.assertFalse(assess(prose_pages(2, 3)).accepted)  # ~200 words

    def test_a_table(self):
        rows = "".join(
            f"{year}\n{1000 + year}\n{2.5 + year / 1000:.1f}%\nNSW\n"
            for year in range(1900, 2100)
        )
        verdict = assess([rows, rows])
        self.assertFalse(verdict.accepted)
        self.assertEqual(verdict.reason, "mostly tables or slides")

    def test_a_form(self):
        form = (
            "".join(
                f"Field {i}: ______________________ ☐ Yes ☐ No\n" for i in range(60)
            )
            + PROSE * 4
        )
        verdict = assess([form, form])
        self.assertFalse(verdict.accepted)
        self.assertEqual(verdict.reason, "a form")

    def test_failed_download_is_rejected_with_its_error(self):
        verdict = verdict_of({"url": "x", "error": "HTTP 404", "fetched": "2026-12-01"})
        self.assertFalse(verdict.accepted)
        self.assertEqual(verdict.reason, "download failed: HTTP 404")


class Helpers(unittest.TestCase):
    def test_errors_are_retried_after_30_days(self):
        today = date(2026, 12, 20)
        self.assertTrue(needs_fetch(None, today))
        self.assertFalse(needs_fetch({"pages": [], "fetched": "2020-01-01"}, today))
        self.assertFalse(
            needs_fetch({"error": "HTTP 404", "fetched": "2026-12-01"}, today)
        )
        self.assertTrue(
            needs_fetch({"error": "HTTP 404", "fetched": "2026-11-20"}, today)
        )

    def test_pdf_date(self):
        self.assertEqual(
            pdf_date({"creationDate": "D:20230512093000+10'00'"}), "2023-05-12"
        )
        self.assertIsNone(pdf_date({"creationDate": ""}))
        self.assertIsNone(pdf_date(None))
        self.assertIsNone(pdf_date({"creationDate": "D:20231345"}))


class TransientErrors(unittest.TestCase):
    def test_retried_next_run(self):
        from harvest.extract import needs_fetch

        today = date(2026, 12, 20)
        for error in ["HTTP 429", "HTTP 503", "ReadTimeout", "ConnectionError"]:
            with self.subTest(error=error):
                self.assertTrue(
                    needs_fetch({"error": error, "fetched": "2026-12-19"}, today)
                )
        self.assertFalse(
            needs_fetch({"error": "HTTP 404", "fetched": "2026-12-19"}, today)
        )


class CarryForward(unittest.TestCase):
    def test_unreadable_documents_keep_last_runs_record(self):
        from unittest import mock

        from harvest import extract

        tanks = [{"slug": "x", "name": "X Institute"}]
        docs = [
            {
                "slug": "x",
                "url": "https://x.org/a.pdf",
                "title": "A renamed",
                "kind": "report",
                "date": None,
                "page": None,
            },
            {
                "slug": "x",
                "url": "https://x.org/b.pdf",
                "title": "B",
                "kind": "report",
                "date": None,
                "page": None,
            },
            {
                "slug": "x",
                "url": "https://x.org/c.pdf",
                "title": "C",
                "kind": "report",
                "date": None,
                "page": None,
            },
        ]
        previous = {
            "https://x.org/a.pdf": {
                "slug": "x",
                "source_url": "https://x.org/a.pdf",
                "title": "A",
                "date": "2025-01-01",
                "recommendations": [{"text": "Do it."}],
            },
        }
        cache = {
            "https://x.org/a.pdf": {"error": "HTTP 403"},
            "https://x.org/b.pdf": {"error": "HTTP 403"},
        }
        with mock.patch.object(extract, "read_cache", side_effect=cache.get):
            reports, stats = extract.build(docs, tanks, previous)
        self.assertEqual([r["source_url"] for r in reports], ["https://x.org/a.pdf"])
        self.assertEqual(
            reports[0]["title"], "A renamed"
        )  # today's title, last run's findings
        self.assertEqual(reports[0]["date"], "2025-01-01")
        self.assertEqual(reports[0]["recommendations"], [{"text": "Do it."}])
        self.assertEqual(stats["x"]["kept"], 1)


if __name__ == "__main__":
    unittest.main()
