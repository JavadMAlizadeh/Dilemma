"""Builds the candidate item pools for the official benchmark (round 2).

    benchmark/.venv/bin/python -I benchmark/prepare_round2.py

Two candidates, both ten-option multiple choice (chance 10%), each piloted on 30 items:

SuperGPQA, "hard" tier (m-a-p/SuperGPQA on Hugging Face, ODC-BY)
  reads  data/supergpqa/SuperGPQA-all.jsonl
  writes data/supergpqa_hard.jsonl, items/sg_pilot.txt
  The release's own hard tier, items with exactly ten options, options in the release's order.

MMLU-Pro-Clean, TheoremQA and SciBench items (github.com/adamallcock/mmlu-pro-clean v1.3.1, MIT;
a derivative of TIGER-Lab/MMLU-Pro, MIT, with 1,343 broken items removed)
  reads  data/mmlu_pro_clean/cleaned.jsonl
  writes data/mmlupro_hard.jsonl, items/mp_pilot.txt
  The items MMLU-Pro's authors added from TheoremQA and SciBench (college-level problems),
  with exactly ten options. Defined from the source field alone, before any model saw them.

HLE-Verified, Gold subset (skylenage-ai/HLE-Verified on Hugging Face, revision 0bc8364;
CC BY 4.0 per its mirror and paper; built on HLE, cais/hle, MIT; keep HLE's canary string)
  reads  data/hle_verified/Gold_subset.part0*.parquet
  writes data/hle_gold_mc.jsonl, items/hle_pilot.txt
  Gold items (verified, no revision needed) that are multiple choice, have no image, and have
  5 to 10 options (A to J, the letters the answer reader takes). The options are split from the
  question's "Answer Choices:" block. Defined from these fields alone, before any model saw them.

Chosen (2026-12-20): SuperGPQA hard, with a key audit before the run. The test candidates are
the hard pool minus the pilot items, in a fixed random order (seed 20261221):
  writes items/sg_order.txt (every candidate, in audit order), items/sg_audit.txt (the first 250)
The test takes the first N items in this order that pass the audit (sg_audit.py).

data/ is gitignored (it quotes the questions); the item lists hold ids only, so they can be
public. Pilot items are never used in the test.
"""

import collections
import json
import random
import re
from pathlib import Path

ROOT = Path(__file__).resolve().parent
DATA = ROOT / "data"
ITEMS = ROOT / "items"
LETTERS = "ABCDEFGHIJ"
SEED = 20261220
PILOT = 30
ORDER_SEED = 20261221
AUDIT_FIRST = 250


def write(name: str, pilot_name: str, out: list[dict]) -> None:
    ids = [x["id"] for x in out]
    assert len(set(ids)) == len(ids)
    with open(DATA / name, "w", encoding="utf-8") as f:
        for item in out:
            f.write(json.dumps(item, ensure_ascii=False) + "\n")
    pilot = random.Random(SEED).sample(ids, PILOT)
    (ITEMS / pilot_name).write_text("\n".join(pilot) + "\n")
    keys = collections.Counter(x["key"] for x in out)
    by_id = {x["id"]: x for x in out}
    print(f"{name}: {len(out)} items; key balance {dict(sorted(keys.items()))}")
    print("  domains", collections.Counter(x["domain"] for x in out).most_common())
    print("  pilot domains", collections.Counter(by_id[i]["domain"] for i in pilot).most_common())


def supergpqa() -> None:
    rows = [json.loads(l) for l in open(DATA / "supergpqa" / "SuperGPQA-all.jsonl", encoding="utf-8") if l.strip()]
    assert len(rows) == 26529, len(rows)
    out = []
    for r in rows:
        if r["difficulty"] != "hard" or len(r["options"]) != 10:
            continue
        key = r["answer_letter"].strip()
        assert key in LETTERS and r["options"][LETTERS.index(key)].strip() == r["answer"].strip(), r["uuid"]
        out.append(
            {
                "id": r["uuid"],
                "domain": r["discipline"],
                "subdomain": f'{r["field"]} / {r["subfield"]}',
                "question": r["question"].strip(),
                "choices": dict(zip(LETTERS, (o.strip() for o in r["options"]))),
                "key": key,
            }
        )
    write("supergpqa_hard.jsonl", "sg_pilot.txt", out)


def supergpqa_order() -> None:
    ids = [json.loads(l)["id"] for l in open(DATA / "supergpqa_hard.jsonl", encoding="utf-8") if l.strip()]
    pilot = set((ITEMS / "sg_pilot.txt").read_text().split())
    rest = sorted(i for i in ids if i not in pilot)
    assert len(rest) == len(ids) - PILOT
    random.Random(ORDER_SEED).shuffle(rest)
    (ITEMS / "sg_order.txt").write_text("\n".join(rest) + "\n")
    (ITEMS / "sg_audit.txt").write_text("\n".join(rest[:AUDIT_FIRST]) + "\n")
    print(f"sg_order.txt: {len(rest)} candidates; sg_audit.txt: the first {AUDIT_FIRST}")


def hle_verified() -> None:
    import pandas as pd  # pyarrow too

    parts = sorted((DATA / "hle_verified").glob("Gold_subset.part0*.parquet"))
    assert len(parts) == 5, parts
    rows = [json.loads(x) for f in parts for x in pd.read_parquet(f)["json"]]
    assert len(rows) == 668, len(rows)
    out, skipped = [], collections.Counter()
    for r in rows:
        assert r["Verified_Classes"] == "Gold subset"
        if r["answer_type"] != "multipleChoice" or r["image"]:
            continue
        stem, sep, block = r["question"].rpartition("Answer Choices:")
        assert sep, r["id"]
        marks = list(re.finditer(r"(?m)^\s*([A-Z])\.\s", block))
        letters = "".join(m.group(1) for m in marks)
        if not 5 <= len(letters) <= 10:
            skipped[f"{len(letters)} options"] += 1
            continue
        if letters != LETTERS[: len(letters)]:
            skipped["letters not in order"] += 1
            continue
        texts = [block[m.end() : (marks[k + 1].start() if k + 1 < len(marks) else len(block))].strip() for k, m in enumerate(marks)]
        key = r["answer"].strip()
        assert key in letters and all(texts), r["id"]
        out.append(
            {
                "id": f'hle-{r["id"]}',
                "domain": r["category"],
                "subdomain": r["raw_subject"],
                "question": stem.strip(),
                "choices": dict(zip(letters, texts)),
                "key": key,
            }
        )
    print(f"HLE-Verified Gold: {len(rows)} items; skipped among text-only multiple choice: {dict(skipped)}")
    write("hle_gold_mc.jsonl", "hle_pilot.txt", out)


def mmlupro() -> None:
    rows = [json.loads(l) for l in open(DATA / "mmlu_pro_clean" / "cleaned.jsonl", encoding="utf-8") if l.strip()]
    assert len(rows) == 10689, len(rows)
    out = []
    for r in rows:
        if not r["src"].startswith(("theoremQA", "scibench")) or len(r["options"]) != 10:
            continue
        key = r["answer"].strip()
        assert key == LETTERS[r["answer_index"]], r["question_id"]
        out.append(
            {
                "id": f'mmlupro-{r["question_id"]}',
                "domain": r["category"],
                "subdomain": r["src"],
                "question": r["question"].strip(),
                "choices": dict(zip(LETTERS, (str(o).strip() for o in r["options"]))),
                "key": key,
            }
        )
    write("mmlupro_hard.jsonl", "mp_pilot.txt", out)


if __name__ == "__main__":
    supergpqa()
    supergpqa_order()
    mmlupro()
    hle_verified()
