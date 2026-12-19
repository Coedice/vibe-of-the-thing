"""Keyword topic tagging (harvest/topics.py, topics.yml).

Run from report-search/: uv run python -m unittest discover tests
Add -v to print the per-topic precision/recall table for tests/topic_samples.yml.
"""

import sys
import tempfile
import textwrap
import unittest
from collections import Counter
from pathlib import Path

import yaml

from harvest.topics import (
    SENTENCE_LIMIT,
    compile_term,
    explain,
    load_topics,
    score,
    tag,
)

HERE = Path(__file__).resolve().parent
TOPICS = load_topics()
IDS = {t.id for t in TOPICS}


def topics_from(yml):
    """Load topics from an inline YAML snippet."""
    with tempfile.NamedTemporaryFile("w", suffix=".yml", delete=False) as fh:
        fh.write(textwrap.dedent(yml))
    try:
        return load_topics(fh.name)
    finally:
        Path(fh.name).unlink()


TOY = topics_from(
    """
    topics:
      - id: housing
        name: Housing
        strong: [social housing, negative gearing, renewab*]
        terms: [house, rent, zoning, co-operative]
        not: [House of Representatives]
      - id: disability
        name: Disability & NDIS
        strong: [NDIS]
    """
)


class Matching(unittest.TestCase):
    def matches(self, term, text):
        return bool(compile_term(term).search(text))

    def test_whole_words_only(self):
        self.assertTrue(self.matches("rent", "Cap rent increases"))
        self.assertFalse(self.matches("rent", "the current system"))
        self.assertFalse(self.matches("rent", "parenting programs"))
        self.assertFalse(self.matches("tax", "taxonomy of programs"))

    def test_case_insensitive(self):
        self.assertTrue(
            self.matches("negative gearing", "Abolish Negative Gearing now")
        )
        self.assertTrue(self.matches("Rent Assistance", "increase rent assistance"))

    def test_capitals_must_match_in_capitals(self):
        self.assertTrue(self.matches("NDIS", "the NDIS review"))
        self.assertFalse(self.matches("AI", "said the ai"))
        self.assertTrue(self.matches("AI", "regulate AI now"))

    def test_plurals(self):
        self.assertTrue(self.matches("pokie", "ban pokies in pubs"))
        self.assertTrue(self.matches("bus", "more buses"))
        self.assertTrue(self.matches("poker machine", "poker machines"))
        self.assertTrue(self.matches("dwelling", "new dwellings"))
        self.assertFalse(self.matches("dwelling", "dwellingly"))

    def test_prefix_wildcard(self):
        self.assertTrue(self.matches("renewab*", "renewables"))
        self.assertTrue(self.matches("renewab*", "renewable energy"))
        self.assertFalse(self.matches("renewab*", "non renew"))

    def test_spaces_and_hyphens(self):
        self.assertTrue(self.matches("net zero", "a net-zero target"))
        self.assertTrue(self.matches("co-operative", "cooperative banks"))
        self.assertTrue(self.matches("co-operative", "co operative"))
        self.assertTrue(self.matches("land use", "land   use"))
        # PDFs use non-breaking hyphens (U+2011); tag() folds them, so do the same here.
        self.assertTrue(tag("Support co‑operatives and social‑housing", TOY))

    def test_not_phrases_cancel_hits(self):
        self.assertEqual(
            explain("Refer it to the House of Representatives", TOY, "housing"), []
        )
        self.assertEqual(
            explain(
                "The House of Representatives should build a house", TOY, "housing"
            ),
            ["house"],
        )

    def test_longest_match_wins(self):
        # "social housing" counts once, not again as "housing" or "house".
        self.assertEqual(
            explain("Build social housing", TOY, "housing"), ["social housing"]
        )
        self.assertEqual(score("Build social housing", TOY)["housing"], 3 * 1000 / 60)

    def test_explain_dedupes_and_keeps_order(self):
        text = "Zoning, then rent, then more zoning and Rent"
        self.assertEqual(explain(text, TOY, "housing"), ["Zoning", "rent"])
        with self.assertRaises(KeyError):
            explain(text, TOY, "nope")


