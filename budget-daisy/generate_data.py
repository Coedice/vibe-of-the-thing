import io
import os
import re
import time

import openpyxl
import pandas as pd
import requests
import yaml

# PBO refuses connections from GitHub's runners, so CI reads the copy that
# mirror/fetch.py keeps on the relay server (refreshed every 2 hours). The source
# file it mirrors is listed at MIRROR_SOURCE_URL.
MIRROR_URL = "https://130.162.198.184/vott/pbo/historical-fiscal-data.xlsx"
MIRROR_SOURCE_URL = "https://130.162.198.184/vott/pbo/source.txt"
EXCEL_URL = "https://www.pbo.gov.au/sites/default/files/2026-07/PBO%20-%20Historical%20Fiscal%20Data%20-%202026-27%20Budget.xlsx"
BUDGET_SHEET_NAME = "Table 7"
REVENUE_SHEET_NAME = "Table 6"
START_DATA_ROW = 4  # 0-based index, row 5 in Excel


def should_exclude(name: str, unit: str = None) -> bool:
    for excluded_phrases in [
        "Total",
        "total",
    ]:
        if excluded_phrases in name:
            return True
    # The underlying-basis rows repeat their parent. The 2026-27 Budget file
    # spells one "(underlying AYsis)", so match the start of the word only.
    if "(underlying " in name:
        return True

    if unit is not None and unit.strip().upper() == "ASL":
        return True
    return False


def fetch_excel_bytes(url: str, max_retries: int = 5) -> io.BytesIO:
    """
    Download the Excel file from the given URL and return its bytes as a BytesIO object.
    Retries with exponential backoff on transient network errors.
    """
    for attempt in range(max_retries):
        try:
            response = requests.get(url, timeout=60)
            response.raise_for_status()
            return io.BytesIO(response.content)
        except requests.exceptions.RequestException as e:
            if attempt < max_retries - 1:
                wait_time = 2**attempt  # Exponential backoff
                print(
                    f"Attempt {attempt + 1} failed: {e}. Retrying in {wait_time} seconds..."
                )
                time.sleep(wait_time)
            else:
                print(f"All attempts failed: {e}")
                raise


def build_budget_tree_from_excel(
    excel_bytes: io.BytesIO, years: list[str], sheet_name: str
) -> tuple[dict, list[str]]:
    """
    Parse the Excel sheet and build a hierarchical tree using indent levels.
    Loads the Excel workbook, finds the header row, identifies year columns, and
    builds a nested dictionary structure representing the budget hierarchy.
    """

    # Load Excel workbook and worksheet
    wb = openpyxl.load_workbook(excel_bytes, data_only=True)
    ws = wb[sheet_name]

    # Find the header row containing year labels
    year_pattern = re.compile(r"^\d{4}-\d{2,4}$")
    header_row_idx = None
    year_col_indices = []
    for i, row in enumerate(ws.iter_rows(min_row=1, max_row=20, values_only=True)):
        if len([1 for val in row if val and year_pattern.match(str(val).strip())]) > 3:
            header_row_idx = i
            break
    if header_row_idx is None:
        raise RuntimeError(
            "Could not find header row with year labels in first 20 rows"
        )
    headers = [cell.value for cell in ws[header_row_idx + 1]]

    # Identify which columns correspond to which years
    for idx, val in enumerate(headers):
        sval = str(val).strip() if val else ""
        if sval in years:
            year_col_indices.append(idx)
    # Build the hierarchical tree from the Excel rows
    data_start = header_row_idx + 1
    root = {"name": "Australian Government Budget", "children": []}
    stack = []
    rows = [
        row
        for row in ws.iter_rows(min_row=data_start, values_only=False)
        if row[0].value is not None
        and not str(row[0].value).strip().lower().startswith("nan")
    ]

    def indent_of(row) -> float:
        cell = row[0]
        return cell.alignment.indent if cell.alignment and cell.alignment.indent else 0

    for i, row in enumerate(rows):
        cell = row[0]
        name = str(cell.value).strip()
        unit_cell = row[1]
        unit = str(unit_cell.value).strip() if unit_cell and unit_cell.value else "$m"
        indent = indent_of(row)
        # Most "Total ..." rows sum the rows above them and are dropped, but a few
        # head their own sub-items ("Total labour and employment affairs", with
        # Immigration and the rest indented under it). Dropping those would file
        # the sub-items under the row before, so keep them, without "Total".
        if (
            name.startswith("Total ")
            and i + 1 < len(rows)
            and indent_of(rows[i + 1]) > indent
        ):
            name = name[len("Total ") :]
            name = name[0].upper() + name[1:]
        if should_exclude(name, unit):
            continue
        unit_multipliers = {
            "$t": 1_000_000_000_000,
            "$m": 1_000_000,
            "$b": 1_000_000_000,
            "$k": 1_000,
        }
        multiplier = unit_multipliers.get(unit, 1)
        budgets = {}
        for idx, y in zip(year_col_indices, years):
            val = row[idx].value if idx < len(row) else None
            if val is not None:
                try:
                    budgets[y] = float(val) * multiplier
                except Exception:
                    pass
        node = {"name": name, "unit": unit}
        if budgets:
            node["budget"] = budgets
        node["children"] = []
        while stack and stack[-1][0] >= indent:
            stack.pop()
        if not stack:
            root["children"].append(node)
        else:
            stack[-1][1]["children"].append(node)
        stack.append((indent, node))
    return root, years


