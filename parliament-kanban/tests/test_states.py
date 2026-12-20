"""Parsers for the State and Territory boards, on fixtures shaped like each
parliament's real pages. Run from parliament-kanban/:
uv run python -m unittest discover -s tests -t .
"""

import typing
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
        self.assertEqual(bill.type, "Private member's")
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
            ("upper", "failed", "Georgie Crozier", "Private member's"),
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


# ---------- Members, and the Queensland and NT boards ----------

from states import nt, qld
from states.members import Member, attach, display_name, find, party_name


class Members(unittest.TestCase):
    MEMBERS = (
        Member(name="The Hon. Jacinta Marie Allan", party="Labor", current=False),
        Member(name="John Allan", party="Nationals", current=False),
        Member(
            name="The Hon. Benjamin Alan Carroll",
            party="Labor",
            photo="https://x/carroll.jpg",
            current=False,
        ),
        Member(
            name="Guy Barnett",
            party="Liberal",
            roles=[
                "Attorney-General",
                "Minister for Justice, Corrections and Rehabilitation",
            ],
        ),
        Member(name="Eric Abetz", party="Liberal", roles=["Treasurer"]),
        Member(name="Chris Steel", party="Labor", roles=["Treasurer"]),
        Member(name="Henry Steel", party=None, current=False),
    )

    def test_names(self):
        self.assertEqual(
            display_name("The Hon. Benjamin Alan Carroll"), "Benjamin Alan Carroll"
        )
        self.assertEqual(display_name("Peter George MP"), "Peter George")
        self.assertEqual(display_name("Henry Peter Zwar (OBE)"), "Henry Peter Zwar")
        self.assertEqual(display_name("Jeremy Hanson CSC"), "Jeremy Hanson")

    def test_first_names_must_agree(self):
        self.assertEqual(
            find("Hon Jacinta Allan", self.MEMBERS).name, "Jacinta Marie Allan"
        )
        self.assertEqual(
            find("Hon Ben Carroll", self.MEMBERS).name, "Benjamin Alan Carroll"
        )
        self.assertIsNone(find("Hon Jane Allan", self.MEMBERS))

    def test_surname_prefers_sitting_members(self):
        self.assertEqual(find("Mr Steel (Treasurer)", self.MEMBERS).name, "Chris Steel")

    def test_portfolios(self):
        tas = self.MEMBERS[3:5]
        self.assertEqual(
            find("Minister for Justice, Corrections and Rehabilitation", tas).name,
            "Guy Barnett",
        )
        self.assertEqual(
            find("Justice, Corrections and Rehabilitation", tas).name, "Guy Barnett"
        )
        self.assertEqual(find("the Treasurer", tas).name, "Eric Abetz")
        self.assertIsNone(
            find("the Treasurer", self.MEMBERS)
        )  # two Treasurers: don't guess

    def test_attach(self):
        bills = [
            Bill("a", "A", "u", introducer="Hon Ben Carroll"),
            Bill("b", "B", "u", introducer="the Treasurer"),
        ]
        self.assertEqual(attach(bills, self.MEMBERS[2:5]), 2)
        self.assertEqual(
            (bills[0].introducer, bills[0].party, bills[0].photo),
            ("Ben Carroll", "Labor", "https://x/carroll.jpg"),
        )
        self.assertEqual(
            (bills[1].introducer, bills[1].introducer_role, bills[1].type),
            ("Eric Abetz", "Treasurer", "Government"),
        )

    def test_parties(self):
        self.assertEqual(party_name("Australian Labor Party"), "Labor")
        self.assertEqual(
            party_name("Liberal National Party of Queensland"), "Liberal National Party"
        )
        self.assertEqual(party_name("Greens SA"), "Greens")
        self.assertEqual(party_name("Pauline Hanson's One Nation"), "One Nation")
        self.assertIsNone(party_name("Represented multiple parties"))

    def test_shadow_ministers_are_not_government(self):
        self.assertIsNone(government_if_minister("Shadow Minister for Health"))


