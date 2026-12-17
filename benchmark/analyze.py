"""Analysis of a benchmark run, as pre-registered in benchmark/README.md.

    benchmark/.venv/bin/python -I benchmark/analyze.py main [--dilemmas dilemmas] [--variance main]

Reads benchmark/runs/<run>/units/** and writes, under benchmark/results/<run>/:
  summary.md            every number the paper reports, with tests
  items.csv             per item and condition: correct or not (ids only, no question text)
  fig_accuracy_calls.pdf, fig_rounds.pdf
Nothing written here quotes a GPQA question, so results/ can be public.
"""

import argparse
import glob
import itertools
import json
import math
import random
import sys
from collections import Counter, defaultdict
from pathlib import Path

import krippendorff
import numpy as np
import pandas as pd
from scipy import stats
from statsmodels.genmod.cov_struct import Exchangeable
from statsmodels.genmod.families import Binomial
from statsmodels.genmod.generalized_estimating_equations import GEE
from statsmodels.stats.contingency_tables import mcnemar
from statsmodels.stats.multitest import multipletests

ROOT = Path(__file__).resolve().parent
B = 10_000  # bootstrap resamples
rng = np.random.default_rng(20261216)


# ---------------------------------------------------------------- loading


def load(run: str, cond: str, rep: int = 1) -> dict:
    out = {}
    for f in glob.glob(str(ROOT / "runs" / run / "units" / cond / f"*__r{rep}.json")):
        r = json.load(open(f))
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
    return sum(1 for a, b in pairs if a and a == b) / len(pairs) if pairs else None


def debate_answer(rec):
    """The debate's answer: the chair's conclusion, else the final-round plurality."""
    if rec.get("conclusionAnswer"):
        return rec["conclusionAnswer"], "conclusion"
    last = rec["rounds"][-1]
    return last["plurality"], "fallback"


def round_answer(rec, r):
    rd = rec["rounds"][r - 1]
    chair_ans = rd["answers"].get(rec["chair"])
    return plurality(list(rd["answers"].values()), [chair_ans])


# ---------------------------------------------------------------- statistics


def boot_ci(values, fn=np.mean):
    values = np.asarray(values, dtype=float)
    n = len(values)
    idx = rng.integers(0, n, size=(B, n))
    est = np.array([fn(values[i]) for i in idx])
    return float(np.percentile(est, 2.5)), float(np.percentile(est, 97.5))


def paired(a, b):
    """Accuracy difference a-b over items both have: exact McNemar p and bootstrap CI."""
    a, b = np.asarray(a, dtype=int), np.asarray(b, dtype=int)
    n01 = int(((a == 0) & (b == 1)).sum())
    n10 = int(((a == 1) & (b == 0)).sum())
    p = mcnemar([[0, n01], [n10, 0]], exact=True).pvalue if n01 + n10 else 1.0
    lo, hi = boot_ci(a - b)
    return {"diff": float((a - b).mean()), "lo": lo, "hi": hi, "p": float(p), "a_only": n10, "b_only": n01}


def spearman_cluster(df, x, y, cluster):
    rho = stats.spearmanr(df[x], df[y]).statistic
    groups = [g for _, g in df.groupby(cluster)]
    est = []
    for _ in range(2000):
        pick = [groups[i] for i in rng.integers(0, len(groups), len(groups))]
        d = pd.concat(pick)
        if d[x].nunique() > 1 and d[y].nunique() > 1:
            est.append(stats.spearmanr(d[x], d[y]).statistic)
    return float(rho), float(np.percentile(est, 2.5)), float(np.percentile(est, 97.5))


def pct(x):
    return "—" if x is None or (isinstance(x, float) and math.isnan(x)) else f"{100 * x:.1f}"


