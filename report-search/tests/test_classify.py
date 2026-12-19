"""Rules that sort found files into policy documents and everything else.

Run from report-search/: uv run python -m unittest discover tests
"""

import unittest
from datetime import date

from harvest.classify import date_in, kind_of, parse_iso, tidy_title


class Kinds(unittest.TestCase):
    def test_policy_documents(self):
        cases = {
            "BCA Submission – NSW Inquiry into Data Centres March 2026 WEB": "submission",
            "Letter to the Inquiry into corporate tax avoidance": "submission",
            "BCA response Net Zero Fund": "submission",
            "IPA Working Paper 4.26 – Costs of energy insecurity": "working paper",
            "Gridlock: removing barriers to policy reform": "policy brief",
            "Gridlock-Grattan-Report": "report",
            "AHURI Report 360 Innovative responses to urban transportation": "report",
            "PWDA 2022 Federal Election Platform": "policy brief",
            "Fiscal Sustainability Note": "report",
        }
        for title, kind in cases.items():
            with self.subTest(title=title):
                self.assertEqual(kind_of(title), kind)

    def test_kind_also_read_from_the_file_name(self):
        self.assertEqual(
            kind_of(
                "Gridlock",
                "https://grattan.edu.au/wp-content/uploads/Gridlock-Grattan-Report.pdf",
            ),
            "report",
        )

    def test_not_policy_documents(self):
        for title in [
            "07072026 – Media Release – Unskilled skilled migration",
            "NATSILS 2605 MR Budget response final",
            "Carers Australia Constitution January 2026",
            "Citation Awards Brochure",
            "261006 – Member Update – Australia-First Migration Plan",
            "Presentation slides – CA Policy Forum on Carers and Paid Work",
            "2026 AAUT Program Award Nomination Guidelines",
            "AIPS Signed Audited Accounts 2019",
            "PD Executive and Office Support Officer October 2025",
            "MAV Annual Report 2024-25",
            "Carers-Australia-Summary-Election-Asks-One-Page-Flyer",
        ]:
            with self.subTest(title=title):
                self.assertIsNone(kind_of(title))

    def test_no_clue_either_way(self):
        self.assertEqual(kind_of("Seizing narrative advantage"), "document")

    def test_mr_only_in_capitals(self):
        self.assertEqual(kind_of("Mr Smith's report on tax"), "report")

    def test_the_organisations_own_name_is_ignored(self):
        self.assertEqual(
            kind_of(
                "A letter to our leaders",
                "https://x/sydney-policy-lab---letter.pdf",
                "Sydney Policy Lab",
            ),
            "submission",
        )
        self.assertEqual(
            kind_of(
                "Australia Cares",
                "https://x/sydney-policy-lab/australia_cares.pdf",
                "Sydney Policy Lab",
            ),
            "document",
        )


class Dates(unittest.TestCase):
    def test_dates_written_into_names(self):
        self.assertEqual(
            date_in("BCA-Submission-National-Competition-Policy-20250606-WEB.pdf"),
            date(2025, 6, 6),
        )
        self.assertEqual(date_in("07072026-Media-Release.pdf"), date(2026, 7, 7))
        self.assertEqual(date_in("261006 – Member Update"), date(2026, 10, 6))
        self.assertEqual(
            date_in("Feedback on Gas Market Review March 2026"), date(2026, 3, 1)
        )
        self.assertEqual(
            date_in(
                "https://abundanthousing.org.au/docs/2606-PC_Housing_Supply_Regulation.pdf"
            ),
            date(2026, 6, 1),
        )

    def test_numbers_that_are_not_dates(self):
        self.assertIsNone(date_in("AHURI Report 360"))
        self.assertIsNone(date_in("1210640525 document review"))
        self.assertIsNone(date_in("Report 99999999"))

    def test_iso(self):
        self.assertEqual(parse_iso("2025-06-04T09:12:00+10:00"), date(2025, 6, 4))
        self.assertIsNone(parse_iso("June 2025"))
        self.assertIsNone(parse_iso(None))


class Titles(unittest.TestCase):
    def test_upload_noise_removed(self):
        self.assertEqual(
            tidy_title(
                "BCA Submission &#8211; NSW Inquiry into Data Centres March 2026 WEB"
            ),
            "BCA Submission – NSW Inquiry into Data Centres March 2026",
        )
        self.assertEqual(
            tidy_title("Australia Cares - Creating a society of care (pdf, 1.12MB)"),
            "Australia Cares - Creating a society of care",
        )
        self.assertEqual(
            tidy_title("Melbourne's Missing ‍Middle"), "Melbourne's Missing Middle"
        )

    def test_trailing_organisation_name(self):
        self.assertEqual(
            tidy_title("Race to 80 - Grattan Institute", org="Grattan Institute"),
            "Race to 80",
        )

    def test_falls_back_to_file_name(self):
        self.assertEqual(
            tidy_title("", "https://x.org/docs/Fair-Work_review.pdf"),
            "Fair Work review",
        )


if __name__ == "__main__":
    unittest.main()
