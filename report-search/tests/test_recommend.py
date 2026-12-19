"""Rules that find recommendations in a report's page texts.

Run from report-search/: uv run python -m unittest discover tests
"""

import unittest

from harvest.recommend import find


def texts(found):
    return [r.text for r in found]


class Numbered(unittest.TestCase):
    def test_listed_twice_is_kept_once_from_the_first_full_version(self):
        summary = (
            "Summary of recommendations\n"
            "Recommendation 1: The Government should abolish stamp duty on homes.\n"
            "Recommendation 2: States should allow townhouses in all residential zones.\n"
        )
        body = (
            "3 Housing\n"
            "Stamp duty discourages people from moving to homes that suit them.\n\n"
            "Recommendation 1: The Government should abolish stamp duty on homes.\n\n"
            "Zoning rules block new homes near jobs.\n\n"
            "Recommendation 2: States should allow townhouses in all residential zones.\n"
        )
        found = find([summary, body])
        self.assertEqual(
            texts(found),
            [
                "The Government should abolish stamp duty on homes.",
                "States should allow townhouses in all residential zones.",
            ],
        )
        self.assertEqual([r.page for r in found], [1, 1])
        self.assertEqual({r.rule for r in found}, {"numbered"})

    def test_number_alone_on_a_line_takes_the_next_line(self):
        page = (
            "Our findings show the scheme is poorly targeted.\n\n"
            "Recommendation 3\n"
            "The Commonwealth should means-test the scheme from 2027.\n\n"
            "Recommendation 4\n"
            "Treasury should publish the scheme's annual cost.\n"
        )
        found = find(["Cover page", page])
        self.assertEqual(
            texts(found),
            [
                "The Commonwealth should means-test the scheme from 2027.",
                "Treasury should publish the scheme's annual cost.",
            ],
        )
        self.assertEqual([r.page for r in found], [2, 2])

    def test_wrapped_lines_and_hyphenation_joined(self):
        page = (
            "Recommendation 1: The Government should fund an inde-\n"
            "pendent review of the scheme by\n"
            "the end of 2027.\n"
        )
        self.assertEqual(
            texts(find([page])),
            [
                "The Government should fund an independent review of the scheme by the end of 2027."
            ],
        )

    def test_table_of_contents_entries_are_not_recommendations(self):
        toc = (
            "Contents\n"
            "Recommendation 1: Abolish stamp duty ................ 12\n"
            "Recommendation 2: Reform zoning rules ................ 15\n"
        )
        body = "Recommendation 1: The Government should abolish stamp duty on homes.\n"
        found = find([toc, body])
        self.assertEqual(
            texts(found), ["The Government should abolish stamp duty on homes."]
        )
        self.assertEqual(found[0].page, 2)

    def test_mentions_of_a_recommendation_in_prose_are_not_new_ones(self):
        page = (
            "Recommendation 5 of the 2019 review was never implemented, and it is\n"
            "worth noting the scale of the problem since.\n"
        )
        self.assertEqual(find([page, "More text"]), [])


class Section(unittest.TestCase):
    def test_bullets_under_a_summary_heading(self):
        page = (
            "Summary of recommendations\n"
            "• Governments should fund 50,000 new social homes over ten years.\n"
            "• Rent assistance should rise by 40 per cent and be indexed to rents.\n"
            "• Planning approvals should be decided within six months.\n"
            "\n"
            "1 Introduction\n"
            "Australia's housing has become less affordable for decades.\n"
        )
        found = find([page])
        self.assertEqual(
            texts(found),
            [
                "Governments should fund 50,000 new social homes over ten years.",
                "Rent assistance should rise by 40 per cent and be indexed to rents.",
                "Planning approvals should be decided within six months.",
            ],
        )
        self.assertEqual({r.rule for r in found}, {"section"})

    def test_marker_alone_on_its_line(self):
        page = (
            "Recommendations\n"
            "1.\n"
            "Fund an independent energy regulator for the east coast grid.\n"
            "2.\n"
            "Publish all network investment cases in full every year.\n"
        )
        self.assertEqual(
            texts(find([page])),
            [
                "Fund an independent energy regulator for the east coast grid.",
                "Publish all network investment cases in full every year.",
            ],
        )

    def test_list_ends_at_the_next_heading(self):
        page = (
            "Recommendations\n"
            "1. Fund an independent energy regulator for the east coast grid.\n"
            "2. Publish all network investment cases in full every year.\n"
            "Background\n"
            "- The grid was built for coal power stations near the coalfields.\n"
        )
        self.assertEqual(len(find([page])), 2)