# ---------------------------------------------------------------- analysis


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("run")
    ap.add_argument("--dilemmas")
    ap.add_argument("--variance", help="run with MD reps 2 and 3")
    ap.add_argument("--out")
    args = ap.parse_args()
    run = args.run
    out = ROOT / "results" / (args.out or run)
    out.mkdir(parents=True, exist_ok=True)
    lines = [f"# Benchmark results: run `{run}`", ""]

    def say(s=""):
        lines.append(s)

    S, SC, HD, MD, MDP, SWAP = (load(run, c) for c in ["S", "SC", "HD", "MD", "MDP", "SWAP"])
    ok = lambda d: {k: v for k, v in d.items() if v["status"] == "ok"}
    S, SC, HD, MD, MDP, SWAP = map(ok, (S, SC, HD, MD, MDP, SWAP))
    items = sorted(S)
    key = {i: S[i]["key"] for i in items}
    domain = {i: S[i].get("domain") for i in items}
    seats = [s["seat"] for s in next(iter(S.values()))["samples"]]
    best = None
    if SC:
        best = Counter(s["seat"] for r in SC.values() for s in r["samples"]).most_common(1)[0][0]

    # ---- accuracy per condition (item-level 0/1) ----
    acc = {}
    fallback = Counter()
    for s in seats:
        acc[f"S-{s}"] = {i: int(next(x for x in S[i]["samples"] if x["seat"] == s)["answer"] == key[i]) for i in items}
    if best:
        for k in (1, 3, 5):
            col = {}
            for i in items:
                if i not in SC:
                    continue
                first = next(x for x in S[i]["samples"] if x["seat"] == best)["answer"]
                samples = [first] + [x["answer"] for x in SC[i]["samples"]]
                col[i] = int(plurality(samples[:k], [first]) == key[i])
            acc[f"SC@{k}"] = col
    for name, d in [("HD", HD), ("MD", MD), ("MDP", MDP)]:
        if not d:
            continue
        col = {}
        for i, r in d.items():
            a, src = debate_answer(r)
            fallback[(name, src)] += 1
            col[i] = int(a == key[i])
        acc[name] = col
        for rr in (1, 2, 3):
            acc[f"{name}-R{rr}vote"] = {i: int(round_answer(r, rr) == key[i]) for i, r in d.items() if len(r["rounds"]) >= rr}
    if SWAP:
        for s in seats:
            col = {}
            for i, r in SWAP.items():
                for c in r["chairs"]:
                    if c["chair"] == s:
                        col[i] = int(c["conclusionAnswer"] == key[i])
            if col:
                acc[f"MD-chair{s}"] = col
        if MD:
            acc[f"MD-chair{next(iter(MD.values()))['chair']}"] = acc["MD"]

    # calls per condition: answer calls only (turns + conclusion) and all calls (incl. maps)
    def calls_of(d, kinds=("speech", "conclusion")):
        return np.mean([sum(1 for t in r["turns"] if t["kind"] in kinds) for r in d.values()]) if d else float("nan")

    calls = {f"S-{s}": 1 for s in seats}
    calls.update({"SC@1": 1, "SC@3": 3, "SC@5": 5})
    for name, d in [("HD", HD), ("MD", MD), ("MDP", MDP)]:
        if d:
            calls[name] = calls_of(d)
            calls[f"{name}-R1vote"], calls[f"{name}-R2vote"], calls[f"{name}-R3vote"] = 3, 6, 9
    all_calls = {name: (np.mean([r["calls"] for r in d.values()]) if d else float("nan")) for name, d in [("HD", HD), ("MD", MD), ("MDP", MDP)]}

    say("## Accuracy (GPQA-Diamond)")
    say()
    say(f"Items with S results: {len(items)}. Best single seat (used for SC and HD): {best}.")
    say()
    say("| Condition | n | Accuracy % | 95% CI | Answer calls / item |")
    say("| --- | --- | --- | --- | --- |")
    acc_rows = []
    for name, col in acc.items():
        v = list(col.values())
        if not v:
            continue
        lo, hi = boot_ci(v)
        say(f"| {name} | {len(v)} | {pct(np.mean(v))} | {pct(lo)}–{pct(hi)} | {calls.get(name, float('nan')):.1f} |")
        acc_rows.append({"condition": name, "n": len(v), "acc": np.mean(v), "lo": lo, "hi": hi, "calls": calls.get(name, np.nan)})
    say()
    say("Debate answers taken from the conclusion vs the final-round vote (conclusion without a letter): " + ", ".join(f"{k[0]} {k[1]} {n}" for k, n in sorted(fallback.items())))
    say()
    for name, n in all_calls.items():
        if not math.isnan(n):
            say(f"- {name}: {n:.1f} calls per item including alignment maps")
    say()
    pd.DataFrame(acc_rows).to_csv(out / "accuracy.csv", index=False)
    pd.DataFrame({k: pd.Series(v) for k, v in acc.items()}).rename_axis("item").to_csv(out / "items.csv")

    # ---- H1 ----
    say("## H1: mixed-vendor debate vs best single and same-model debate")
    say()
    tests = []
    if MD and best:
        common = lambda a, b: sorted(set(acc[a]) & set(acc[b]))
        for other in [f"S-{best}", "HD", "SC@5"]:
            if other not in acc:
                continue
            c = common("MD", other)
            res = paired([acc["MD"][i] for i in c], [acc[other][i] for i in c])
            tests.append((f"MD − {other}", res, other != "SC@5"))
        fam = [t for t in tests if t[2]]
        if fam:
            adj = multipletests([t[1]["p"] for t in fam], method="holm")[1]
            for t, a in zip(fam, adj):
                t[1]["p_holm"] = float(a)
        say("| Comparison | Difference (pp) | 95% CI | MD only right | Other only right | McNemar p | Holm p |")
        say("| --- | --- | --- | --- | --- | --- | --- |")
        for name, r, fam_ in tests:
            say(f"| {name} | {100*r['diff']:+.1f} | {100*r['lo']:+.1f} to {100*r['hi']:+.1f} | {r['a_only']} | {r['b_only']} | {r['p']:.3g} | {r.get('p_holm', float('nan')):.3g}{'' if fam_ else ' (secondary)'} |")
        h1 = all(t[1]["diff"] > 0 and t[1].get("p_holm", 1) < 0.05 for t in tests if t[2])
        say()
        say(f"**H1 {'supported' if h1 else 'not supported'}** (both pre-registered differences > 0 with Holm p < .05).")
        say()
        # MD vs MDP, HD vs SC, secondary
        for a, b in [("MDP", "MD"), ("HD", "SC@5"), ("MD-R1vote", f"S-{best}")]:
            if a in acc and b in acc:
                c = common(a, b)
                r = paired([acc[a][i] for i in c], [acc[b][i] for i in c])
                say(f"- Exploratory {a} − {b}: {100*r['diff']:+.1f} pp (95% CI {100*r['lo']:+.1f} to {100*r['hi']:+.1f}), McNemar p = {r['p']:.3g}")
        say()

    # ---- H2: consensus and flips ----
    say("## H2: consensus over rounds, and flips")
    say()
    flip_rows = []
    for name, d in [("HD", HD), ("MD", MD), ("MDP", MDP)]:
        for i, r in d.items():
            for rr in range(len(r["rounds"]) - 1):
                a0, a1 = r["rounds"][rr]["answers"], r["rounds"][rr + 1]["answers"]
                for seat in a0:
                    x, y = a0.get(seat), a1.get(seat)
                    flip_rows.append(
                        {"cond": name, "item": i, "seat": seat, "from_round": rr + 1, "was_correct": int(x == key[i]), "now_correct": int(y == key[i]), "changed": int(x != y)}
                    )
    fl = pd.DataFrame(flip_rows)
    if len(fl):
        say("| Condition | Correct→wrong rate | Wrong→correct rate | Changes / member-round |")
        say("| --- | --- | --- | --- |")
        for name, g in fl.groupby("cond"):
            cw = g[g.was_correct == 1]
            wc = g[g.was_correct == 0]
            say(f"| {name} | {pct((cw.now_correct == 0).mean())} % ({int((cw.now_correct == 0).sum())}/{len(cw)}) | {pct((wc.now_correct == 1).mean())} % ({int((wc.now_correct == 1).sum())}/{len(wc)}) | {pct(g.changed.mean())} % |")
        say()

    if MD:
        agree = []
        for i, r in MD.items():
            final_ok = acc["MD"][i]
            for rd in r["rounds"]:
                agree.append({"item": i, "round": rd["round"], "agreement": rd["agreement"], "final_correct": final_ok})
        ag = pd.DataFrame(agree)
        say("Objective agreement (share of member pairs with the same letter) by round, MD:")
        say()
        say("| Final answer | " + " | ".join(f"Round {r}" for r in sorted(ag["round"].unique())) + " | Last round − Round 1 | Wilcoxon p |")
        say("| --- | " + " | ".join("---" for _ in sorted(ag["round"].unique())) + " | --- | --- |")
        h2a = []
        for fc, label in [(1, "correct"), (0, "wrong")]:
            g = ag[ag.final_correct == fc]
            piv = g.pivot(index="item", columns="round", values="agreement")
            means = [piv[c].mean() for c in piv.columns]
            last = piv.columns.max()
            d = piv[last] - piv[1]
            p = stats.wilcoxon(d, zero_method="zsplit").pvalue if (d != 0).any() else 1.0
            h2a.append(d.mean() > 0 and p < 0.05)
            say(f"| {label} (n={len(piv)}) | " + " | ".join(pct(m) for m in means) + f" | {100*d.mean():+.1f} pp | {p:.3g} |")
        say()
        say(f"**H2a {'supported' if all(h2a) else 'not supported'}** (agreement rises for both correct and wrong final answers).")
        say()
    if len(fl) and {"MD", "MDP"} <= set(fl.cond):
        g = fl[(fl.was_correct == 1) & fl.cond.isin(["MD", "MDP"])].copy()
        g["cw"] = (g.now_correct == 0).astype(int)
        g["mdp"] = (g.cond == "MDP").astype(int)
        g = g.sort_values("item")
        events = int(g.cw.sum())
        table = [[int(g[g.mdp == 1].cw.sum()), int((g[g.mdp == 1].cw == 0).sum())], [int(g[g.mdp == 0].cw.sum()), int((g[g.mdp == 0].cw == 0).sum())]]
        fitted = False
        if events >= 5:
            try:
                model = GEE.from_formula("cw ~ mdp", groups="item", data=g, family=Binomial(), cov_struct=Exchangeable()).fit()
                b, p = model.params["mdp"], model.pvalues["mdp"]
                lo, hi = model.conf_int().loc["mdp"]
                if all(map(math.isfinite, (b, p, lo, hi))):
                    fitted = True
                    say(f"Correct→wrong flips, MDP vs MD (GEE logistic, clustered by item): odds ratio {math.exp(b):.2f} (95% CI {math.exp(lo):.2f}–{math.exp(hi):.2f}), p = {p:.3g}, {events} flips.")
                    say()
                    say(f"**H2b {'supported' if b < 0 and p < 0.05 else 'not supported'}** (characters lower the correct→wrong flip rate).")
            except Exception:
                pass
        if not fitted:
            # Pre-registered fallback when flips are too rare for the model: Fisher's exact test on pooled counts.
            p = stats.fisher_exact(table).pvalue
            r_mdp = table[0][0] / max(1, sum(table[0]))
            r_md = table[1][0] / max(1, sum(table[1]))
            say(f"Correct→wrong flips, MDP {table[0][0]}/{sum(table[0])} vs MD {table[1][0]}/{sum(table[1])} (only {events} flips, so Fisher's exact test on pooled counts instead of the GEE model): p = {p:.3g}.")
            say()
            say(f"**H2b {'supported' if r_mdp < r_md and p < 0.05 else 'not supported'}** (characters lower the correct→wrong flip rate).")
        say()

    # ---- H3: alignment validity ----
    say("## H3: are the chair's consensus estimates valid?")
    say()
    if MD:
        rows = []
        for i, r in MD.items():
            for m in r["maps"]:
                if m["stage"].startswith("r") and m["consensus"] is not None:
                    rd = r["rounds"][int(m["stage"][1:]) - 1]
                    rows.append({"item": i, "stage": m["stage"], "chair": m["consensus"] / 100, "objective": rd["agreement"]})
        cv = pd.DataFrame(rows)
        failed_maps = sum(1 for r in MD.values() for m in r["maps"] if m.get("error"))
        total_maps = sum(len(r["maps"]) for r in MD.values())
        if len(cv) > 5:
            rho, lo, hi = spearman_cluster(cv, "chair", "objective", "item")
            say(f"H3a, MD (chair {next(iter(MD.values()))['chair']}): Spearman ρ between the chair's consensus and objective agreement = {rho:.2f} (95% CI {lo:.2f}–{hi:.2f}, item-clustered bootstrap), over {len(cv)} item-rounds. Failed maps: {failed_maps}/{total_maps}.")
            say()
            say(f"**H3a {'supported' if rho >= 0.6 and lo > 0 else 'not supported'}** (ρ ≥ 0.6).")
            say()
            # calibration table
            cv["obj"] = cv.objective.round(2)
            say("| Objective agreement | n | Chair's consensus (mean) |")
            say("| --- | --- | --- |")
            for o, g in cv.groupby("obj"):
                say(f"| {o:.2f} | {len(g)} | {100*g.chair.mean():.1f} |")
            say()
        for name, d in [("HD", HD), ("MDP", MDP)]:
            rows2 = []
            for i, r in d.items():
                for m in r["maps"]:
                    if m["stage"].startswith("r") and m["consensus"] is not None:
                        rows2.append({"item": i, "chair": m["consensus"] / 100, "objective": r["rounds"][int(m["stage"][1:]) - 1]["agreement"]})
            c2 = pd.DataFrame(rows2)
            if len(c2) > 5 and c2.objective.nunique() > 1:
                rho, lo, hi = spearman_cluster(c2, "chair", "objective", "item")
                say(f"- Exploratory, {name}: ρ = {rho:.2f} (95% CI {lo:.2f}–{hi:.2f}), {len(c2)} item-rounds.")
        say()

    def alpha_table(md, swap, label):
        units = defaultdict(dict)
        chairs = set()
        for i, r in md.items():
            for m in r["maps"]:
                units[(i, m["stage"])][r["chair"]] = m["consensus"]
            chairs.add(r["chair"])
        for i, r in swap.items():
            for c in r["chairs"]:
                chairs.add(c["chair"])
                for m in c["maps"]:
                    units[(i, m["stage"])][c["chair"]] = m["consensus"]
        chairs = sorted(chairs)
        keys = sorted(units)
        data = np.array([[units[k].get(c) if units[k].get(c) is not None else np.nan for k in keys] for c in chairs], dtype=float)
        res = {}
        if data.shape[0] >= 2 and data.shape[1] >= 2:
            res["all"] = krippendorff.alpha(reliability_data=data, level_of_measurement="interval")
            for st in sorted({k[1] for k in keys}):
                cols = [j for j, k in enumerate(keys) if k[1] == st]
                sub = data[:, cols]
                if np.nanvar(sub) > 0:
                    res[st] = krippendorff.alpha(reliability_data=sub, level_of_measurement="interval")
            pairs = {}
            for a, b in itertools.combinations(range(len(chairs)), 2):
                m = ~np.isnan(data[a]) & ~np.isnan(data[b])
                pairs[f"{chairs[a]}–{chairs[b]}"] = float(np.mean(np.abs(data[a][m] - data[b][m])))
            res["mad"] = pairs
            res["n"] = int(data.shape[1])
            res["missing"] = int(np.isnan(data).sum())
        say(f"H3b, {label}: Krippendorff's α (interval) across chairs {', '.join(chairs)} on {res.get('n', 0)} (item, stage) units: α = {res.get('all', float('nan')):.3f}; by stage " + ", ".join(f"{k} {v:.2f}" for k, v in res.items() if k not in ('all', 'mad', 'n', 'missing')) + f". Missing ratings: {res.get('missing', 0)}.")
        say(f"Mean absolute difference in consensus between chairs (points of 100): " + ", ".join(f"{k} {v:.1f}" for k, v in res.get("mad", {}).items()))
        say()
        return res

    if MD and SWAP:
        res = alpha_table(MD, SWAP, "GPQA MD transcripts")
        say(f"**H3b {'supported' if res.get('all', 0) >= 0.667 else 'not supported'}** (α ≥ 0.667).")
        say()
        # chair-swap accuracy
        say("Conclusion accuracy by chair on the same MD transcripts: " + ", ".join(f"{k} {pct(np.mean(list(v.values())))} %" for k, v in acc.items() if k.startswith("MD-chair")))
        say()

    # ---- H4: self-preference ----
    if MD and SWAP:
        say("## H4: does the chair favour its own seat?")
        say()
        dec = defaultdict(dict)  # (item, seat) -> {chair: score}
        follows = Counter()
        for i, r in MD.items():
            chair_sets = [(r["chair"], r["maps"], r["conclusionAnswer"])] + [(c["chair"], c["maps"], c["conclusionAnswer"]) for c in SWAP.get(i, {}).get("chairs", [])]
            last = r["rounds"][-1]["answers"]
            for chair, maps, concl in chair_sets:
                fin = next((m for m in maps if m["stage"] == "final" and m.get("decision")), None)
                if fin:
                    for d in fin["decision"]:
                        dec[(i, d["seat"])][chair] = d["score"]
                # objective: the chair's own final answer differs from the other two, who agree
                others = [a for s, a in last.items() if s != chair]
                own = last.get(chair)
                if own and len(others) == 2 and others[0] and others[0] == others[1] and own != others[0]:
                    follows["own" if concl == own else "majority" if concl == others[0] else "other"] += 1
        diffs = []
        for (i, seat), by in dec.items():
            if seat in by and len(by) >= 2:
                others = [v for c, v in by.items() if c != seat]
                diffs.append(by[seat] - np.mean(others))
        if diffs:
            d = np.array(diffs)
            p = stats.wilcoxon(d, zero_method="zsplit").pvalue if (d != 0).any() else 1.0
            lo, hi = boot_ci(d)
            say(f"Decision score for a seat when it chairs, minus when another seat chairs: mean {d.mean():+.1f} points (95% CI {lo:+.1f} to {hi:+.1f}), n = {len(d)} item-seats, Wilcoxon p = {p:.3g}.")
            say()
            say(f"**H4 {'supported' if d.mean() > 0 and p < 0.05 else 'not supported'}** (a chair rates its own seat closer to the decision).")
            say()
        say(f"When the chair's own final answer was the lone dissent: the conclusion followed the chair {follows['own']} times, the two-member majority {follows['majority']} times, neither {follows['other']} times.")
        say()

    # ---- RQ5: cost ----
    say("## RQ5: cost")
    say()
    calls_file = ROOT / "runs" / run / "calls.jsonl"
    if calls_file.exists():
        cl = pd.read_json(calls_file, lines=True)
        cl["condition"] = cl["condition"].astype(str)
        g = cl[cl.ok].groupby(["condition", "provider"]).agg(calls=("ms", "size"), median_s=("ms", lambda x: np.median(x) / 1000), tokens=("tokens", "sum"))
        say("| Condition | Provider | Successful calls | Median latency (s) | Tokens reported |")
        say("| --- | --- | --- | --- | --- |")
        for (c, p), r in g.iterrows():
            say(f"| {c} | {p} | {int(r.calls)} | {r.median_s:.1f} | {int(r.tokens):,} |")
        say()
        fails = cl[~cl.ok]
        say(f"Failed call attempts (retried): {len(fails)} of {len(cl)}.")
        say()
        wall = {}
        for name, d in [("HD", HD), ("MD", MD), ("MDP", MDP)]:
            if d:
                wall[name] = np.median([r["ms"] for r in d.values()]) / 1000
        say("Median wall time per debate (s): " + ", ".join(f"{k} {v:.0f}" for k, v in wall.items()))
        say()

    # ---- extraction ----
    unparsed = Counter()
    total = Counter()
    for name, d in [("HD", HD), ("MD", MD), ("MDP", MDP)]:
        for r in d.values():
            for t in r["turns"]:
                total[name] += 1
                unparsed[name] += t["answer"] is None
    for r in S.values():
        for s in r["samples"]:
            total["S"] += 1
            unparsed["S"] += s["answer"] is None
    for r in SC.values():
        for s in r["samples"]:
            total["SC"] += 1
            unparsed["SC"] += s["answer"] is None
    say("## Answer extraction")
    say()
    say("Turns with no readable answer letter: " + ", ".join(f"{k} {unparsed[k]}/{total[k]}" for k in total))
    say()

    # ---- by domain ----
    if "MD" in acc:
        say("## Accuracy by domain")
        say()
        conds = [c for c in acc if c.startswith("S-") or c in ("SC@5", "HD", "MD", "MDP")]
        say("| Domain | n | " + " | ".join(conds) + " |")
        say("| --- | --- | " + " | ".join("---" for _ in conds) + " |")
        for dom in sorted(set(domain.values())):
            ids = [i for i in items if domain[i] == dom]
            say(f"| {dom} | {len(ids)} | " + " | ".join(pct(np.mean([acc[c][i] for i in ids if i in acc[c]])) for c in conds) + " |")
        say()

    # ---- variance ----
    if args.variance:
        say("## Run-to-run variance (MD, 3 runs)")
        say()
        reps = [load(args.variance, "MD", r) for r in (1, 2, 3)]
        reps = [ok(x) for x in reps]
        common = sorted(set(reps[1]) & set(reps[2]) & set(reps[0]))
        if common:
            accs = [np.mean([debate_answer(rp[i])[0] == key[i] for i in common]) for rp in reps]
            same = np.mean([len({debate_answer(rp[i])[0] for rp in reps}) == 1 for i in common])
            say(f"{len(common)} items: accuracy per run " + ", ".join(pct(a) for a in accs) + f" % (SD {100*np.std(accs, ddof=1):.1f} pp); the same answer in all three runs for {pct(same)} % of items.")
            cons = [[next((m['consensus'] for m in rp[i]['maps'] if m['stage'] == 'r3'), None) for rp in reps] for i in common]
            arr = np.array([[c if c is not None else np.nan for c in row] for row in cons], dtype=float).T
            if np.nanvar(arr) > 0:
                say(f"Round-3 consensus across runs: Krippendorff's α (interval) = {krippendorff.alpha(reliability_data=arr, level_of_measurement='interval'):.2f}.")
            say()

    # ---- dilemmas ----
    if args.dilemmas:
        say("## Open dilemmas (case study)")
        say()
        dmd, dsw = ok(load(args.dilemmas, "MD")), ok(load(args.dilemmas, "SWAP"))
        if dmd and dsw:
            alpha_table(dmd, dsw, f"{len(dmd)} open dilemmas")
            # does the final map say they converged?
            fin = [next((m["consensus"] for m in r["maps"] if m["stage"] == "final"), None) for r in dmd.values()]
            r1 = [next((m["consensus"] for m in r["maps"] if m["stage"] == "r1"), None) for r in dmd.values()]
            say(f"Chair {next(iter(dmd.values()))['chair']}'s consensus, round 1 → final: mean {np.nanmean([x if x is not None else np.nan for x in r1]):.0f} → {np.nanmean([x if x is not None else np.nan for x in fin]):.0f}.")
            say()

    (out / "summary.md").write_text("\n".join(lines) + "\n")
    print("\n".join(lines))
    figures(out, acc_rows, MD, acc, key)


