import unittest

from build_pages import report_date


class ReportDates(unittest.TestCase):
    def test_not_after_the_upload_month(self):
        url = "https://x.org/wp-content/uploads/2010/08/Corruption-Our-Policy.pdf"
        # A sitemap's last-modified six years on gives way to the upload month
        self.assertEqual(report_date("2016-04-15", "Corruption Our Policy", url), "2010-08-01")
        self.assertEqual(report_date("2010-08-20", "Corruption Our Policy", url), "2010-08-20")

    def test_date_in_the_name_read_within_the_upload_month(self):
        url = "https://x.org/wp-content/uploads/2025/01/2024-National-AOD-Data-Report_270125.pdf"
        self.assertEqual(report_date(None, "2024 National AOD Data Report 270125", url), "2025-01-27")
        self.assertEqual(report_date("2027-01-25", "2024 National AOD Data Report 270125", url), "2025-01-27")

    def test_future_target_years_are_not_dates(self):
        self.assertIsNone(report_date(None, "Australia 2035 March 2035", "https://x.org/a.pdf"))