OLD_DEBT_INTEREST = (
    "Public debt interest - net of interest received on Commonwealth Government stock"
)
GROSS_DEBT_INTEREST = "Public debt interest - gross interest"
DEBT_INTEREST = "Public debt interest"


def merge_debt_interest(root: dict) -> None:
    """
    Make public debt interest one row across all years.

    The PBO sheet has two series for it, interleaved: a net row to 1998-99 with a
    gross row under it, and a newer "Public debt interest" row from 1999-00. The
    rows under the newer one (interest paid on the Commonwealth's and the states'
    behalf, from 1972-73, and interest received) also make up the older net
    figure, so as published they hang off the wrong parent in early years and
    the gross row double-counts them from 1972-73 to 1998-99. Fold the old net
    figures into the newer row and keep the gross row only for years with no
    split.
    """
    for parent in root["children"]:
        names = [c["name"] for c in parent["children"]]
        if OLD_DEBT_INTEREST not in names or DEBT_INTEREST not in names:
            continue
        old = parent["children"][names.index(OLD_DEBT_INTEREST)]
        new = parent["children"][names.index(DEBT_INTEREST)]
        budget = dict(old.get("budget", {}))
        budget.update(new.get("budget", {}))
        new["budget"] = budget
        split_years = {
            year
            for child in new["children"]
            if child.get("budget")
            and child["budget"]
            and min(child["budget"].values()) >= 0
            for year, value in child["budget"].items()
            if value
        }
        for gross in old["children"]:
            if gross["name"] == GROSS_DEBT_INTEREST and gross.get("budget"):
                gross["budget"] = {
                    y: v for y, v in gross["budget"].items() if y not in split_years
                }
                if gross["budget"]:
                    new["children"].insert(0, gross)
        parent["children"].remove(old)


def lift_immigration(root: dict) -> None:
    """
    Immigration is indented under "Total labour and employment affairs" in the
    sheet, but that total leaves it out (vocational training, labour market
    assistance and industrial relations sum to it exactly) while the "Other
    economic affairs" total counts it. So it is a sibling, not a sub-item.
    """
    for function in root["children"]:
        for i, group in enumerate(function["children"]):
            if group["name"] != "Labour and employment affairs":
                continue
            moved = [c for c in group["children"] if c["name"] == "Immigration"]
            group["children"] = [c for c in group["children"] if c not in moved]
            function["children"][i + 1 : i + 1] = moved
            return