ACT_MEMBERS = """<table><tr><td><a href="https://www.parliament.act.gov.au/members/current/barr"><img src="https://www.parliament.act.gov.au/x/Barr.png"/>Andrew <strong>Barr</strong></a><br><span style="color: grey">Chief Minister</span></td>
<td>Kurrajong</td><td><span style="color: red">⬤</span> Labor</td><td>phone</td></tr>
<tr><td><a href="https://www.parliament.act.gov.au/members/current/castley"><img src="https://www.parliament.act.gov.au/x/Castley.png"/>Leanne <strong>Castley</strong></a></td>
<td>Yerrabi</td><td><span style="color: grey">⬤</span> I<span>ndependent</span></td><td>phone</td></tr></table>"""
ACT_FORMER = """<table><tr><td>Shane <strong>Rattenbury</strong></td><td>Seventh to Eleventh</td><td>Kurrajong</td><td>⬤ Green</td><td>2008 to 2026</td></tr>
<tr><td>Ted <strong>Quinlan</strong></td><td>Fourth</td><td>Molonglo</td><td>⬤ Independent, then ⬤ Liberal</td><td>1989 to 1992</td></tr></table>"""


class ACTMembers(unittest.TestCase):
    def test_current_and_former(self):
        current = act.parse_members(ACT_MEMBERS)
        self.assertEqual(
            [(m.name, m.party, m.roles) for m in current],
            [
                ("Andrew Barr", "Labor", ["Chief Minister"]),
                ("Leanne Castley", "Independent", []),
            ],
        )
        self.assertTrue(current[0].photo.endswith("Barr.png"))
        former = act.parse_former(ACT_FORMER)
        self.assertEqual(
            [(m.name, m.party, m.current) for m in former],
            [("Shane Rattenbury", "Greens", False), ("Ted Quinlan", "Liberal", False)],
        )

    def test_presenters(self):
        self.assertEqual(
            act.presenter("Presented by Ms Cheyne (Attorney-General)—5 June 2026"),
            "Ms Cheyne (Attorney-General)",
        )
        self.assertEqual(
            act.presenter(
                "Presented by Ms Stephen-Smith (Minister for Health—3 December 2024"
            ),
            "Ms Stephen-Smith (Minister for Health)",
        )
        self.assertEqual(
            act.presenter(
                "Presented by Dr Paterson (Minister for Police) and Ms Cheyne (Attorney-General)—6 February 2025"
            ),
            "Dr Paterson (Minister for Police)",
        )
        self.assertEqual(
            act.presenter("Presented by Ms Clay on behalf of Mr Rattenbury—1 May 2025"),
            "Ms Clay",
        )


TAS_MEMBER = """<main><h1>Lovell, The Honourable Sarah Elizabeth</h1><div class="ui three column stackable grid">
<div class="column"><img class="ui large image" src="/__data/assets/image/0024/14667/sarahlovell.png"/></div>
<div class="column"><p><a href="#">Members website</a></p><p>Labor member for <a href="#">Rumney</a></p></div>
<div class="column"><ul><li>Shadow Minister for Health</li><li>Shadow Minister for Women</li></ul></div></div></main>"""


class TasmanianMembers(unittest.TestCase):
    def test_member_page(self):
        member = tas.parse_member(
            TAS_MEMBER,
            "https://www.parliament.tas.gov.au/legislative-council/members/sarah-lovell",
        )
        self.assertEqual(
            (member.name, member.party), ("Sarah Elizabeth Lovell", "Labor")
        )
        self.assertEqual(
            member.photo,
            "https://www.parliament.tas.gov.au/__data/assets/image/0024/14667/sarahlovell.png",
        )
        self.assertEqual(
            member.roles, ["Shadow Minister for Health", "Shadow Minister for Women"]
        )
        independent = tas.parse_member(
            TAS_MEMBER.replace("Labor member for", "member for"), "u"
        )
        self.assertEqual(independent.party, "Independent")


class VictorianMembers(unittest.TestCase):
    def test_search_hit(self):
        hit = {
            "title": "The Hon. Jacinta Marie Allan",
            "url": "/members/jacinta-allan/",
            "image": {"src": "/x/member-photo/1.jpg?width=120"},
            "memberships": [
                {"title": "House", "details": ["Legislative Assembly"]},
                {"title": "Party", "details": ["Australian Labor Party"]},
            ],
        }
        member = vic.to_member(hit, current=False)
        self.assertEqual(
            (member.name, member.party, member.current),
            ("Jacinta Marie Allan", "Labor", False),
        )
        self.assertEqual(
            member.photo,
            "https://www.parliament.vic.gov.au/x/member-photo/1.jpg?width=120",
        )


