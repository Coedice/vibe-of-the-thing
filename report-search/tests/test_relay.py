"""Which requests go through the public-things relay."""

import unittest

from harvest import relay


class Relay(unittest.TestCase):
    def test_blocked_sites_are_relayed_with_the_token(self):
        url, headers = relay.route(
            "https://e61.in/wp-json/wp/v2/media?page=2&per_page=100", "s3cret"
        )
        self.assertEqual(
            url,
            "https://130.162.198.184/vott/relay/e61/wp-json/wp/v2/media?page=2&per_page=100",
        )
        self.assertEqual(headers, {"X-Relay-Token": "s3cret"})

    def test_hosts_match_exactly(self):
        self.assertEqual(
            relay.route("https://COTA.org.au/x.pdf", "s")[0],
            "https://130.162.198.184/vott/relay/cota/x.pdf",
        )
        for url in [
            "https://grattan.edu.au/report/",
            "https://evil.e61.in/x",
            "http://e61.in/x",
        ]:
            with self.subTest(url=url):
                self.assertEqual(relay.route(url, "s"), (url, {}))

    def test_no_token_fetches_directly(self):
        self.assertEqual(
            relay.route("https://e61.in/x.pdf", ""), ("https://e61.in/x.pdf", {})
        )

    def test_unroute(self):
        self.assertEqual(
            relay.unroute(
                "https://130.162.198.184/vott/relay/ipa/research/some-paper/?x=1"
            ),
            "https://ipa.org.au/research/some-paper/?x=1",
        )
        self.assertEqual(relay.unroute("https://ipa.org.au/a"), "https://ipa.org.au/a")
        self.assertEqual(
            relay.unroute("https://130.162.198.184/vott/relay/nope/a"),
            "https://130.162.198.184/vott/relay/nope/a",
        )

    def test_round_trip(self):
        for host in relay.SITES:
            url = f"https://{host}/wp-content/uploads/2026/01/A%20report.pdf"
            with self.subTest(host=host):
                self.assertEqual(relay.unroute(relay.route(url, "s")[0]), url)


if __name__ == "__main__":
    unittest.main()
