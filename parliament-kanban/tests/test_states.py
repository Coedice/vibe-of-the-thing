"""Parsers for the State and Territory boards, on fixtures shaped like each
parliament's real pages. Run from parliament-kanban/:
uv run python -m unittest discover -s tests -t .
"""

import unittest

from states import act, sa, tas, vic, wa
from states.common import (
    Bill,
    government_if_minister,
    initials,
    parse_date,
    relay_route,
)


class Common(unittest.TestCase):
    def test_dates(self):
        for text, iso in [
            ("21/10/26", "2026-10-21"),
            ("21/10/2026", "2026-10-21"),
            ("06-05-26", "2026-05-06"),
            ("17 Nov 2026", "2026-11-17"),
            ("2026-10-01T13:21:37+10:00", "2026-10-01"),
            ("21/10/26 Hansard", "2026-10-21"),
        ]:
            with self.subTest(text=text):
                self.assertEqual(parse_date(text), iso)
        for text in ["", None, "Hansard", "31/02/26", "&nbsp;"]:
            self.assertIsNone(parse_date(text))

    def test_relay_only_for_blocked_parliaments_with_a_token(self):
        url, headers = relay_route(
            "https://www.parliament.wa.gov.au/Parliament/Bills.nsf/screenBillsProgress?x=1",
            "t",
        )
        self.assertEqual(
            url,
            "https://130.162.198.184/vott/relay/wa/Parliament/Bills.nsf/screenBillsProgress?x=1",
        )
        self.assertEqual(headers, {"X-Relay-Token": "t"})
        self.assertEqual(
            relay_route("https://www.legislation.sa.gov.au/x", "t"),
            ("https://www.legislation.sa.gov.au/x", {}),
        )
        self.assertEqual(
            relay_route("https://www.parliament.tas.gov.au/bills", ""),
            ("https://www.parliament.tas.gov.au/bills", {}),
        )

    def test_columns(self):
        self.assertEqual(Bill("a", "A", "u").column, "pending")
        self.assertEqual(Bill("a", "A", "u", passed_origin=True).column, "pending")
        self.assertEqual(
            Bill("a", "A", "u", passed_origin=True, passed_other=True).column, "passed"
        )
        self.assertEqual(Bill("a", "A", "u", assent="2026-01-01").column, "passed")
        self.assertEqual(
            Bill("a", "A", "u", failed=True, passed_origin=True).column, "failed"
        )

    def test_initials(self):
        self.assertEqual(initials("Hon Robert Simms MLC"), "RS")
        self.assertEqual(initials("Mr Steel (Treasurer)"), "S")
        self.assertEqual(initials("Peter George MP"), "PG")
        self.assertEqual(initials("Dr Paterson (Minister for Health)"), "P")
        self.assertIsNone(
            initials("Minister for Justice, Corrections and Rehabilitation")
        )
        self.assertIsNone(initials("the Treasurer"))
        self.assertIsNone(initials(None))

    def test_government_only_when_a_minister(self):
        self.assertEqual(
            government_if_minister(
                "Minister for Justice, Corrections and Rehabilitation"
            ),
            "Government",
        )
        self.assertEqual(government_if_minister("the Treasurer"), "Government")
        self.assertIsNone(government_if_minister("Peter George MP"))
        self.assertIsNone(government_if_minister(None))


TAS_PAGE = """<html><head><title>Data Centre Safeguards Bill 2026 (54 of 2026) | Parliament of Tasmania</title></head>
<body><h1>Data Centre Safeguards Bill 2026 (54 of 2026)</h1>
<p>Introduced by: Peter George MP
Bill first introduced in the 52nd Parliament, 1st Session.</p>
<table>
<tr><th>House of Assembly - stage</th><th>Date passed</th><th>Legislative Council - stage</th><th>Date passed</th></tr>
<tr><td>First reading</td><td>17/11/2026</td><td>First reading</td><td>25/11/2026</td></tr>
<tr><td>2nd Reading moved *</td><td>18/11/2026</td><td>2nd Reading moved *</td><td>&nbsp;</td></tr>
<tr><td>Third reading</td><td>24/11/2026</td><td>Third reading</td><td></td></tr>
<tr><td>Negatived</td><td></td><td>Negatived</td><td></td></tr>
<tr><td>LC amendments agreed to</td><td></td><td>Act</td><td></td></tr>
<tr><td>Royal Assent</td><td></td><td></td><td></td></tr>
</table>
<a href="https://www.parliament.tas.gov.au/__data/assets/pdf_file/0019/115471/54-of-2026.pdf">Text of Bill as introduced</a>
</body></html>"""