class Queensland(unittest.TestCase):
    def test_bill_and_act_titles_match(self):
        self.assertEqual(
            qld.short_title("Land Amendment Bill 2026*"),
            qld.short_title("Land Amendment Act 2026"),
        )
        self.assertEqual(
            qld.short_title("Building (Making it Easier) Amendment Bill 2025"),
            qld.short_title("Building (Making it Easier) Amendment Act 2026"),
        )
        self.assertNotEqual(
            qld.short_title("Appropriation Bill 2026"),
            qld.short_title("Appropriation (No. 2) Act 2026"),
        )

    def test_record(self):
        record = {
            "id": {"__value__": "bill-2026-055"},
            "title_v": {"__value__": "Workplace Safety Amendment Bill 2026*"},
            "publication.date": "2026-12-02T00:00:00",
        }
        act_record = {
            "title": {"__value__": "Workplace Safety Amendment Act 2026"},
            "publication.date": "2026-12-15T00:00:00",
        }
        pending = qld.to_bill(record, {})
        self.assertEqual(
            (pending.title, pending.type, pending.column, pending.introduced),
            (
                "Workplace Safety Amendment Bill 2026",
                "Private member's",
                "pending",
                "2026-12-02",
            ),
        )
        passed = qld.to_bill(
            record, {qld.short_title("Workplace Safety Amendment Act 2026"): act_record}
        )
        self.assertEqual(
            (passed.column, passed.assent, passed.last_updated),
            ("passed", "2026-12-15", "2026-12-15"),
        )

    def test_statement_author(self):
        text = "In accordance with section 38 of the Human Rights Act 2019 (HR Act), I, the Honourable Dale Last MP, Minister for Natural Resources and Mines, make this statement of compatibility"
        self.assertEqual(
            qld.author(text), ("Dale Last", "Minister for Natural Resources and Mines")
        )
        self.assertEqual(
            qld.author(
                "I, Linus Power MP, Shadow Minister for Natural Resources and Mines make this statement"
            )[0],
            "Linus Power",
        )


NT_SESSION = """<table><tr><th></th><th>Serial No</th><th>Bill</th><th>Introduced</th><th>Passed</th><th>Amended</th><th>Remarks</th></tr>
<tr><td><button></button></td><td>85</td><td><a href="~/link.aspx?_id=E627&amp;amp;_z=z">Sentencing Amendment Bill 2026</a></td><td>25/11/2026</td><td></td><td></td><td></td></tr>
<tr><td><button></button></td><td>82</td><td><a href="~/link.aspx?_id=AB12&amp;amp;_z=z">Private Hospitals Amendment Bill 2026</a></td><td>22/10/2026</td><td>24/11/2026</td><td>No</td><td></td></tr></table>"""
NT_BILL = """<div>Details</div><div>Sentencing Amendment Bill 2026</div><div>Serial No:</div><div>85</div><div>Sponsor:</div><div>Ms Boothby</div>
<div>Remarks:</div><div>Introduced:</div><div>25/11/2026</div><div>Status:</div><div>Date:</div><div>Amended:</div><a href="/api/sitecore/Bill/BPDF?id=19402">Download</a>"""


class NorthernTerritory(unittest.TestCase):
    def test_session_table_and_bill_page(self):
        pending, passed = nt.rows(NT_SESSION)
        self.assertEqual(
            pending["url"], "https://legislation.nt.gov.au/~/link.aspx?_id=E627&_z=z"
        )
        info = nt.details(NT_BILL)
        self.assertEqual(
            info,
            {
                "sponsor": "Ms Boothby",
                "status": None,
                "date": None,
                "pdf": "https://legislation.nt.gov.au/api/sitecore/Bill/BPDF?id=19402",
            },
        )
        bill = nt.to_bill(pending, info)
        self.assertEqual(
            (
                bill.column,
                bill.introducer,
                bill.initials if hasattr(bill, "initials") else None,
            ),
            ("pending", "Ms Boothby", None),
        )
        done = nt.to_bill(
            passed, {"sponsor": "Mr Maley", "status": "Passed", "date": "2026-11-24"}
        )
        self.assertEqual((done.column, done.last_updated), ("passed", "2026-11-24"))
        failed = nt.to_bill(pending, {"status": "Negatived", "date": "2026-11-26"})
        self.assertEqual(failed.column, "failed")


from states import wikidata