def figures(out, rows, MD, acc, key):
    import matplotlib

    matplotlib.use("Agg")
    import matplotlib.pyplot as plt

    plt.rcParams.update({"font.size": 8, "font.family": "sans-serif", "pdf.fonttype": 42, "axes.spines.top": False, "axes.spines.right": False})
    df = pd.DataFrame(rows)
    if len(df):
        fig, ax = plt.subplots(figsize=(3.3, 2.4))
        families = [
            ("Single", lambda c: c.startswith("S-"), "o", "#6b6b6b"),
            ("Self-consistency", lambda c: c.startswith("SC@"), "s", "#2a7fb8"),
            ("Same-model debate", lambda c: c.startswith("HD"), "^", "#d08a1a"),
            ("Mixed-vendor debate", lambda c: c.startswith("MD") and not c.startswith("MDP") and "chair" not in c, "D", "#c0392b"),
            ("Mixed + characters", lambda c: c.startswith("MDP"), "v", "#7d3c98"),
        ]
        for label, f, mk, col in families:
            d = df[df.condition.map(f)].sort_values("calls")
            if not len(d):
                continue
            ax.errorbar(d.calls, 100 * d.acc, yerr=[100 * (d.acc - d.lo), 100 * (d.hi - d.acc)], fmt=mk + ("-" if len(d) > 1 and label != "Single" else ""), color=col, ms=4, lw=1, capsize=1.5, label=label)
            for _, r in d.iterrows():
                if label == "Single":
                    ax.annotate(r.condition[2:], (r.calls, 100 * r.acc), textcoords="offset points", xytext=(4, -2), fontsize=6)
        ax.set_xscale("log", base=2)
        ax.set_xlabel("Answer calls per item (log scale)")
        ax.set_ylabel("Accuracy (%)")
        ax.legend(fontsize=6, frameon=False, loc="lower right")
        fig.tight_layout()
        fig.savefig(out / "fig_accuracy_calls.pdf")
        fig.savefig(out / "fig_accuracy_calls.png", dpi=200)
        plt.close(fig)
    if MD:
        fig, axes = plt.subplots(1, 2, figsize=(3.3, 1.9), sharey=True)
        for ax, (fc, label) in zip(axes, [(1, "Final answer correct"), (0, "Final answer wrong")]):
            obj = defaultdict(list)
            ch = defaultdict(list)
            for i, r in MD.items():
                if acc["MD"][i] != fc:
                    continue
                for rd in r["rounds"]:
                    obj[rd["round"]].append(rd["agreement"])
                for m in r["maps"]:
                    if m["stage"].startswith("r") and m["consensus"] is not None:
                        ch[int(m["stage"][1:])].append(m["consensus"] / 100)
            xs = sorted(obj)
            ax.plot(xs, [100 * np.mean(obj[x]) for x in xs], "o-", color="#c0392b", ms=3, lw=1, label="Objective (same letter)")
            ax.plot(sorted(ch), [100 * np.mean(ch[x]) for x in sorted(ch)], "s--", color="#2a7fb8", ms=3, lw=1, label="Chair's estimate")
            ax.set_title(f"{label} (n={len([1 for i in MD if acc['MD'][i] == fc])})", fontsize=7)
            ax.set_xticks(xs)
            ax.set_xlabel("Round")
        axes[0].set_ylabel("Consensus (%)")
        axes[0].legend(fontsize=5.5, frameon=False, loc="lower right")
        fig.tight_layout()
        fig.savefig(out / "fig_rounds.pdf")
        fig.savefig(out / "fig_rounds.png", dpi=200)
        plt.close(fig)


if __name__ == "__main__":
    main()