class Sentences(unittest.TestCase):
    def test_who_should_do_what(self):
        page = (
            "The scheme has grown fast. The Australian Government should cap the\n"
            "scheme's cost growth at 8 per cent a year. Costs rose 20 per cent last year.\n"
        )
        self.assertEqual(
            texts(find([page])),
            [
                "The Australian Government should cap the scheme's cost growth at 8 per cent a year."
            ],
        )

    def test_we_recommend(self):
        page = (
            "We recommend that the ACCC be given powers to block mergers that\n"
            "lessen competition in local markets.\n"
        )
        found = find([page])
        self.assertEqual(len(found), 1)
        self.assertTrue(found[0].text.startswith("We recommend that the ACCC"))
        self.assertEqual(found[0].rule, "sentence")

    def test_not_recommendations(self):
        page = (
            "It should be noted that the figures exclude Tasmania.\n"
            "Should the Government act now, or wait for the review?\n"
            "Respondents were asked whether the government should lower the tax.\n"
            "Many people believe something should change in the sector.\n"
        )
        self.assertEqual(find([page]), [])

    def test_reference_pages_are_skipped(self):
        refs = "References\n" + "".join(
            f"Author {i} (2019) 'Why the Government should act', https://example.org/{i}\n"
            for i in range(20)
        )
        self.assertEqual(find([refs]), [])

    def test_running_headers_and_footers_are_ignored(self):
        header = "The Government should act now on housing | Grattan Institute 2025"
        pages = [
            f"{header}\nPage {i} text about rents and supply.\n" for i in range(1, 8)
        ]
        self.assertEqual(find(pages), [])


class Tidying(unittest.TestCase):
    def test_section_list_does_not_run_into_a_contents_page(self):
        recs = (
            "Recommendations\n"
            "1. Remove car-parking requirements for new housing developments.\n"
            "2. Unbundle parking spaces from new homes so they can be sold separately.\n"
        )
        toc = (
            "Table of contents\n"
            "Overview . . . . . . . . . . . . . . . . 3\n"
            "Recommendations . . . . . . . . . . . . 4\n"
            "1 Parking rules . . . . . . . . . . . . 6\n"
            "2 Costs . . . . . . . . . . . . . . . . 12\n"
        )
        found = find([recs, toc])
        self.assertEqual(
            texts(found)[1],
            "Unbundle parking spaces from new homes so they can be sold separately.",
        )

    def test_footnote_markers_removed_numbers_kept(self):
        page = (
            "States need to boost housing supply,c and the federal government should\n"
            "cut stamp duty by 3.5 per cent on 50,000 homes.d\n"
        )
        self.assertEqual(
            texts(find([page])),
            [
                "States need to boost housing supply, and the federal government should"
                " cut stamp duty by 3.5 per cent on 50,000 homes."
            ],
        )

    def test_quoting_the_literature_is_not_a_recommendation(self):
        page = (
            "Experiments in government should proceed with the maximal provision of\n"
            "contestation (O'Malley 2008: 457).\n"
        )
        self.assertEqual(find([page]), [])

    def test_a_sentence_introducing_a_list_takes_the_list(self):
        page = (
            "Nonetheless, policymakers should focus now on:\n"
            "• Dynamism: making it easier for young firms to grow.\n"
            "• Research: reviewing the R&D Tax Incentive.\n"
        )
        self.assertEqual(
            texts(find([page])),
            [
                "Nonetheless, policymakers should focus now on: Dynamism: making it"
                " easier for young firms to grow; Research: reviewing the R&D Tax Incentive."
            ],
        )


class DescribingTheLaw(unittest.TestCase):
    def test_statute_quotes_skipped(self):
        from harvest.recommend import sentences

        page = (
            "Relevantly, paragraph (aa) of the modern awards objective provides that the Commission must ensure "
            "that awards provide a fair and relevant safety net for all workers in the system.\n\n"
            "Section 134 requires that the Commission must take into account the need to promote inclusion.\n\n"
            "The Australian Government should fund an independent review of the modern awards system."
        )
        found = [r.text for r in sentences([page])]
        self.assertEqual(
            found,
            [
                "The Australian Government should fund an independent review of the modern awards system."
            ],
        )


class MainClause(unittest.TestCase):
    def test_advice(self):
        from harvest.recommend import is_advice

        for s in [
            "The Australian Government should fund an independent review of rental standards.",
            "In addition to Commonwealth financial support, state governments should take a leadership role in setting targets.",
            "As a first step, the federal government should match key allies and commit to halving emissions this decade.",
            "We recommend that the bill be amended to require a minimum lease term of five years.",
        ]:
            with self.subTest(s=s):
                self.assertTrue(is_advice(s))

    def test_not_advice(self):
        from harvest.recommend import is_advice

        for s in [
            "Third, the research is not intended to provide specific arguments about housing policy instruments that the Australian Government should develop and implement.",
            "Governments must also deal with greater complexity within market systems and multiple agencies.",
            "Participants were asked whether the government should intervene in the market.",
            "Over the past two decades, as housing costs have risen far faster than incomes across most of the country's capital cities, many commentators have argued the government should act.",
        ]:
            with self.subTest(s=s):
                self.assertFalse(is_advice(s))


if __name__ == "__main__":
    unittest.main()
