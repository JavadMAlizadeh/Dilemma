"""Analysis of the official benchmark (Dilemma 1.1.0 on HLE-Verified), as pre-registered in
benchmark/OFFICIAL.md. Frozen with it: any later change is a deviation and is listed there.

    benchmark/.venv/bin/python -I benchmark/analyze_official.py
    benchmark/.venv/bin/python -I benchmark/analyze_official.py --s hle-pilot --md102 hle-pilot --md110 hle-pilot-110 \
        --items hle_pilot --out pilot-check     # the same analysis on the pilot runs, to test the script

Reads benchmark/runs/<run>/units/{S,MD}/*__r1.json and writes, under benchmark/results/<out>/:
  summary.md   every number the paper reports, with the pre-registered tests
  items.csv    per item: subset, domain, and correct or not per condition (ids only, no question text)
Nothing written here quotes an HLE question, so results/ can be public.
"""

import argparse
import itertools
import json
import math
import re
from collections import Counter
from pathlib import Path

import numpy as np
import pandas as pd
from scipy import stats
from statsmodels.stats.contingency_tables import mcnemar
from statsmodels.stats.multitest import multipletests

ROOT = Path(__file__).resolve().parent
B = 10_000  # bootstrap resamples
SEED = 20261222
MARGIN = 0.05  # H5 non-inferiority margin, 5 percentage points
MIN_BAND = 10  # H7: a label band is tested only with at least this many items
MIN_CLASS = 10  # H6: needs at least this many right and this many wrong debate answers
# A provider refusing the item (Anthropic's usage policy, or an ACP "refusal" stop).
REFUSAL = re.compile(r"legal/aup|can(?:'|’)t help with this|declined to answer", re.I)
SEATS = ("A", "B", "C")
rng = np.random.default_rng(SEED)


# ---------------------------------------------------------------- loading


def load(run: str, cond: str) -> dict:
    out = {}
    for f in sorted((ROOT / "runs" / run / "units" / cond).glob("*__r1.json")):
        r = json.loads(f.read_text())
        out[r["item"]] = r
    return out


def plurality(answers, tie_break=()):
    c = Counter(a for a in answers if a)
    if not c:
        return None
    top = max(c.values())
    tied = sorted(a for a, n in c.items() if n == top)
    if len(tied) == 1:
        return tied[0]
    for t in tie_break:
        if t in tied:
            return t
    return tied[0]


def pair_agreement(answers):
    pairs = list(itertools.combinations(answers, 2))
    return sum(1 for a, b in pairs if a and a == b) / len(pairs)


def debate_answer(rec):
    """The debate's answer: the chair's conclusion, else the final-round plurality (counted)."""
    if rec.get("conclusionAnswer"):
        return rec["conclusionAnswer"], "conclusion"
    return rec["rounds"][-1]["plurality"], "fallback"


def final_consensus(rec):
    for m in rec.get("maps", []):
        if m.get("stage") == "final" and isinstance(m.get("consensus"), (int, float)):
            return float(m["consensus"])
    return None


def refused(rec):
    return rec is not None and rec.get("status") != "ok" and bool(REFUSAL.search(rec.get("error") or ""))


# ---------------------------------------------------------------- statistics


def boot_ci(values):
    values = np.asarray(values, dtype=float)
    n = len(values)
    idx = rng.integers(0, n, size=(B, n))
    est = values[idx].mean(axis=1)
    return float(np.percentile(est, 2.5)), float(np.percentile(est, 97.5))


def paired(a, b):
    """Accuracy difference a - b over the same items: exact McNemar p and bootstrap 95% CI."""
    a, b = np.asarray(a, dtype=int), np.asarray(b, dtype=int)
    n01 = int(((a == 0) & (b == 1)).sum())
    n10 = int(((a == 1) & (b == 0)).sum())
    p = mcnemar([[0, n01], [n10, 0]], exact=True).pvalue if n01 + n10 else 1.0
    lo, hi = boot_ci(a - b)
    return {"diff": float((a - b).mean()), "lo": lo, "hi": hi, "p": float(p), "a_only": n10, "b_only": n01}