class Tasmania(unittest.TestCase):
    def test_bill_page(self):
        url = "https://www.parliament.tas.gov.au/bills/bills2026/data-centre-safeguards-bill-2026-54-of-2026"
        bill, parliament = tas.parse_bill(TAS_PAGE, url)
        self.assertEqual(parliament, 52)
        self.assertEqual(bill.id, "tas-data-centre-safeguards-bill-2026-54-of-2026")
        self.assertEqual(bill.title, "Data Centre Safeguards Bill 2026 (54 of 2026)")
        self.assertEqual(bill.introducer, "Peter George MP")
        self.assertIsNone(bill.type)
        self.assertEqual(
            (bill.origin, bill.passed_origin, bill.passed_other), ("lower", True, False)
        )
        self.assertEqual(bill.stage, "In the Legislative Council")
        self.assertEqual(
            (bill.introduced, bill.last_updated), ("2026-11-17", "2026-11-25")
        )
        self.assertTrue(bill.pdf_url.endswith("54-of-2026.pdf"))
        self.assertEqual(bill.column, "pending")

    def test_negatived_and_assented(self):
        failed = TAS_PAGE.replace(
            "<td>Negatived</td><td></td><td>Negatived</td><td></td>",
            "<td>Negatived</td><td>26/11/2026</td><td>Negatived</td><td></td>",
        )
        self.assertEqual(tas.parse_bill(failed, "u")[0].column, "failed")
        assented = TAS_PAGE.replace(
            "<td>Royal Assent</td><td></td>", "<td>Royal Assent</td><td>18/12/2026</td>"
        )
        bill = tas.parse_bill(assented, "u")[0]
        self.assertEqual(
            (bill.column, bill.assent, bill.stage),
            ("passed", "2026-12-18", "Royal assent"),
        )

    def test_links(self):
        html = '<a href="/bills/bills2026/aboriginal-heritage-bill-2026-56-of-2026">A</a><a href="/bills">Bills</a>'
        self.assertEqual(
            tas.bill_links(html),
            [
                "https://www.parliament.tas.gov.au/bills/bills2026/aboriginal-heritage-bill-2026-56-of-2026"
            ],
        )


WA_TABLE = """<table><tr><th>Bill Name</th><th>Bill No.</th><th>1st Read</th><th>2nd Read Hansard</th><th>2nd Read Agreed</th><th>Consid Detail</th><th>Amend</th><th>3rd Read</th><th>1st Read</th><th>2nd Read Hansard</th><th>2nd Read Agreed</th><th>Consid Detail</th><th>Amend</th><th>3rd Read</th><th>Assent Date</th></tr>
<tr><td><a href="/parliament/bills.nsf/BillProgressPopup?openForm&amp;ParentUNID=ABC">Appropriation (Capital 2025–26) Bill 2025</a></td><td>22</td><td>19/6/25</td><td>19/6/25 Hansard</td><td>26/6/25</td><td></td><td></td><td>12/8/25</td><td>12/8/25</td><td>12/8/25 Hansard</td><td>19/8/25</td><td></td><td></td><td>19/8/25</td><td>22/8/25</td></tr>
<tr><td><a href="/parliament/bills.nsf/BillProgressPopup?openForm&amp;ParentUNID=DEF">Animal Welfare Amendment Bill 2026</a></td><td>95</td><td></td><td></td><td></td><td></td><td></td><td></td><td>25/11/26</td><td>25/11/26 Hansard</td><td></td><td></td><td></td><td></td><td></td></tr>
</table>"""
WA_POPUP = "<p>Bill No. 95 Synopsis The purpose of the bill is to amend the Animal Welfare Act 2002. Status Legislative Council Second Reading For details refer to the Commencement Clause</p><a href='/x/$file/Bill.pdf'>Download the Bill as Introduced</a> Bill History"


