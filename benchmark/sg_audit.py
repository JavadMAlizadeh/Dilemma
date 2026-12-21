"""Key audit of SuperGPQA hard (round 2), blind to the seats' answers.

    benchmark/.venv/bin/python -I benchmark/sg_audit.py --items sg_audit            # status, check sheet
    benchmark/.venv/bin/python -I benchmark/sg_audit.py --items sg_order --take N   # the test list

1. A strong model that is not a seat answers each candidate with the S prompt
   (configs/sg-audit.json, run "sg-audit").
2. An item is flagged when that answer differs from the key or has no letter.
3. Claude checks each flagged item from the question and options alone and records a verdict in
   items/sg_audit_verdicts.tsv (id, verdict):
     keep          the key is right
     wrong-key     another option is right
     multiple      more than one option is defensible
     missing-info  the question needs something it doesn't give (a figure, a table, data)
     unanswerable  ill-posed in another way
   Every verdict other than keep drops the item. Unflagged items are kept unchecked.
   The reasons, which quote the questions, stay in data/sg_audit_notes.md (gitignored).
4. --take N writes items/sg_test.txt: the first N kept items in the order of the given list,
   and refuses while any item before the N-th is unaudited or flagged without a verdict.

The check sheet (data/sg_audit_check.md, gitignored) shows only the question, the options, the
key and the audit model's reply: never a seat's answer.
"""

import argparse
import collections
import json
from pathlib import Path

ROOT = Path(__file__).resolve().parent
DATA = ROOT / "data"
ITEMS = ROOT / "items"
VERDICTS = ITEMS / "sg_audit_verdicts.tsv"
KINDS = {"keep", "wrong-key", "multiple", "missing-info", "unanswerable"}


def load_verdicts() -> dict[str, str]:
    out: dict[str, str] = {}
    if not VERDICTS.exists():
        return out
    for line in VERDICTS.read_text().splitlines():
        if not line.strip() or line.startswith("#"):
            continue
        item, verdict = line.split("\t")[:2]
        assert verdict in KINDS, (item, verdict)
        assert item not in out, item
        out[item] = verdict
    return out


def main() -> None:
    ap = argparse.ArgumentParser()
    ap.add_argument("--items", default="sg_audit")
    ap.add_argument("--run", default="sg-audit")
    ap.add_argument("--take", type=int)
    a = ap.parse_args()

    pool = {x["id"]: x for x in (json.loads(l) for l in open(DATA / "supergpqa_hard.jsonl", encoding="utf-8") if l.strip())}
    ids = (ITEMS / f"{a.items}.txt").read_text().split()
    verdicts = load_verdicts()
    units = ROOT / "runs" / a.run / "units" / "S"

    status: dict[str, str] = {}
    replies: dict[str, dict] = {}
    for i in ids:
        f = units / f"{i}__r1.json"
        u = json.loads(f.read_text()) if f.exists() else None
        if not u or u.get("status") != "ok":
            status[i] = "unaudited"
            continue
        s = u["samples"][0]
        replies[i] = s
        if s.get("answer") == pool[i]["key"]:
            status[i] = "kept"
        elif i in verdicts:
            status[i] = "kept" if verdicts[i] == "keep" else f"dropped:{verdicts[i]}"
        else:
            status[i] = "to-check"

    counts = collections.Counter(status.values())
    audited = len(ids) - counts["unaudited"]
    flagged = sum(1 for i in ids if i in replies and replies[i].get("answer") != pool[i]["key"])
    print(f"{a.items}: {len(ids)} items, {audited} audited, {flagged} flagged; {dict(sorted(counts.items()))}")

    todo = [i for i in ids if status[i] == "to-check"]
    sheet = [f"# Key audit check sheet ({a.items}): {len(todo)} flagged items without a verdict\n"]
    for n, i in enumerate(todo, 1):
        x, s = pool[i], replies[i]
        opts = "\n".join(f"{k}) {v}" for k, v in x["choices"].items())
        sheet.append(
            f"## {n}. {i}\n{x['domain']} · {x['subdomain']}\n\n{x['question']}\n\n{opts}\n\n"
            f"**Key: {x['key']}** · audit model: {s.get('answer') or 'no letter'}\n\n"
            f"<details><summary>Audit model's reply</summary>\n\n{s.get('text', '')}\n\n</details>\n"
        )
    (DATA / "sg_audit_check.md").write_text("\n".join(sheet), encoding="utf-8")
    print(f"check sheet: data/sg_audit_check.md ({len(todo)} items)")

    if a.take:
        kept: list[str] = []
        for i in ids:
            if len(kept) == a.take:
                break
            if status[i] in ("unaudited", "to-check"):
                raise SystemExit(f"--take {a.take}: {i} is {status[i]}, before the {a.take}th kept item")
            if status[i] == "kept":
                kept.append(i)
        if len(kept) < a.take:
            raise SystemExit(f"--take {a.take}: only {len(kept)} kept items in {a.items}")
        (ITEMS / "sg_test.txt").write_text("\n".join(kept) + "\n")
        print(f"items/sg_test.txt: {len(kept)} items")


if __name__ == "__main__":
    main()
