"""Rules that decide what a found document is, from its title and file name alone.

Nothing here downloads anything: these run on every candidate a source finds, so
the junk (media releases, constitutions, brochures) is dropped before it costs a
download. What survives is labelled with a kind, which the site shows and filters on.
"""

import html
import re
from datetime import date
from urllib.parse import unquote, urlparse

# Checked in order; the first that matches names the kind.
KINDS = [
    (
        "submission",
        r"\bsubmission\b|\binquiry\b|\bconsultation\b|\bpre[- ]?budget\b|\bresponse\b|\bletter\b|\bsub\d+\b",
    ),
    (
        "working paper",
        r"\bworking paper\b|\bdiscussion paper\b|\bresearch paper\b|\bpolicy paper\b|\bocc(?:asional)? paper\b",
    ),
    ("report", r"\breport\b"),
    (
        "policy brief",
        r"\bpolicy brief\b|\bbriefing\b|\bbrief\b|\bpolicy\b|\bplatform\b|\bblueprint\b|\bmanifesto\b|\belection\b|\bstatement\b",
    ),
    (
        "report",
        r"\breport\b|\breview\b|\bresearch\b|\bstudy\b|\banalysis\b|\bpaper\b|\bwhite paper\b|\boutlook\b|\bindex\b|\bsurvey\b|\baudit\b|\bevaluation\b|\bfindings\b|\broadmap\b|\bnote\b",
    ),
]

# Not policy documents. Matched against the title and file name together.
EXCLUDE = re.compile(
    r"|".join(
        [
            r"\bmedia release\b",
            r"\b(?:audited )?accounts\b",
            r"\bvacanc",
            r"\brole description\b",
            r"\bpress release\b",
            r"\bmedia statement\b",
            r"\bmedia alert\b",
            r"\bconstitution\b",
            r"\bannual report\b",
            r"\bfinancial (?:report|statement)s?\b",
            r"\bbrochure\b",
            r"\bflyer\b",
            r"\bposter\b",
            r"\binfographic\b",
            r"\blogo\b",
            r"\bnewsletter\b",
            r"\bmember update\b",
            r"\bmembers? (?:bulletin|update)\b",
            r"\bagenda\b",
            r"\bminutes\b",
            r"\bprogram(?:me)? (?:booklet|guide)\b",
            r"\bpresentation\b",
            r"\bslides?\b",
            r"\bslide ?deck\b",
            r"\bwebinar\b",
            r"\bnomination\b",
            r"\bguidelines? for (?:applicants|nominations)\b",
            r"\bawards? (?:program|nomination|ceremony|guidelines|night|dinner)\b",
            r"\bapplication form\b",
            r"\bform\b",
            r"\binvoice\b",
            r"\bterms of reference\b",
            r"\bprivacy\b",
            r"\bcode of conduct\b",
            r"\bjob description\b",
            r"\bposition description\b",
            r"\bcertificate\b",
            r"\binvitation\b",
            r"\bevent\b",
            r"\bticket",
            r"\bmenu\b",
            r"\bcalendar\b",
            r"\btimetable\b",
            r"\bmap\b",
            r"\bcolouring\b",
            r"\bworksheet\b",
            r"\bfact ?sheet\b",
            r"\bfaqs?\b",
            r"\bhow to\b",
            r"\btemplate\b",
            r"\bchecklist\b",
            r"\bstrategic plan\b",
            r"\bbusiness plan\b",
            r"\breconciliation action plan\b",
            r"\btranscript\b",
            r"\bspeech\b",
            r"\bop[- ]?ed\b",
            r"\bcorrespondence\b",
            r"\bresponse from\b",
            r"\bminister(?:'s)? response\b",
            r"\bcv\b",
            r"\bbiograph",
            r"\bmembership\b",
            r"\bsponsorship\b",
            r"\bprospectus\b",
            r"\bdonat",
            r"\bmagazine\b",
            r"\bjournal\b",
            r"\bissue \d+\b",
            r"\breview of the year\b",
            r"\byear in review\b",
            r"\bimpact report\b",
            r"\bboard\b",
            r"\bpolicy (?:statement )?on (?:privacy|complaints)\b",
            r"\bcomplaints?\b",
            r"\bwhistleblower\b",
            r"\bmodern slavery statement\b",
            r"\bcorrigendum\b",
            r"\berrat",
            r"\bappendi(?:x|ces)\b",
            r"\battachment\b",
            r"\bdata ?(?:tables?|appendix|set)\b",
            r"\btechnical (?:appendix|supplement)\b",
            r"\bsummary (?:card|sheet)\b",
            r"\bone[- ]page",
            r"\beasy (?:read|english)\b",
        ]
    ),
    re.I,
)


def clean_text(text: str) -> str:
    """HTML entities decoded and whitespace squashed."""
    text = re.sub(r"[\u200b-\u200f\u2060\ufeff\xad]", "", html.unescape(text or ""))
    return re.sub(r"\s+", " ", text).strip()


