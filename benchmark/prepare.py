"""Builds the benchmark's item files from the official GPQA release.

    benchmark/.venv/bin/python benchmark/prepare.py

Reads benchmark/data/gpqa_diamond.csv (from https://github.com/idavidrein/gpqa,
dataset.zip; never committed) and writes:
  benchmark/data/gpqa_diamond.jsonl   question, choices in a fixed shuffled order, key  (gitignored)
  benchmark/items/main.txt            all 198 record ids
  benchmark/items/pilot.txt           20 ids for the pilot
  benchmark/items/variance.txt        30 ids for the repeated MD runs
The item lists hold record ids only, so they can be public.

The correct answer is always the first column in the CSV, so the choices are
shuffled with a seed taken from the record id: every condition sees the same order.
"""

import csv
import hashlib
import json
import random
from pathlib import Path

ROOT = Path(__file__).resolve().parent
DATA = ROOT / "data"
ITEMS = ROOT / "items"
LETTERS = "ABCD"
SEED = 20261216


def clean(s: str) -> str:
    return s.strip()


def main() -> None:
    rows = list(csv.DictReader(open(DATA / "gpqa_diamond.csv", encoding="utf-8")))
    assert len(rows) == 198, len(rows)
    out = []
    for r in rows:
        rid = r["Record ID"].strip()
        options = [clean(r["Correct Answer"])] + [clean(r[f"Incorrect Answer {i}"]) for i in (1, 2, 3)]
        order = list(range(4))
        random.Random(int(hashlib.sha256(rid.encode()).hexdigest(), 16)).shuffle(order)
        choices = [options[i] for i in order]
        key = LETTERS[order.index(0)]
        out.append(
            {
                "id": rid,
                "domain": r["High-level domain"].strip(),
                "subdomain": r["Subdomain"].strip(),
                "question": clean(r["Question"]),
                "choices": dict(zip(LETTERS, choices)),
                "key": key,
            }
        )
    with open(DATA / "gpqa_diamond.jsonl", "w", encoding="utf-8") as f:
        for item in out:
            f.write(json.dumps(item, ensure_ascii=False) + "\n")

    ids = [x["id"] for x in out]
    rng = random.Random(SEED)
    pilot = rng.sample(ids, 20)
    variance = rng.sample(ids, 30)
    ITEMS.mkdir(exist_ok=True)
    (ITEMS / "main.txt").write_text("\n".join(ids) + "\n")
    (ITEMS / "pilot.txt").write_text("\n".join(pilot) + "\n")
    (ITEMS / "variance.txt").write_text("\n".join(variance) + "\n")
    keys = [x["key"] for x in out]
    print(f"{len(out)} items; key balance {dict((k, keys.count(k)) for k in LETTERS)}")
    print("domains", {d: sum(1 for x in out if x["domain"] == d) for d in sorted({x['domain'] for x in out})})


if __name__ == "__main__":
    main()
