"""Scrapes data from aph.gov.au for current bills and outputs to YAML."""

import csv
import io
import os
from typing import Dict, List, Optional

import requests
from Bill import Bill
from bs4 import BeautifulSoup
from MP import MP
from rich.progress import track
from termcolor import colored

SECTIONS = [
    (
        "pending",
        "https://www.aph.gov.au/Parliamentary_Business/Bills_Legislation/Bills_before_Parliament?ps=100&page=1",
    ),
    (
        "passed",
        "https://www.aph.gov.au/Parliamentary_Business/Bills_Legislation/Assented_Bills_of_the_current_Parliament?ps=100&page=1",
    ),
    (
        "failed",
        "https://www.aph.gov.au/Parliamentary_Business/Bills_Legislation/Bills_not_passed_current_Parliament?ps=100&page=1",
    ),
]

REPRESENTATIVES_URL = "http://data.openaustralia.org.au/members/representatives.xml"
SENATORS_URL = "http://data.openaustralia.org.au/members/senators.xml"
PEOPLE_URL = "http://data.openaustralia.org.au/members/people.xml"
# OpenAustralia's own map from its person ids to APH ids. It uses the APH ids to
# fetch the official portraits, which the Kanban shows straight from APH.
APH_IDS_URL = "https://raw.githubusercontent.com/openaustralia/openaustralia-parser/main/data/people.csv"

BILLS_YAML_FILE = "_data/bills.yml"
BILLS_YAML_FILE_TMP = "_data/bills.yml.tmp"


def get_bill_ids(
    section_name: str, bills_url: str, ids: Optional[List[str]] = None
) -> List[str]:
    """Get bill IDs from bills URL."""

    if ids is None:
        ids = []

    # Get HTML from pending bills and parse it
    response = requests.get(
        bills_url,
        headers={
            "user-agent": "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/129.0.0.0 Safari/537.36",
        },
    )
    soup = BeautifulSoup(response.text, "html.parser")

    # Get bill IDs
    bill_link_tags = soup.find_all(
        "a",
        attrs={
            "id": lambda L: L and L.startswith("main_0_content_0_lvResults_hlTitle_")
        },
    )
    bill_ids = [
        bill_link_tag["href"].split("bId=")[1] for bill_link_tag in bill_link_tags
    ]

    # Scrape any additional pages
    next_page = soup.find("a", attrs={"title": "Next page"})
    if next_page:
        url_base, page_number = bills_url.split("page=")
        next_url = url_base + "page=" + str(int(page_number) + 1)
        return get_bill_ids(section_name, next_url, ids=ids + bill_ids)

    # Remove any duplicates and sort
    bill_ids = sorted(set(ids + bill_ids))

    return bill_ids


def get_aph_ids() -> Dict[str, str]:
    """OpenAustralia person id (like 10885) to APH id (like 86256)."""

    try:
        response = requests.get(APH_IDS_URL, timeout=30)
        response.raise_for_status()
    except requests.RequestException as error:
        print(colored(f"No APH ids, so no photos: {error}", "yellow"))
        return {}

    aph_ids = {}
    for row in csv.reader(io.StringIO(response.text)):
        if len(row) > 1 and row[0].strip().isdigit() and row[1].strip():
            aph_ids[str(10000 + int(row[0]))] = row[1].strip()
    return aph_ids


def get_mps() -> List[MP]:
    """Get a list of MPs from OpenAustralia."""

    # Get representative data
    representative_response = requests.get(REPRESENTATIVES_URL)
    representatives = BeautifulSoup(representative_response.text, "xml").find_all(
        "member"
    )

    # Get senator data
    senator_response = requests.get(SENATORS_URL)
    senators = BeautifulSoup(senator_response.text, "xml").find_all("member")

    members = representatives + senators

    # Get people data
    people_response = requests.get(PEOPLE_URL)
    people = BeautifulSoup(people_response.text, "xml").find_all("person")

    aph_ids = get_aph_ids()

    # Get MP data
    mps = []
    for person in people:
        offices = person.find_all("office")
        offices = [
            office
            for office in offices
            if "uk.org.publicwhip/member/" in office["id"]
            or "uk.org.publicwhip/lord/" in office["id"]
        ]  # Filter out ministries
        office_id = None

        for office in offices:  # Get current office if they have one
            if office.has_attr("current") and office["current"] == "yes":
                office_id = office["id"]
                break
        else:  # Use last office otherwise
            office_ids = [office["id"] for office in offices]
            office_id = max(office_ids, key=lambda id: int(id.split("/")[-1]))

        # Get member from office
        member = [member for member in members if member["id"] == office_id][0]

        # Add MP
        person_id = person["id"].split("/")[-1]
        mps.append(
            MP(
                person_id,
                person["latestname"],
                member["party"],
                member["division"],
                aph_ids.get(person_id),
            )
        )

    return mps


# Create YAML file to capture all this information
if os.path.exists(BILLS_YAML_FILE_TMP):
    os.remove(BILLS_YAML_FILE_TMP)

mps = get_mps()
any_bills = False

for section_name, url in SECTIONS:
    print(
        colored(
            f"\nDownloading {section_name} bills",
            "blue",
            attrs=["underline"],
        )
    )

    bill_ids = get_bill_ids(section_name, url)
    if bill_ids:
        any_bills = True

    with open(BILLS_YAML_FILE_TMP, "a") as f:
        f.write(f"{section_name}:\n")

    # Download and write bills
    for bill_id in track(
        bill_ids,
        description=f"[blue]Downloading {section_name} bills...",
    ):
        bill = Bill(bill_id, mps)
        with open(BILLS_YAML_FILE_TMP, "a") as f:
            f.write(bill.yaml())
        print(f"Loaded bill {bill}")

if any_bills:
    os.rename(BILLS_YAML_FILE_TMP, BILLS_YAML_FILE)
elif os.path.exists(BILLS_YAML_FILE_TMP):
    os.remove(BILLS_YAML_FILE_TMP)