def file_title(url: str) -> str:
    """A readable title from a URL's file name: ".../Fair-Work_review.pdf" -> "Fair Work review"."""
    name = unquote(urlparse(url).path.rsplit("/", 1)[-1])
    name = re.sub(r"\.pdf$", "", name, flags=re.I)
    return re.sub(r"[\s_+-]+", " ", name).strip()


def tidy_title(title: str, url: str = "", org: str = "") -> str:
    """The title without upload noise: dates, "WEB", "final", "compressed", version
    tags, file sizes, and a trailing " - Organisation name"."""
    text = clean_text(title) or file_title(url)
    text = re.sub(r"\((?:pdf|docx?)[^)]*\)", " ", text, flags=re.I)
    if org:
        text = re.sub(
            r"\s+[-–|:]\s+(?:the\s+)?" + re.escape(org) + r"\s*$", "", text, flags=re.I
        )
    text = re.sub(
        r"\b(?:web|final|compressed|digital|print|v\d+(?:\.\d+)?|copy|updated?)\b",
        " ",
        text,
        flags=re.I,
    )
    text = re.sub(r"\b\d{6,8}\b", " ", text)
    text = re.sub(r"[\s_]+", " ", text).strip(" -–_,.")
    text = re.sub(r"(?:\s*[-–]\s*)+$", "", text)
    return text or file_title(url)


def kind_of(title: str, url: str = "", org: str = "") -> str | None:
    """ "submission", "working paper", "policy brief", "report", "document" (no clue
    either way), or None for something that isn't a policy document. The
    organisation's own name is ignored, so "Sydney Policy Lab" isn't a policy brief."""
    text = f"{clean_text(title)} {file_title(url)}".replace("_", " ")
    if org:
        text = re.sub(re.escape(org).replace(r"\ ", r"[\s-]+"), " ", text, flags=re.I)
    # In capitals only: "MR" media release, "PD" position description.
    if EXCLUDE.search(text) or re.search(r"\b(?:MR|PD)\b", text):
        return None
    for kind, pattern in KINDS:
        if re.search(pattern, text, re.I):
            return kind
    return "document"


MONTHS = {
    m: i + 1
    for i, m in enumerate(
        [
            "jan",
            "feb",
            "mar",
            "apr",
            "may",
            "jun",
            "jul",
            "aug",
            "sep",
            "oct",
            "nov",
            "dec",
        ]
    )
}


def _valid(y: int, m: int, d: int) -> date | None:
    try:
        when = date(y, m, d)
    except ValueError:
        return None
    return when if 1990 <= y <= date.today().year + 1 else None


def date_in(text: str, before: date | None = None) -> date | None:
    """A date written into a title or file name, if there is one: "20250606",
    "07072026", "261006" (yymmdd), "270125" (ddmmyy, when yymmdd would be after
    `before`), "March 2026", "Oct 2024" (first of the month). Nothing after
    `before` (default today) counts: a file isn't dated after it was put up."""
    text = unquote(text or "")
    before = before or date.today()

    def first(*readings):
        for y, m, d in readings:
            if (when := _valid(int(y), int(m), int(d))) and when <= before:
                return when
        return None

    for match in re.finditer(r"(?<!\d)(\d{8})(?!\d)", text):
        s = match.group(1)
        if when := first((s[:4], s[4:6], s[6:]), (s[4:], s[2:4], s[:2])):
            return when
    for match in re.finditer(r"(?<!\d)(\d{6})(?!\d)", text):
        s = match.group(1)
        if when := first((2000 + int(s[:2]), s[2:4], s[4:]), (2000 + int(s[4:]), s[2:4], s[:2])):
            return when
    # "2606-PC_Housing_Supply.pdf": a yymm prefix on the file name.
    match = re.search(r"/(\d{2})(\d{2})[-_][^/]*$", text)
    if match and (when := first((2000 + int(match.group(1)), match.group(2), 1))):
        return when
    match = re.search(
        r"\b(jan|feb|mar|apr|may|jun|jul|aug|sep|oct|nov|dec)[a-z]*\.?[\s_-]+((?:19|20)\d\d)\b",
        text,
        re.I,
    )
    if match:
        return first((match.group(2), MONTHS[match.group(1).lower()], 1))
    return None


def upload_month(url: str) -> date | None:
    """The month a Drupal site filed an upload under: ".../files/2026-06/WP.pdf".
    When the file went up, not when it was written: a site migration refiles
    everything under the migration month."""
    match = re.search(r"/files/((?:19|20)\d\d)-(\d\d)/[^/]+$", urlparse(url).path)
    return _valid(int(match.group(1)), int(match.group(2)), 1) if match else None


def parse_iso(value: str | None) -> date | None:
    """ "2025-06-04T09:12:00+10:00" -> 2025-06-04."""
    match = re.match(r"(\d{4})-(\d{2})-(\d{2})", value or "")
    return _valid(*map(int, match.groups())) if match else None