def export_yearly_yaml(
    tree: dict, years: list[str], output_dir: str, prefix="year_"
) -> None:
    """
    Export each year's budget data to a separate YAML file, filtering out unwanted nodes.
    Recursively filters the tree for each year and writes the result to a YAML file in the output directory.
    """
    os.makedirs(output_dir, exist_ok=True)

    def filter_for_year(node: dict, year: str, unit: str = None) -> dict | None:
        """
        Recursively filter the tree for a specific year, removing excluded nodes and keeping only relevant budget data.
        If a node's value is simply the sum of its children's values, omit the value from the parent node.
        """
        if should_exclude(node["name"], node.get("unit", unit)):
            return None
        new_node = {"name": node["name"]}
        children = []
        if node.get("children"):
            children = [
                filter_for_year(child, year, child.get("unit", unit))
                for child in node["children"]
            ]
            children = [
                c for c in children if c and ("budget" in c or c.get("children"))
            ]
            if children:
                new_node["children"] = children
        # Only add budget if not just the sum of children
        if "budget" in node and year in node["budget"]:
            parent_val = node["budget"][year]
            # Check if children all have budget values for this year
            if children and all(
                "budget" in c and isinstance(c["budget"], (int, float))
                for c in children
            ):
                children_sum = sum(
                    c["budget"]
                    for c in children
                    if "budget" in c and isinstance(c["budget"], (int, float))
                )
                # If parent's value is not exactly the sum of its children, keep it
                if abs(parent_val - children_sum) > 1e-6:
                    new_node["budget"] = parent_val
            else:
                new_node["budget"] = parent_val
        return new_node

    def add_siblings(node: dict) -> None:
        """
        Add a _siblings key to each child node containing a list of its siblings.
        This is used for possible future processing or filtering that may require sibling context.
        """
        children = node.get("children", [])
        for i, child in enumerate(children):
            child["_siblings"] = [c for j, c in enumerate(children) if j != i]
            add_siblings(child)

    add_siblings(tree)

    # Export YAML for each year
    for year in years:
        out = filter_for_year(tree, year)
        out["name"] = f"Australian Government Budget {year}"
        yml_path = os.path.join(output_dir, f"{prefix}{year}.yml")
        with open(yml_path, "w") as f:
            yaml.dump(out, f, sort_keys=False, allow_unicode=True)


def export_consolidated_yaml(tree: dict, years: list[str], output_file: str) -> None:
    """
    Export all years' budget data to a single consolidated YAML file.
    Each year is stored as a top-level key containing its filtered tree structure.
    """
    os.makedirs(
        os.path.dirname(output_file) if os.path.dirname(output_file) else ".",
        exist_ok=True,
    )

    def filter_for_year(node: dict, year: str, unit: str = None) -> dict | None:
        """
        Recursively filter the tree for a specific year, removing excluded nodes and keeping only relevant budget data.
        If a node's value is simply the sum of its children's values, omit the value from the parent node.
        """
        if should_exclude(node["name"], node.get("unit", unit)):
            return None
        new_node = {"name": node["name"]}
        children = []
        if node.get("children"):
            children = [
                filter_for_year(child, year, child.get("unit", unit))
                for child in node["children"]
            ]
            children = [
                c for c in children if c and ("budget" in c or c.get("children"))
            ]
            if children:
                new_node["children"] = children
        # Only add budget if not just the sum of children
        if "budget" in node and year in node["budget"]:
            parent_val = node["budget"][year]
            # Check if children all have budget values for this year
            if children and all(
                "budget" in c and isinstance(c["budget"], (int, float))
                for c in children
            ):
                children_sum = sum(
                    c["budget"]
                    for c in children
                    if "budget" in c and isinstance(c["budget"], (int, float))
                )
                # If parent's value is not exactly the sum of its children, keep it
                if abs(parent_val - children_sum) > 1e-6:
                    new_node["budget"] = parent_val
            else:
                new_node["budget"] = parent_val
        return new_node

    def add_siblings(node: dict) -> None:
        """
        Add a _siblings key to each child node containing a list of its siblings.
        """
        children = node.get("children", [])
        for i, child in enumerate(children):
            child["_siblings"] = [c for j, c in enumerate(children) if j != i]
            add_siblings(child)

    add_siblings(tree)

    # Build consolidated data with all years
    consolidated_data = {}
    for year in years:
        out = filter_for_year(tree, year)
        consolidated_data[year] = out

    # Write consolidated YAML file
    with open(output_file, "w") as f:
        yaml.dump(consolidated_data, f, sort_keys=False, allow_unicode=True)


