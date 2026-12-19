"""Fetch through the public-things relay for sites that refuse GitHub.

Six sites turn away GitHub Actions' addresses but answer public-things, so in CI
(where VOTT_RELAY_TOKEN is set) their requests go through a small nginx relay
there: /vott/relay/<site>/<path>. It only forwards GET to these hosts, needs the
token, is rate limited and stores nothing. Without the token (running locally)
everything is fetched directly. The host list must match the relay's map in
/etc/nginx/conf.d/vott-relay.conf on public-things.
"""

import os
from urllib.parse import urlsplit

RELAY = "https://130.162.198.184/vott/relay/"
SITES = {
    "www.carersaustralia.com.au": "carers",
    "cota.org.au": "cota",
    "e61.in": "e61",
    "percapita.org.au": "percapita",
    "ipa.org.au": "ipa",
    "www.cis.org.au": "cis",
}
HOSTS = {site: host for host, site in SITES.items()}


def token() -> str:
    return os.environ.get("VOTT_RELAY_TOKEN", "")


def route(url: str, secret: str | None = None) -> tuple[str, dict]:
    """The URL to fetch and the headers to add: relayed when this host needs it
    and a token is available, otherwise unchanged."""
    secret = token() if secret is None else secret
    parts = urlsplit(url)
    site = SITES.get(parts.netloc.lower())
    if not secret or not site or parts.scheme != "https":
        return url, {}
    rest = url[len(f"{parts.scheme}://{parts.netloc}") :] or "/"
    return f"{RELAY}{site}{rest}", {"X-Relay-Token": secret}


def unroute(url: str) -> str:
    """The site's own URL for a relayed one (for links and page addresses)."""
    if not url.startswith(RELAY):
        return url
    site, _, rest = url[len(RELAY) :].partition("/")
    host = HOSTS.get(site)
    return f"https://{host}/{rest}" if host else url