class WesternAustralia(unittest.TestCase):
    def test_progress_table_and_popup(self):
        passed, pending = wa.rows(WA_TABLE)
        self.assertEqual(passed["assent"], "2025-08-22")
        bill = wa.to_bill(passed, {})
        self.assertEqual(
            (bill.origin, bill.column, bill.introduced, bill.last_updated),
            ("lower", "passed", "2025-06-19", "2025-08-22"),
        )
        extra = wa.details(WA_POPUP)
        self.assertEqual(extra["status"], "Legislative Council Second Reading")
        self.assertEqual(
            extra["summary"],
            "The purpose of the bill is to amend the Animal Welfare Act 2002.",
        )
        self.assertEqual(
            extra["pdf"], "https://www.parliament.wa.gov.au/x/$file/Bill.pdf"
        )
        bill = wa.to_bill(pending, extra)
        self.assertEqual(
            (bill.origin, bill.column, bill.stage),
            ("upper", "pending", "Legislative Council Second Reading"),
        )
        self.assertTrue(bill.url.endswith("ParentUNID=DEF"))


SA_LETTER = """<a href="https://www.legislation.sa.gov.au/s/redirect?collection=sagov~sp-legsa-search&amp;url=https%3A%2F%2Fwww.legislation.sa.gov.au%2Flz%3Fpath%3D%2Fb%2Fcurrent%2Fsummary%2520offences%2520(smart%2520glasses)%2520amendment%2520bill%25202026_hon%2520robert%2520simms%2520mlc&amp;auth=x"> Summary Offences (Smart Glasses) Amendment Bill 2026 </a>
<a href="https://www.legislation.sa.gov.au/legislation/bills/current?x=1">A</a>"""
SA_BILL = """<main><a href="/__legislation/lz/b/current/x.un.pdf">pdf</a> Version Format
As introduced in Legislative Council (201.0kb) As received in House of Assembly (200.9kb)</main>"""


class SouthAustralia(unittest.TestCase):
    def test_letter_page_links(self):
        links = sa.bill_links(SA_LETTER)
        self.assertEqual(
            list(links), ["Summary Offences (Smart Glasses) Amendment Bill 2026"]
        )
        self.assertIn(
            "/lz?path=/b/current/summary%20offences", next(iter(links.values()))
        )

    def test_bill_versions_give_progress(self):
        title, url = next(iter(sa.bill_links(SA_LETTER).items()))
        bill = sa.parse_bill(SA_BILL, title, url)
        self.assertEqual(
            (bill.origin, bill.passed_origin, bill.passed_other, bill.stage),
            ("upper", True, False, "In the House of Assembly"),
        )
        self.assertEqual(
            (bill.introducer, bill.type), ("Hon Robert Simms MLC", "Private member's")
        )
        self.assertEqual(
            bill.pdf_url,
            "https://www.legislation.sa.gov.au/__legislation/lz/b/current/x.un.pdf",
        )
        passed = sa.parse_bill(
            SA_BILL + " As passed both Houses",
            "Supply Bill 2026",
            "https://www.legislation.sa.gov.au/lz?path=/b/current/supply%20bill%202026",
        )
        self.assertEqual(
            (passed.column, passed.type, passed.introducer),
            ("passed", "Government", None),
        )


VIC_RECORD = {
    "title": ["Workplace Legislation Amendment Bill 2026"],
    "url": ["/site-6/bills/workplace-legislation-amendment-bill-2026"],
    "field_legislation_status": ["Passed and Assented to"],
    "changed": ["2026-10-01T13:21:37+10:00"],
    "rendered_item": [
        (
            "Workplace Legislation Amendment Bill 2026 Sitting 2026 Bill Status Passed and Assented to Starting House Legislative Assembly "
            "Legislative Assembly Section Introduced by Hon Steve Dimopoulos First reading 11/08/2026 Passed Second reading moved 12/08/2026 "
            "Third reading completed 27/08/2026 Passed Legislative Council Section Message received from Assembly 27/08/2026 Introduced by "
            "Hon Jaclyn Symes First reading 27/08/2026 Passed Third reading completed 22/09/2026 Passed Bill Royal Assent Royal Assent given "
            "01/10/2026 Act Number 45/2026"
        )
    ],
}