class Scoring(unittest.TestCase):
    def test_strong_phrase_alone_tags_a_sentence(self):
        self.assertEqual(tag("Abolish negative gearing.", TOY), ["housing"])
        self.assertEqual(tag("Fund the NDIS properly.", TOY), ["disability"])

    def test_one_weak_term_is_not_enough(self):
        self.assertEqual(tag("Review the rent.", TOY), [])
        self.assertEqual(tag("Review rent, zoning and every house.", TOY), ["housing"])

    def test_longer_text_needs_more_hits(self):
        short = "Abolish negative gearing."
        long = short + " filler" * 200
        self.assertGreater(score(short, TOY)["housing"], score(long, TOY)["housing"])

    def test_ordering_and_limits(self):
        text = "NDIS and social housing and negative gearing."
        self.assertEqual(tag(text, TOY), ["housing", "disability"])
        many = "poker machines, NDIS, social housing, carbon price and GST"
        self.assertLessEqual(len(tag(many, TOPICS)), SENTENCE_LIMIT)

    def test_document_mode_uses_density(self):
        body = "word " * 900 + "social housing " * 4 + "NDIS " * 4
        self.assertEqual(tag(body, TOY), ["housing", "disability"])
        self.assertEqual(tag("word " * 2000 + "NDIS", TOY), [])

    def test_real_examples(self):
        cases = {
            "Permit three-storey townhouses on all residential-zoned land.": [
                "housing"
            ],
            "Reduce the maximum bet on poker machines to $1 per spin.": ["gambling"],
            "Australia should impose a carbon price on emissions.": ["energy-climate"],
            "The House of Representatives should hold more sitting days.": [
                "democracy"
            ],
            "Address the power imbalance between landlords and tenants.": ["housing"],
        }
        for text, want in cases.items():
            with self.subTest(text=text):
                self.assertEqual(tag(text, TOPICS), want)


class TopicFile(unittest.TestCase):
    def test_shape(self):
        self.assertGreaterEqual(len(TOPICS), 22)
        for t in TOPICS:
            with self.subTest(topic=t.id):
                self.assertRegex(t.id, r"^[a-z]+(-[a-z]+)*$")
                self.assertTrue(t.name and t.description)
                self.assertTrue(
                    any(w == 3 for _, w, _ in t.terms), "needs strong phrases"
                )

    def test_samples_use_known_topics(self):
        for s in load_samples():
            with self.subTest(text=s["text"][:60]):
                self.assertLessEqual(len(s["topics"]), 3)
                self.assertLessEqual(set(s["topics"]), IDS)


def load_samples():
    data = yaml.safe_load((HERE / "topic_samples.yml").read_text(encoding="utf-8"))
    return data["samples"]


def evaluate(samples, topics):
    """Micro precision/recall, plus per-topic (tp, fp, fn) counts."""
    tp, fp, fn = Counter(), Counter(), Counter()
    for s in samples:
        want, got = set(s["topics"]), set(tag(s["text"], topics))
        for t in got & want:
            tp[t] += 1
        for t in got - want:
            fp[t] += 1
        for t in want - got:
            fn[t] += 1
    TP, FP, FN = sum(tp.values()), sum(fp.values()), sum(fn.values())
    precision = TP / (TP + FP) if TP + FP else 1.0
    recall = TP / (TP + FN) if TP + FN else 1.0
    return precision, recall, tp, fp, fn


def table(tp, fp, fn):
    rows = [
        "",
        f"{'topic':<18}{'n':>4}{'tp':>4}{'fp':>4}{'fn':>4}{'prec':>7}{'recall':>8}",
    ]
    for t in sorted(set(tp) | set(fp) | set(fn)):
        p = tp[t] / (tp[t] + fp[t]) if tp[t] + fp[t] else float("nan")
        r = tp[t] / (tp[t] + fn[t]) if tp[t] + fn[t] else float("nan")
        n = tp[t] + fn[t]
        rows.append(f"{t:<18}{n:>4}{tp[t]:>4}{fp[t]:>4}{fn[t]:>4}{p:>7.2f}{r:>8.2f}")
    return "\n".join(rows)


class Evaluation(unittest.TestCase):
    def test_precision_and_recall_on_labelled_samples(self):
        samples = load_samples()
        self.assertGreaterEqual(len(samples), 150)
        precision, recall, tp, fp, fn = evaluate(samples, TOPICS)
        if "-v" in sys.argv or "--verbose" in sys.argv:
            print(table(tp, fp, fn), file=sys.stderr)
            print(
                f"{len(samples)} samples: precision {precision:.3f}, recall {recall:.3f}",
                file=sys.stderr,
            )
        self.assertGreaterEqual(precision, 0.85)
        self.assertGreaterEqual(recall, 0.70)


if __name__ == "__main__":
    unittest.main()