def wilson(k, n, z=1.959963984540054):
    if n == 0:
        return float("nan"), float("nan")
    p = k / n
    d = 1 + z * z / n
    c = (p + z * z / (2 * n)) / d
    h = z * math.sqrt(p * (1 - p) / n + z * z / (4 * n * n)) / d
    return c - h, c + h


def _midrank(x):
    order = np.argsort(x, kind="mergesort")
    xs = x[order]
    n = len(x)
    t = np.zeros(n)
    i = 0
    while i < n:
        j = i
        while j < n and xs[j] == xs[i]:
            j += 1
        t[i:j] = 0.5 * (i + j - 1) + 1
        i = j
    out = np.empty(n)
    out[order] = t
    return out


def delong(y, scores):
    """AUROCs of several scores on the same items and DeLong's covariance (Sun & Xu 2014)."""
    y = np.asarray(y, dtype=int)
    pos, neg = np.where(y == 1)[0], np.where(y == 0)[0]
    m, n = len(pos), len(neg)
    aucs, v01, v10 = [], [], []
    for s in scores:
        s = np.asarray(s, dtype=float)
        tx, ty, tz = _midrank(s[pos]), _midrank(s[neg]), _midrank(np.concatenate([s[pos], s[neg]]))
        auc = (tz[:m].sum() - m * (m + 1) / 2) / (m * n)
        aucs.append(auc)
        v01.append((tz[:m] - tx) / n)
        v10.append(1 - (tz[m:] - ty) / m)
    cov = np.cov(np.array(v01)) / m + np.cov(np.array(v10)) / n
    return np.array(aucs), np.atleast_2d(cov)


def delong_diff(y, a, b):
    aucs, cov = delong(y, [a, b])
    var = cov[0, 0] + cov[1, 1] - 2 * cov[0, 1]
    d = aucs[0] - aucs[1]
    se = math.sqrt(var) if var > 0 else float("nan")
    z = d / se if se and not math.isnan(se) else float("nan")
    p = 2 * stats.norm.sf(abs(z)) if not math.isnan(z) else float("nan")
    return {"auc_a": float(aucs[0]), "auc_b": float(aucs[1]), "diff": float(d), "lo": d - 1.959964 * se, "hi": d + 1.959964 * se, "p": float(p)}


def auc_ci(y, s):
    aucs, cov = delong(y, [s])
    se = math.sqrt(cov[0, 0])
    return float(aucs[0]), float(aucs[0] - 1.959964 * se), float(aucs[0] + 1.959964 * se)


def pct(x):
    return "—" if x is None or (isinstance(x, float) and math.isnan(x)) else f"{100 * x:.1f}"


def pp(x):
    return "—" if x is None or (isinstance(x, float) and math.isnan(x)) else f"{100 * x:+.1f}"