class FakeResponse:
    def __init__(self, data=None, text="", content=b""):
        self._data, self.text, self.content = data, text, content

    def json(self):
        return self._data


def binding(**values):
    return {k: {"value": v} for k, v in values.items()}


class Wikidata(unittest.TestCase):
    ROWS: typing.ClassVar = [
        # A sitting minister with a seat group; older party and a newer one
        binding(
            p="Q1",
            name="Gerard Maley",
            start="2024-08-24T00:00:00Z",
            group="Country Liberal Party",
            party="Labor",
            partyStart="2000-01-01",
            article="https://en.wikipedia.org/wiki/Gerard_Maley",
        ),
        binding(
            p="Q1",
            name="Gerard Maley",
            start="2024-08-24T00:00:00Z",
            group="Country Liberal Party",
            party="Country Liberal Party",
            partyStart="2016-01-01",
            article="https://en.wikipedia.org/wiki/Gerard_Maley",
        ),
        # No end date recorded, but sat long ago: not counted as sitting
        binding(
            p="Q2",
            name="Old Maley",
            start="1990-01-01T00:00:00Z",
            party="Labor",
            img="http://commons.wikimedia.org/wiki/Special:FilePath/Old.jpg",
        ),
    ]

    def get(self, url, params=None, headers=None):
        self.headers = headers
        if "sparql" in url:
            return FakeResponse({"results": {"bindings": self.ROWS}})
        return FakeResponse(
            {
                "query": {
                    "pages": {
                        "1": {
                            "title": "Gerard Maley",
                            "thumbnail": {"source": "https://upload/maley.jpg"},
                        }
                    }
                }
            }
        )

    def test_members(self):
        people = {m.name: m for m in wikidata.members(self.get, ["Q26998278"])}
        maley = people["Gerard Maley"]
        self.assertEqual((maley.party, maley.current), ("Country Liberal Party", True))
        self.assertEqual(
            maley.photo, "https://upload/maley.jpg"
        )  # the article's lead image
        old = people["Old Maley"]
        self.assertFalse(old.current)
        self.assertEqual(
            old.photo,
            "https://commons.wikimedia.org/wiki/Special:FilePath/Old.jpg?width=240",
        )
        self.assertIn(
            "VibeOfTheThing", self.headers["User-Agent"]
        )  # Wikimedia's robot policy

    def test_surname_only_introducer_prefers_sitting_member(self):
        bill = Bill(id="nt-x", title="X Bill 2026", url="u", introducer="Mr Maley")
        wikidata.attach_from(self.get, [bill], ["Q26998278"])
        self.assertEqual(
            (bill.introducer, bill.party), ("Gerard Maley", "Country Liberal Party")
        )

    def test_federal_liberal_is_the_merged_party(self):
        rows = [
            binding(
                p="Q3",
                name="Tim Nicholls",
                start="2024-10-26T00:00:00Z",
                party="Liberal Party of Australia",
            )
        ]
        get = lambda url, params=None, headers=None: FakeResponse(
            {"results": {"bindings": rows}}
        )
        self.assertEqual(
            wikidata.members(get, ["Q18526194"])[0].party, "Liberal National Party"
        )
        self.assertEqual(
            wikidata.members(get, ["Q20165902"])[0].party, "Liberal"
        )  # WA keeps them apart


class SouthAustralianMinisters(unittest.TestCase):
    def test_portfolio_from_title(self):
        bill = lambda t: Bill(id="sa-x", title=t, url="u")
        self.assertEqual(
            sa.portfolio(None, bill("Supply Bill 2026"), None), "Treasurer"
        )
        self.assertEqual(
            sa.portfolio(
                None,
                bill("Statutes Amendment (Attorney-General's Portfolio) Bill 2026"),
                None,
            ),
            "Attorney-General",
        )
        self.assertEqual(
            sa.portfolio(
                None,
                bill(
                    "Statutes Amendment (Industrial Relations Portfolio) (No 2) "
                    "Bill 2026"
                ),
                None,
            ),
            "Minister for Industrial Relations",
        )

    def test_responsible_minister(self):
        seen = []

        def get(url):
            seen.append(url)
            return FakeResponse(
                text="<p>Formerly Police Offences Act. Responsible Minister "
                "Attorney-General: Gazette 14.12.1993 p2965</p>"
            )

        self.assertEqual(
            sa.responsible_minister(get, "Education and Children's Services Act 2019"),
            "Attorney-General",
        )
        self.assertTrue(
            seen[0].endswith("/c/a/education%20and%20childrens%20services%20act%202019")
        )

    def test_positions(self):
        html = (
            '<div class="detail-row"><div class="detail-label">Positions</div>'
            '<div class="detail-value">Attorney-General<br>Minister for <a>Arts</a><br>Police</div></div>'
        )
        self.assertEqual(
            sa.positions(html), ["Attorney-General", "Minister for Arts", "Police"]
        )


