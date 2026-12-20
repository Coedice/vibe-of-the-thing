"""Fetch the State and Territory boards: python -m states [codes] (from parliament-kanban/).

Writes _data/state_bills/<code>.yml per parliament. A parliament that can't be
fetched this run keeps its last file, so one site being down doesn't blank its
board; the run still exits non-zero so the failure shows in Actions.
"""

import importlib
import sys
import traceback

import yaml

from .common import DATA as OUT
from .common import Getter, today
from .members import save_photos

CODES = ["vic", "qld", "sa", "wa", "tas", "act", "nt"]


def main(argv: list[str]) -> int:
    codes = argv or CODES
    OUT.mkdir(parents=True, exist_ok=True)
    failed = []
    for code in codes:
        try:
            module = importlib.import_module(f".{code}", __package__)
            get = Getter()
            board = module.fetch(get)
            save_photos(board.bills, code, get)
            data = board.as_data(today())
            if not any(data[c] for c in ("pending", "passed", "failed")):
                raise RuntimeError("no bills found")
        except Exception:  # noqa: BLE001 - one parliament failing shouldn't stop the rest
            print(
                f"{code}: FAILED, keeping the last data\n{traceback.format_exc()}",
                file=sys.stderr,
            )
            failed.append(code)
            continue
        (OUT / f"{code}.yml").write_text(
            yaml.safe_dump(data, sort_keys=False, allow_unicode=True, width=1000)
        )
        print(
            f"{code}: "
            + ", ".join(f"{len(data[c])} {c}" for c in ("pending", "passed", "failed"))
        )
    return 1 if failed else 0


if __name__ == "__main__":
    sys.exit(main(sys.argv[1:]))