# ---------------------------------------------------------------- analysis


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--s", default="official", help="run holding the S units")
    ap.add_argument("--md102", default="official", help="run holding MD as Dilemma 1.0.2")
    ap.add_argument("--md110", default="official-110", help="run holding MD as Dilemma 1.1.0")
    ap.add_argument("--items", default="hle_order", help="item list under benchmark/items/")
    ap.add_argument("--data", default="hle_mc.jsonl")
    ap.add_argument("--out", default="official")
    a = ap.parse_args()

    ids = [l.strip() for l in (ROOT / "items" / f"{a.items}.txt").read_text().splitlines() if l.strip()]
    meta = {}
    for line in (ROOT / "data" / a.data).read_text().splitlines():
        r = json.loads(line)
        meta[r["id"]] = {"key": r["key"], "subset": r.get("subset", "gold"), "domain": r.get("domain", "")}
    S, M2, M1 = load(a.s, "S"), load(a.md102, "MD"), load(a.md110, "MD")

    lines = []
    say = lambda s="": lines.append(s)  # noqa: E731

    # ---- items: the refusal rule, then failures and missing units
    dropped = [i for i in ids if any(refused(d.get(i)) for d in (S, M2, M1))]
    items = [i for i in ids if i not in dropped]
    status = {}
    for name, d in (("S", S), ("MD 1.0.2", M2), ("MD 1.1.0", M1)):
        missing = [i for i in items if i not in d]
        failed = [i for i in items if i in d and d[i].get("status") != "ok"]
        status[name] = (missing, failed)
    key = {i: meta[i]["key"] for i in items}

    say(f"# Official benchmark: results ({a.out})")
    say()
    say(f"Runs: S `{a.s}`, MD 1.0.2 `{a.md102}`, MD 1.1.0 `{a.md110}`; items `{a.items}` ({len(ids)}). "
        f"Analysis `analyze_official.py`, bootstrap B = {B}, seed {SEED}. Pre-registered in `OFFICIAL.md`.")
    say()
    say("## Items")
    say()
    say(f"- Listed: {len(ids)}. Dropped by the refusal rule (a provider refused the item in any condition): {len(dropped)}"
        + (f" ({', '.join(dropped)})" if dropped else "") + f". Analysed: {len(items)}.")
    for name, (missing, failed) in status.items():
        say(f"- {name}: units missing {len(missing)}, failed after the retries {len(failed)} (both count as wrong)"
            + (f": {', '.join(missing + failed)}" if missing or failed else "") + ".")
    say()

    # ---- correctness per condition (failed or missing = wrong)
    def s_answer(i, seat):
        r = S.get(i)
        if not r or r.get("status") != "ok":
            return None
        return next((x.get("answer") for x in r.get("samples", []) if x["seat"] == seat), None)

    def ok(d, i):
        return i in d and d[i].get("status") == "ok"

    corr = {f"S-{s}": [int(s_answer(i, s) == key[i]) for i in items] for s in SEATS}
    s_acc = {s: float(np.mean(corr[f"S-{s}"])) if items else float("nan") for s in SEATS}
    best = sorted(SEATS, key=lambda s: (-s_acc[s], s))[0]
    corr["S-best"] = corr[f"S-{best}"]
    src = Counter()
    for name, d in (("MD 1.0.2", M2), ("MD 1.1.0", M1)):
        col = []
        for i in items:
            if ok(d, i):
                ans, how = debate_answer(d[i])
                src[(name, how)] += 1
                col.append(int(ans == key[i]))
            else:
                col.append(0)
        corr[name] = col

    def blind_answers(i):
        rd = M1[i]["rounds"][0]
        return [rd["answers"].get(s) for s in SEATS]

    corr["Blind vote"] = [int(ok(M1, i) and plurality(blind_answers(i), [blind_answers(i)[SEATS.index(best)]]) == key[i]) for i in items]

    say("## Accuracy")
    say()
    say(f"Best single seat (highest S accuracy, ties to A): **{best}**.")
    say()
    say("| Condition | Correct | Accuracy % | 95% CI |")
    say("| --- | --- | --- | --- |")
    for name in ["S-A", "S-B", "S-C", "Blind vote", "MD 1.0.2", "MD 1.1.0"]:
        v = corr[name]
        lo, hi = wilson(sum(v), len(v))
        say(f"| {name} | {sum(v)}/{len(v)} | {pct(np.mean(v) if v else float('nan'))} | {pct(lo)}–{pct(hi)} |")
    say()
    say("Debate answers taken from the conclusion / from the final-round plurality: "
        + "; ".join(f"{n} {src[(n, 'conclusion')]} / {src[(n, 'fallback')]}" for n in ("MD 1.0.2", "MD 1.1.0")) + ".")
    say()

    # ---- H5
    say("## H5: 1.1.0 is no worse than 1.0.2, with fewer calls")
    say()
    h = paired(corr["MD 1.1.0"], corr["MD 1.0.2"])
    both = [i for i in items if ok(M1, i) and ok(M2, i)]
    c1 = np.array([M1[i]["calls"] for i in both], dtype=float)
    c2 = np.array([M2[i]["calls"] for i in both], dtype=float)
    cdiff = c1 - c2
    clo, chi = boot_ci(cdiff) if len(both) else (float("nan"), float("nan"))
    acc_ok = h["lo"] > -MARGIN
    calls_ok = len(both) > 0 and chi < 0
    say(f"- Accuracy, 1.1.0 − 1.0.2: {pp(h['diff'])} points, 95% CI {pp(h['lo'])} to {pp(h['hi'])} "
        f"(only 1.1.0 right {h['a_only']}, only 1.0.2 right {h['b_only']}; exact McNemar p = {h['p']:.3f}). "
        f"Margin −{100 * MARGIN:.0f} points: lower bound {'above' if acc_ok else 'not above'} it.")
    if len(both):
        say(f"- Calls per item (all calls, maps included; {len(both)} items with both units ok): 1.1.0 {c1.mean():.2f}, 1.0.2 {c2.mean():.2f}; "
            f"difference {cdiff.mean():+.2f}, 95% CI {clo:+.2f} to {chi:+.2f}.")
    say(f"- **H5 {'supported' if acc_ok and calls_ok else 'not supported'}** "
        f"(needs both: the accuracy CI's lower bound above −{100 * MARGIN:.0f} points, and the calls CI's upper bound below 0).")
    say()

    # ---- H6
    say("## H6: the chair's final consensus predicts a right group answer better than counted agreement")
    say()

    def signal_rows(d, blind):
        rows = []
        for i in items:
            if not ok(d, i):
                continue
            r = d[i]
            fc = final_consensus(r)
            if fc is None:
                continue
            ans, _ = debate_answer(r)
            rows.append({
                "item": i,
                "y": int(ans == key[i]),
                "chair": fc,
                "first": pair_agreement([r["rounds"][0]["answers"].get(s) for s in SEATS]),
                "last": pair_agreement([r["rounds"][-1]["answers"].get(s) for s in SEATS]),
                "skipped": bool(r.get("skipped")),
            })
        return pd.DataFrame(rows)

    def h6(df, first_name):
        n_right, n_wrong = int(df["y"].sum()) if len(df) else 0, int((1 - df["y"]).sum()) if len(df) else 0
        say(f"Items with a final map: {len(df)} (right {n_right}, wrong {n_wrong}).")
        if n_right < MIN_CLASS or n_wrong < MIN_CLASS:
            say(f"Fewer than {MIN_CLASS} right or wrong answers: not testable.")
            return None
        say()
        say("| Signal | AUROC | 95% CI |")
        say("| --- | --- | --- |")
        for col, label in (("chair", "Chair's final consensus"), ("first", first_name), ("last", "Counted agreement, last round")):
            auc, lo, hi = auc_ci(df["y"], df[col])
            say(f"| {label} | {auc:.3f} | {lo:.3f}–{hi:.3f} |")
        tests = [delong_diff(df["y"], df["chair"], df[c]) for c in ("first", "last")]
        adj = multipletests([t["p"] for t in tests], method="holm")[1]
        say()
        for t, pa, label in zip(tests, adj, (first_name, "last round")):
            say(f"- Chair − {label}: {t['diff']:+.3f} (95% CI {t['lo']:+.3f} to {t['hi']:+.3f}), DeLong p = {t['p']:.4f}, Holm-adjusted {pa:.4f}.")
        return all(t["diff"] > 0 for t in tests) and all(pa < 0.05 for pa in adj)

    say("### Dilemma 1.1.0 (the test)")
    say()
    r6 = h6(signal_rows(M1, True), "Counted agreement, blind round")
    say()
    say(f"**H6 {'supported' if r6 else ('not testable' if r6 is None else 'not supported')}** "
        "(needs the chair's AUROC above both counted measures, each difference significant after Holm).")
    say()
    say("### Dilemma 1.0.2 (exploratory)")
    say()
    h6(signal_rows(M2, False), "Counted agreement, round 1 (not blind)")
    say()

    # ---- H7
    say("## H7: the reliability label is calibrated (Dilemma 1.1.0)")
    say()
    lab, gaps = [], Counter()
    for i in items:
        if not ok(M1, i):
            continue
        r = M1[i]
        ans, _ = debate_answer(r)
        if r.get("label"):
            lab.append({"item": i, "percent": r["label"]["percent"], "consensus": r["label"]["consensus"],
                        "y": int(ans == key[i]), "skipped": bool(r.get("skipped"))})
        else:
            gaps[str(r.get("labelGap"))] += 1
    L = pd.DataFrame(lab)
    say(f"Debates with a label: {len(L)}; without one: {sum(gaps.values())}" + (f" ({dict(gaps)})" if gaps else "") + ".")
    say()
    verdicts = []
    if len(L):
        say("| Band (stated share) | Items | Right | Observed % | Wilson 95% CI | Stated share inside? |")
        say("| --- | --- | --- | --- | --- | --- |")
        for pc, g in sorted(L.groupby("percent"), key=lambda x: -x[0]):
            k, n = int(g["y"].sum()), len(g)
            lo, hi = wilson(k, n)
            inside = lo <= pc / 100 <= hi
            tested = n >= MIN_BAND
            if tested:
                verdicts.append(inside)
            say(f"| {pc}% | {n} | {k} | {pct(k / n)} | {pct(lo)}–{pct(hi)} | {('yes' if inside else 'no') if tested else f'not tested (n < {MIN_BAND})'} |")
        ece = float(np.sum([len(g) / len(L) * abs(g["y"].mean() - pc / 100) for pc, g in L.groupby("percent")]))
        brier = float(np.mean((L["percent"] / 100 - L["y"]) ** 2))
        say()
        say(f"Expected calibration error {100 * ece:.1f} points; Brier score {brier:.3f} (descriptive).")
        sk = L[L["skipped"]]
        say(f"Skipped debates with a label: {len(sk)} ({int(sk['y'].sum()) if len(sk) else 0} right); they are included above.")
    say()
    r7 = None if not verdicts else all(verdicts)
    say(f"**H7 {'supported' if r7 else ('not testable' if r7 is None else 'not supported')}** "
        f"(needs every band with at least {MIN_BAND} items to contain its stated share in the Wilson 95% CI).")
    say()

    # ---- descriptive: cost, skip, shared mistakes, corrections lost
    say("## Cost (descriptive)")
    say()
    say("| Condition | Units ok | Calls per item | Answer calls per item | Minutes per item (median) |")
    say("| --- | --- | --- | --- | --- |")
    for name, d in (("S (three seats)", S), ("MD 1.0.2", M2), ("MD 1.1.0", M1)):
        rs = [d[i] for i in items if ok(d, i)]
        if not rs:
            say(f"| {name} | 0 | — | — | — |")
            continue
        calls = np.mean([r["calls"] for r in rs])
        ans_calls = np.mean([sum(1 for t in r.get("turns", []) if t["kind"] in ("speech", "conclusion")) for r in rs]) if "MD" in name else calls
        say(f"| {name} | {len(rs)} | {calls:.2f} | {ans_calls:.2f} | {np.median([r['ms'] for r in rs]) / 60000:.2f} |")
    say()

    say("## The skip (Dilemma 1.1.0, descriptive)")
    say()
    skipped = [i for i in items if ok(M1, i) and M1[i].get("skipped")]
    offered = [i for i in items if ok(M1, i) and M1[i].get("skipOffer")]
    sk_right = sum(corr["MD 1.1.0"][items.index(i)] for i in skipped)
    shared = [i for i in skipped if len(set(blind_answers(i))) == 1 and blind_answers(i)[0] != key[i]]
    lost = [i for i in skipped if ok(M2, i) and corr["MD 1.0.2"][items.index(i)] == 1 and corr["MD 1.1.0"][items.index(i)] == 0]
    gained = [i for i in skipped if ok(M2, i) and corr["MD 1.0.2"][items.index(i)] == 0 and corr["MD 1.1.0"][items.index(i)] == 1]
    say(f"- Offered {len(offered)}, taken {len(skipped)} of {sum(ok(M1, i) for i in items)} debates; skipped debates right: {sk_right}/{len(skipped)}.")
    say(f"- Shared mistakes (all three blind answers the same wrong letter) among skipped debates: {len(shared)}.")
    say(f"- Corrections the skip lost (N11): on skipped items, 1.0.2's full debate right and 1.1.0 wrong: {len(lost)}; the reverse: {len(gained)}.")
    full = [i for i in items if ok(M2, i)]
    fixed = [i for i in full if len(set(r1 := [M2[i]["rounds"][0]["answers"].get(s) for s in SEATS])) == 1 and r1[0] and r1[0] != key[i]
             and corr["MD 1.0.2"][items.index(i)] == 1]
    say(f"- In 1.0.2, items where all three round-1 answers were the same wrong letter and the debate still ended right: {len(fixed)}.")
    say()

    # ---- descriptive comparisons, no hypothesis
    say("## Other comparisons (descriptive, not hypotheses)")
    say()
    for x, y in (("MD 1.1.0", "S-best"), ("MD 1.0.2", "S-best"), ("MD 1.1.0", "Blind vote")):
        t = paired(corr[x], corr[y])
        say(f"- {x} − {y}: {pp(t['diff'])} points (95% CI {pp(t['lo'])} to {pp(t['hi'])}; exact McNemar p = {t['p']:.3f}).")
    say()

    # ---- exploratory
    say("## Exploratory")
    say()
    letter_skip = [i for i in items if ok(M1, i) and len(set(blind_answers(i))) == 1 and blind_answers(i)[0]]
    agree = len(set(letter_skip) & set(skipped))
    alt = [int((blind_answers(i)[0] if i in letter_skip else debate_answer(M1[i])[0]) == key[i]) if ok(M1, i) else 0 for i in items]
    say(f"- Skip by exact blind letters instead of the chair's map: {len(letter_skip)} items (both rules: {agree}); "
        f"accuracy with that answer on those items and 1.1.0's answer elsewhere: {pct(np.mean(alt))}%.")
    for sub in sorted({meta[i]["subset"] for i in items}):
        idx = [k for k, i in enumerate(items) if meta[i]["subset"] == sub]
        say(f"- Subset {sub} ({len(idx)} items): " + ", ".join(f"{n} {pct(np.mean([corr[n][k] for k in idx]))}%" for n in ("S-best", "MD 1.0.2", "MD 1.1.0")) + ".")
    tools = Counter()
    for run in {a.s, a.md102, a.md110}:
        f = ROOT / "runs" / run / "calls.jsonl"
        if f.exists():
            for line in f.read_text().splitlines():
                r = json.loads(line)
                if r.get("item") in key and r.get("tools"):
                    tools[(run, r["provider"])] += 1
    say(f"- Calls in which a provider used a tool: {sum(tools.values())}" + (f" ({ {f'{k[0]}/{k[1]}': v for k, v in tools.items()} })" if tools else "") + ".")
    say()

    out = ROOT / "results" / a.out
    out.mkdir(parents=True, exist_ok=True)
    (out / "summary.md").write_text("\n".join(lines) + "\n")
    pd.DataFrame({"item": items, "subset": [meta[i]["subset"] for i in items], "domain": [meta[i]["domain"] for i in items],
                  **{k: corr[k] for k in ["S-A", "S-B", "S-C", "Blind vote", "MD 1.0.2", "MD 1.1.0"]}}).to_csv(out / "items.csv", index=False)
    print("\n".join(lines))


if __name__ == "__main__":
    main()