class Victoria(unittest.TestCase):
    def test_record(self):
        bill = vic.to_bill(VIC_RECORD)
        self.assertEqual(
            bill.url,
            "https://www.legislation.vic.gov.au/bills/workplace-legislation-amendment-bill-2026",
        )
        self.assertEqual(
            (bill.origin, bill.passed_origin, bill.passed_other), ("lower", True, True)
        )
        self.assertEqual(
            (bill.introducer, bill.type), ("Hon Steve Dimopoulos", "Government")
        )
        self.assertEqual(
            (bill.introduced, bill.assent, bill.last_updated),
            ("2026-08-11", "2026-10-01", "2026-10-01"),
        )
        self.assertEqual(bill.column, "passed")

    def test_lapsed_private_members_bill(self):
        record = dict(
            VIC_RECORD,
            field_legislation_status=["Lapsed"],
            rendered_item=[
                "X Bill Status Lapsed Starting House Legislative Council Legislative Council Section Introduced by Georgie Crozier First reading 03/06/2025 Passed"
            ],
        )
        bill = vic.to_bill(record)
        self.assertEqual(
            (bill.origin, bill.column, bill.introducer, bill.type),
            ("upper", "failed", "Georgie Crozier", None),
        )


ACT_TABLES = [
    [
        ["Before the Assembly", "PMB*++", "Introduced"],
        ["Bail Amendment Bill 2026", "++", "06-05-26"],
        ["Suicide Prevention Bill 2026", "PMB++", "28-10-26"],
    ],
    [
        ["Bills Passed", "PMB*++", "Introduced", "Passed", "Act No", "LR"],
        [
            "Appropriation Bill 2026-2027",
            "++",
            "10-06-26",
            "24-09-26",
            "A2026-14",
            "02-10-26",
        ],
    ],
    [
        [
            "Inquired into by Committee",
            "PMB*",
            "Introduced",
            "Date of Referral",
            "Report Presented",
        ],
        ["Bail Amendment Bill 2026", "++", "06-05-26", "06-05-26", "01-09-26"],
    ],
    [
        ["Agreement in Principle Negatived", "PMB*++", "Introduced", "Date Negatived"],
        [
            "Long Service Leave (Portable Schemes) Amendment Bill 2026",
            "PMB",
            "05-05-26",
            "29-10-26",
        ],
    ],
]
ACT_SUMMARY = """<h4><a href="https://www.legislation.act.gov.au/b/db_74521">Appropriation Bill 2026-2027</a></h4>
<p><strong>Presented by Mr Steel (Treasurer)&mdash;10 June 2026</strong></p><p>This bill will appropriate money for 2026-27.</p>"""


class ACT(unittest.TestCase):
    def test_bills_list_tables(self):
        bills = {b.title: b for b in act.from_bills_list(ACT_TABLES)}
        self.assertEqual(
            len(bills), 4
        )  # the committee table repeats a bill listed elsewhere
        self.assertEqual(
            (
                bills["Bail Amendment Bill 2026"].column,
                bills["Bail Amendment Bill 2026"].type,
            ),
            ("pending", "Government"),
        )
        self.assertEqual(bills["Suicide Prevention Bill 2026"].type, "Private member's")
        passed = bills["Appropriation Bill 2026-2027"]
        self.assertEqual(
            (passed.column, passed.assent, passed.stage, passed.last_updated),
            ("passed", "2026-10-02", "Passed, A2026-14", "2026-10-02"),
        )
        self.assertEqual(
            bills["Long Service Leave (Portable Schemes) Amendment Bill 2026"].column,
            "failed",
        )

    def test_summary_page(self):
        info = act.summaries(ACT_SUMMARY)[act.key("Appropriation Bill 2026-2027")]
        self.assertEqual(info["presenter"], "Mr Steel (Treasurer)")
        self.assertEqual(
            info["summary"], "This bill will appropriate money for 2026-27."
        )
        self.assertEqual(info["url"], "https://www.legislation.act.gov.au/b/db_74521")


if __name__ == "__main__":
    unittest.main()