if __name__ == "__main__":
    """
    Main entry point for the script. Downloads the Excel file, parses it, builds the budget tree,
    and exports yearly YAML files to the _data directory.
    """
    print("[INFO] Starting data generation...")

    # Download Excel file
    try:
        excel_bytes = fetch_excel_bytes(MIRROR_URL, max_retries=3)
    except requests.exceptions.RequestException:
        print("Mirror unavailable, trying PBO directly.")
        excel_bytes = fetch_excel_bytes(EXCEL_URL)

    # --- Budget ---
    # Read the Excel file with pandas to extract year labels for budget
    raw_budget = pd.read_excel(excel_bytes, sheet_name=BUDGET_SHEET_NAME, header=None)
    year_label_row_budget = list(raw_budget.iloc[2])
    years_budget = []
    for val in year_label_row_budget:
        sval = str(val).strip()
        if len(sval) == 7 and sval[:4].isdigit() and sval[4] == "-":
            years_budget.append(sval)
        elif len(sval) == 4 and sval.isdigit():
            years_budget.append(sval)
    years_budget = sorted(set(years_budget))

    # Build the budget tree for budget
    tree_budget, years_budget = build_budget_tree_from_excel(
        excel_bytes, years_budget, BUDGET_SHEET_NAME
    )
    merge_debt_interest(tree_budget)
    lift_immigration(tree_budget)

    # Set output file for consolidated budget data
    output_file_budget = os.path.abspath(
        os.path.join(os.path.dirname(__file__), "..", "_data", "budgets.yml")
    )

    # Export consolidated YAML file (budget)
    export_consolidated_yaml(tree_budget, years_budget, output_file_budget)

    print(
        f"[INFO] Budget data generation complete. YAML file written to {output_file_budget}"
    )

    # --- Revenue ---
    # Read the Excel file with pandas to extract year labels for revenue
    raw_rev = pd.read_excel(excel_bytes, sheet_name=REVENUE_SHEET_NAME, header=None)
    year_label_row_rev = list(raw_rev.iloc[2])
    years_rev = []
    for val in year_label_row_rev:
        sval = str(val).strip()
        if len(sval) == 7 and sval[:4].isdigit() and sval[4] == "-":
            years_rev.append(sval)
        elif len(sval) == 4 and sval.isdigit():
            years_rev.append(sval)
    years_rev = sorted(set(years_rev))

    # Build the budget tree for revenue
    tree_rev, years_rev = build_budget_tree_from_excel(
        excel_bytes, years_rev, REVENUE_SHEET_NAME
    )

    # --- Special case: Net income tax (Gross income tax withholding - Individuals refunds) ---
    def combine_net_income_tax(node: dict) -> None:
        if not node or not node.get("children"):
            return
        for child in node["children"]:
            combine_net_income_tax(child)
        # Look for the 'Individuals and other withholding taxes' node
        for child in node["children"]:
            if child["name"] == "Individuals and other withholding taxes" and child.get(
                "children"
            ):
                gross = None
                refunds = None
                gross_idx = refunds_idx = None
                for idx, sub in enumerate(child["children"]):
                    if sub["name"] == "Gross income tax withholding":
                        gross = sub
                        gross_idx = idx
                    elif sub["name"] == "Individuals refunds":
                        refunds = sub
                        refunds_idx = idx
                if gross and refunds:
                    # For each year, subtract refunds from gross
                    net_budgets = {}
                    for y in years_rev:
                        gval = gross.get("budget", {}).get(y, 0)
                        rval = refunds.get("budget", {}).get(y, 0)
                        net_budgets[y] = gval + rval  # refunds is negative
                    net_node = {"name": "Net income tax", "budget": net_budgets}
                    # Remove both and insert net
                    new_children = [
                        sub
                        for i, sub in enumerate(child["children"])
                        if i not in (gross_idx, refunds_idx)
                    ]
                    new_children.append(net_node)
                    child["children"] = new_children

    combine_net_income_tax(tree_rev)

    # Set output file for consolidated revenue data
    output_file_rev: str = os.path.abspath(
        os.path.join(os.path.dirname(__file__), "..", "_data", "revenues.yml")
    )

    # Export consolidated YAML file (revenue)
    export_consolidated_yaml(tree_rev, years_rev, output_file_rev)

    print(
        f"[INFO] Revenue data generation complete. YAML file written to {output_file_rev}"
    )
