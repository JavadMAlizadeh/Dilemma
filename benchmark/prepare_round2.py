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

data/ is gitignored (it quotes the questions); the item lists hold ids only, so they can be
public. Pilot items are never used in the test.
"""

import collections
import json
import random
from pathlib import Path

ROOT = Path(__file__).resolve().parent
DATA = ROOT / "data"
ITEMS = ROOT / "items"
LETTERS = "ABCDEFGHIJ"
SEED = 20261220
PILOT = 30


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
    mmlupro()