class ACTTitles(unittest.TestCase):
    def test_key_matches_both_pages(self):
        self.assertEqual(
            act.key(
                "Crimes Legislation Amendment Bill 2025 (No 2) [Act Citation: Crimes Act 2025]"
            ),
            act.key("Crimes Legislation Amendment Bill 2025 (No. 2)"),
        )
        self.assertEqual(
            act.key("Firearms (Firearm Prohibition Orders) Amendment Bill 2026"),
            act.key("Firearms (Firearms Prohibition Orders) Amendment Bill 2026"),
        )

    def test_divided_bill_takes_its_parents_presenter(self):
        html = """
        <h4>Workplace Bill 2025 [No. 2]</h4><p>Presented by Mr Pettersson (Minister for Skills)—2 September 2025</p>
        <h4>Workplace Bill 2025 (No 2)</h4><p>This bill was originally the Workplace Bill 2025 [No. 2] and was
        divided by a resolution of the Assembly.</p>
        <h4>Workplace Bill 2025 (No 3)</h4><p>This bill was originally the Workplace Bill 2025 [No. 2] and was
        divided by a resolution of the Assembly.</p>"""
        about = act.summaries(html)
        self.assertEqual(
            about[act.key("Workplace Bill 2025 (No 2)")]["presenter"],
            "Mr Pettersson (Minister for Skills)",
        )
        self.assertEqual(
            about[act.key("Workplace Bill 2025 (No 3)")]["presenter"],
            "Mr Pettersson (Minister for Skills)",
        )


class WesternAustralianIntroducers(unittest.TestCase):
    def test_private_members_bill(self):
        html = (
            "<p>Synopsis An Act to amend the Mining Act 1978 Private Members Bill introduced by "
            "Beckerling, Hon Jess Status Legislative Council Second Reading</p>"
            "<p>Acts Amended by this Bill (Blue Bills)</p><a href='/x'>Mining Act 1978 - MUPA 1</a>"
            "<a href='/y'>Related Committee Activity</a>"
        )
        info = wa.details(html)
        self.assertEqual(info["summary"], "An Act to amend the Mining Act 1978")
        self.assertEqual(info["sponsor"], "Jess Beckerling")
        self.assertEqual(info["amended"], ["Mining Act 1978"])

    def test_portfolios(self):
        self.assertEqual(
            wa.portfolios(
                "Deputy Premier; Treasurer; Minister for Transport; Sport and Recreation"
            ),
            [
                "Deputy Premier",
                "Treasurer",
                "Minister for Transport",
                "Minister for Sport and Recreation",
            ],
        )
        # A parliamentary secretary holds none of the portfolios they assist with
        self.assertEqual(
            wa.portfolios(
                "Parliamentary Secretary to the Treasurer; Minister for Commerce"
            ),
            [
                "Parliamentary Secretary to the Treasurer",
                "Parliamentary Secretary to the Minister for Commerce",
            ],
        )

    def test_shared_act_goes_to_the_matching_portfolio(self):
        html = (
            "<table><tr><th>Portfolios:</th><td>Minister for Finance<br/>"
            "Minister for Mines, Petroleum and Exploration</td></tr></table>"
        )
        self.assertEqual(
            wa.act_portfolio(html, "Mining Act 1978"),
            "Minister for Mines, Petroleum and Exploration",
        )
        single = "<table><tr><th>Portfolio:</th><td>Minister for Emergency Services</td></tr></table>"
        self.assertEqual(
            wa.act_portfolio(single, "Fire Brigades Act 1942"),
            "Minister for Emergency Services",
        )

    def test_capitalised_surnames(self):
        self.assertEqual(display_name("Simone McGURK"), "Simone McGurk")
        self.assertEqual(display_name("Amber-Jade SANDERSON"), "Amber-Jade Sanderson")
