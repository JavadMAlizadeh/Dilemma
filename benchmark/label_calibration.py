"""Dilemma 1.1.0, feature 16: calibration of the reliability label on the saved round 1 data.

    benchmark/.venv/bin/python -I benchmark/label_calibration.py main

The label tells the user how often groups were right when the chair rated the group's final
consensus in the same band. It is calibrated here on the round 1 GPQA-Diamond logs, which are
development data (plan, Phase 2, task 16); the official benchmark tests it on new questions (H7).

Cases: every mixed-vendor debate with a chair's final map, as concluded by each chair:
  MD    three vendors debating, chaired by seat A (Claude Haiku)
  MDP   the same with characters, chaired by seat A
  SWAP  each MD transcript mapped and concluded again by seat B (Codex) and seat C (Gemini)
A case is right when that chair's conclusion gives the key's letter (MD and MDP fall back to the
last round's plurality, as in analyze.py). The cases are not independent: SWAP re-reads the MD
debates, and MDP debates the same questions, so the intervals below are optimistic.

HD (three copies of one model) is reported but left out: there the chair's number does not tell
right from wrong (free check, r2_saved_check.md), so the product never shows the label for it.

Writes benchmark/results/<run>/label_calibration.md and label_calibration.json (scores only, no
question text). The extension copies the bands from the JSON into src/shared/reliability.ts, and
its tests check that the two match. Not part of the frozen round 1 protocol.
"""

import argparse
import json
import math
import sys
from collections import defaultdict
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent))  # -I leaves the script's folder off the path
from analyze import ROOT, debate_answer, load

# Lower edges of the bands, chosen coarse because GPQA gave few wrong answers
# (14 in MD): below 80, 80 to 89, 90 and above.
EDGES = [80, 90]
SOURCE = "gpqa-diamond-r1"


def wilson(k: int, n: int, z: float = 1.96):
    if n == 0:
        return float("nan"), float("nan")
    p = k / n
    d = 1 + z * z / n
    c = (p + z * z / (2 * n)) / d
    w = z * math.sqrt(p * (1 - p) / n + z * z / (4 * n * n)) / d
    return c - w, c + w


def final_consensus(maps):
    return next((m.get("consensus") for m in maps or [] if m["stage"] == "final"), None)


def band(x: int) -> int:
    return sum(x >= e for e in EDGES)


def band_name(j: int) -> str:
    lo = 0 if j == 0 else EDGES[j - 1]
    hi = EDGES[j] - 1 if j < len(EDGES) else 100
    return f"{lo}–{hi}"


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("run")
    run = ap.parse_args().run
    out = ROOT / "results" / run
    out.mkdir(parents=True, exist_ok=True)

    cases = defaultdict(list)  # chair set -> [(consensus, right)]
    for cond in ("MD", "MDP", "HD"):
        for r in load(run, cond).values():
            c = final_consensus(r.get("maps"))
            if c is not None:
                cases[f"{cond}, chair {r['chair']}"].append((c, debate_answer(r)[0] == r["key"]))
    for r in load(run, "SWAP").values():
        for ch in r["chairs"]:
            c = final_consensus(ch.get("maps"))
            if c is not None:
                cases[f"SWAP, chair {ch['chair']}"].append((c, ch.get("conclusionAnswer") == r["key"]))

    mixed = [k for k in cases if not k.startswith("HD")]
    pooled = [x for k in mixed for x in cases[k]]

    def table(xs):
        bins = [[0, 0] for _ in range(len(EDGES) + 1)]
        for c, ok in xs:
            bins[band(c)][0] += int(ok)
            bins[band(c)][1] += 1
        return bins

    lines = []
    say = lines.append
    say(f"# Reliability label: calibration on the saved round 1 data (run `{run}`)")
    say("")
    say("Development data for Dilemma 1.1.0, feature 16; exploratory, not pre-registered. "
        "A case is one mixed-vendor debate as concluded by one chair; right = that chair's conclusion gives the key. "
        "Bands of the chair's final consensus (0–100). Intervals: Wilson 95%, treating cases as independent, which they are not "
        "(SWAP re-reads the MD debates), so they are too narrow.")
    say("")
    say("## Pooled (the bands the product shows)")
    say("")
    say("| Chair's final consensus | Cases | Right | Share right | 95% CI |")
    say("| --- | --- | --- | --- | --- |")
    bands = []
    for j, (k, n) in enumerate(table(pooled)):
        lo, hi = wilson(k, n)
        say(f"| {band_name(j)} | {n} | {k} | {100 * k / n:.1f}% | {100 * lo:.1f}–{100 * hi:.1f}% |")
        bands.append({"min": 0 if j == 0 else EDGES[j - 1], "right": k, "cases": n,
                      "low": round(100 * lo), "high": round(100 * hi)})
    say("")
    say("## By chair")
    say("")
    say("| Cases | " + " | ".join(band_name(j) for j in range(len(EDGES) + 1)) + " | All |")
    say("| --- | " + " | ".join("---" for _ in range(len(EDGES) + 2)) + " |")
    for k in sorted(cases):
        t = table(cases[k])
        cell = lambda a: f"{a[0]}/{a[1]} ({100 * a[0] / a[1]:.0f}%)" if a[1] else "—"
        tot = [sum(a[0] for a in t), sum(a[1] for a in t)]
        say(f"| {k}{' (left out)' if k.startswith('HD') else ''} | " + " | ".join(cell(a) for a in t) + f" | {cell(tot)} |")
    say("")
    say("Seats: A = Claude Haiku, B = Codex (gpt-6-luna, low), C = Gemini (gemini-4-hydrogen-low). "
        "The chairs use the scale differently (Haiku rates lower), so the pooled bands average over chairs.")
    say("")

    (out / "label_calibration.md").write_text("\n".join(lines) + "\n")
    data = {"source": SOURCE, "run": run, "questions": len(load(run, "MD")), "cases": len(pooled), "bands": bands}
    (out / "label_calibration.json").write_text(json.dumps(data, indent=2) + "\n")
    print("\n".join(lines))
    print(json.dumps(data, indent=2))


if __name__ == "__main__":
    main()
