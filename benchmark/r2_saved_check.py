"""Round 2, step R2.0: a free check on the saved round 1 data (exploratory, no model calls).

    benchmark/.venv/bin/python -I benchmark/r2_saved_check.py main

Questions (plan, "Round 2", R2.0):
  1. Debate only when needed: if the three vendors' blind answers match, skip the debate.
     How many debates would be skipped, and what happens to accuracy and calls?
  2. H6, first look: does agreement among blind answers predict a correct group answer
     better than agreement after the last round (or the chair's consensus)?
  3. Conformity warning, first look: when the final round is unanimous but the blind
     answers were not, how often is the group wrong?

The blind answers are the S answers (one zero-shot answer per vendor, nobody sees anyone
else). In MD, round 1 is not blind: members speak in turn. For HD (three seats of the best
model) the blind answers are S-C plus the first two SC samples of the same model.

Writes benchmark/results/<run>/r2_saved_check.md (item ids and scores only, no question text).
Not part of the frozen round 1 protocol.
"""

import argparse
import json
import sys
from collections import Counter, defaultdict
from pathlib import Path

import numpy as np
from scipy import stats

sys.path.insert(0, str(Path(__file__).resolve().parent))  # -I leaves the script's folder off the path
from analyze import ROOT, boot_ci, debate_answer, load, paired, pair_agreement, plurality

rng = np.random.default_rng(20261219)
B = 10_000


def auroc(score, y):
    """P(score of a correct item > score of a wrong one), ties counted half."""
    score, y = np.asarray(score, float), np.asarray(y, int)
    pos, neg = score[y == 1], score[y == 0]
    if len(pos) == 0 or len(neg) == 0:
        return float("nan")
    u = stats.mannwhitneyu(pos, neg, alternative="two-sided").statistic
    return float(u / (len(pos) * len(neg)))


def auroc_boot(scores: dict, y, base: str):
    """AUROC per score with item-bootstrap CIs, and paired CIs of (score - base)."""
    y = np.asarray(y, int)
    n = len(y)
    est = {k: auroc(v, y) for k, v in scores.items()}
    draws = defaultdict(list)
    for _ in range(B // 5):
        i = rng.integers(0, n, n)
        if y[i].min() == y[i].max():
            continue
        a = {k: auroc(np.asarray(v)[i], y[i]) for k, v in scores.items()}
        for k in scores:
            draws[k].append(a[k])
            draws[k + "-diff"].append(a[k] - a[base])
    ci = {k: (float(np.percentile(v, 2.5)), float(np.percentile(v, 97.5))) for k, v in draws.items()}
    return est, ci


def unit_tokens(run):
    """Tokens and calls per unit, from successful calls."""
    tok, calls = Counter(), Counter()
    for line in open(ROOT / "runs" / run / "calls.jsonl"):
        d = json.loads(line)
        if d.get("ok") and d.get("rep", 1) == 1:
            tok[d["unit"]] += d.get("tokens") or 0
            calls[d["unit"]] += 1
    return tok, calls


def pct(x):
    return f"{100 * x:.1f}"


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("run")
    args = ap.parse_args()
    run = args.run
    out = ROOT / "results" / run
    out.mkdir(parents=True, exist_ok=True)
    lines = []
    say = lines.append

    S, SC = load(run, "S"), load(run, "SC")
    D = {c: load(run, c) for c in ("MD", "MDP", "HD")}
    tok, ncalls = unit_tokens(run)
    items = sorted(i for i in S if all(i in D[c] for c in D))

    def blind_of(item, cond):
        if cond == "HD":
            c = [x["answer"] for x in S[item]["samples"] if x["seat"] == "C"]
            c += [x["answer"] for x in SC[item]["samples"][:2]]
            return c
        by = {x["seat"]: x["answer"] for x in S[item]["samples"]}
        return [by.get(k) for k in ("A", "B", "C")]

    say(f"# Round 2, R2.0: free check on the saved round 1 data (run `{run}`)")
    say("")
    say("Exploratory, not pre-registered; no model calls. Items: %d. Blind answers: the S answers of seats A, B, C "
        "(for HD: S-C and two SC samples of the same model)." % len(items))
    say("")

    # ------------------------------------------------ 1. debate only when needed (MD)
    say("## 1. Debate only when needed (mixed vendors)")
    say("")
    s_tok = {i: tok[f"S/{i}/r1"] for i in items}
    md_tok = {i: tok[f"MD/{i}/r1"] for i in items}
    md_calls = {i: ncalls[f"MD/{i}/r1"] for i in items}
    rows = []
    key = {i: S[i]["key"] for i in items}
    md_ans = {i: debate_answer(D["MD"][i])[0] for i in items}
    blind = {i: blind_of(i, "MD") for i in items}
    unan = {i: len(set(blind[i])) == 1 and blind[i][0] is not None for i in items}
    major = {i: Counter(a for a in blind[i] if a).most_common(1)[0][1] >= 2 if any(blind[i]) else False for i in items}
    bvote = {i: plurality(blind[i], [blind[i][2]]) for i in items}  # ties to seat C, the best seat
    sc = {i: blind[i][2] for i in items}

    def policy(name, answer, calls_prod, calls_meas, toks, skipped=None):
        corr = np.array([int(answer[i] == key[i]) for i in items])
        rows.append((name, corr, np.mean([calls_prod[i] for i in items]), np.mean([calls_meas[i] for i in items]),
                     np.mean([toks[i] for i in items]), None if skipped is None else sum(skipped[i] for i in items)))

    one = {i: 1 for i in items}
    three = {i: 3 for i in items}
    policy("S-C alone", sc, one, one, {i: [x for x in S[i]["samples"] if x["seat"] == "C"][0].get("tokens") or 0 for i in items})
    policy("Blind vote, no debate", bvote, three, three, s_tok)
    policy("MD, always debate", md_ans, md_calls, md_calls, md_tok)
    for name, skip in (("Skip if all 3 blind match, else MD", unan), ("Skip if 2+ blind match, else MD", major)):
        ans = {i: bvote[i] if skip[i] else md_ans[i] for i in items}
        # product: the blind round replaces debate round 1, so a debated item costs what MD cost;
        # measured: blind answers and the whole MD debate, as both were run here.
        prod = {i: 3 if skip[i] else md_calls[i] for i in items}
        meas = {i: 3 if skip[i] else 3 + md_calls[i] for i in items}
        toks = {i: s_tok[i] if skip[i] else s_tok[i] + md_tok[i] for i in items}
        policy(name, ans, prod, meas, toks, skip)

    md_corr = rows[2][1]
    sc_corr = rows[0][1]
    say("| Policy | Accuracy % | 95% CI | vs MD (pp, McNemar p) | vs S-C (pp, McNemar p) | Debates skipped | Calls / item (product) | Calls / item (as run) | Tokens / item (as run) |")
    say("| --- | --- | --- | --- | --- | --- | --- | --- | --- |")
    for name, corr, cp, cm, tk, sk in rows:
        lo, hi = boot_ci(corr)
        vm, vs = paired(corr, md_corr), paired(corr, sc_corr)
        f = lambda r: "—" if r["a_only"] + r["b_only"] == 0 else f"{100 * r['diff']:+.1f} (p = {r['p']:.3g})"
        say(f"| {name} | {pct(corr.mean())} | {pct(lo)}–{pct(hi)} | {f(vm)} | {f(vs)} | "
            f"{'—' if sk is None else f'{sk} ({pct(sk / len(items))} %)'} | {cp:.1f} | {cm:.1f} | {tk:,.0f} |")
    say("")
    say("Calls (product): the blind round replaces debate round 1, so a debated item costs what an MD debate cost (14 calls with maps); a skipped item costs the 3 blind answers (a conclusion would add 1–2). "
        "Calls (as run): blind answers plus the whole MD debate, as both were run here. Tokens include alignment maps.")
    say("")
    nu = sum(unan.values())
    uw = [i for i in items if unan[i] and blind[i][0] != key[i]]
    say(f"- Blind answers all matched on {nu} of {len(items)} items; the shared answer was wrong on {len(uw)} of them "
        f"({pct(len(uw) / nu)} %). MD got {sum(md_ans[i] == key[i] for i in uw)} of those {len(uw)} right anyway.")
    nd = [i for i in items if not unan[i]]
    say(f"- On the {len(nd)} items where the blind answers differed: blind vote {pct(np.mean([bvote[i] == key[i] for i in nd]))} %, "
        f"S-C {pct(np.mean([sc[i] == key[i] for i in nd]))} %, MD {pct(np.mean([md_ans[i] == key[i] for i in nd]))} %.")
    say("")

    # ------------------------------------------------ 2. H6: which agreement predicts a correct answer?
    say("## 2. H6, first look: which agreement predicts a correct group answer?")
    say("")
    say("AUROC for telling a correct final answer from a wrong one (0.5 = chance, 1 = perfect). 95% CIs from 2,000 item bootstraps; "
        "'vs blind' is the paired difference from blind agreement.")
    say("")
    say("| Condition | Signal | AUROC | 95% CI | vs blind | 95% CI |")
    say("| --- | --- | --- | --- | --- | --- |")
    for cond in ("MD", "MDP", "HD"):
        d = D[cond]
        y = [int(debate_answer(d[i])[0] == key[i]) for i in items]
        cons = lambda i, st: next((m.get("consensus") for m in d[i]["maps"] if m["stage"] == st), None)
        scores = {
            "Blind agreement": [pair_agreement(blind_of(i, cond)) for i in items],
            "Round 1 agreement (in turn, not blind)": [d[i]["rounds"][0]["agreement"] for i in items],
            "Last-round agreement": [d[i]["rounds"][-1]["agreement"] for i in items],
            "Chair's consensus, final map": [cons(i, "final") if cons(i, "final") is not None else np.nan for i in items],
        }
        fin = np.array(scores["Chair's consensus, final map"], float)
        if np.isnan(fin).any():
            fin[np.isnan(fin)] = np.nanmean(fin)
            scores["Chair's consensus, final map"] = list(fin)
        est, ci = auroc_boot(scores, y, "Blind agreement")
        for k in scores:
            dif = "—" if k == "Blind agreement" else f"{est[k] - est['Blind agreement']:+.2f}"
            dci = "—" if k == "Blind agreement" else f"{ci[k + '-diff'][0]:+.2f} to {ci[k + '-diff'][1]:+.2f}"
            say(f"| {cond} (wrong: {len(y) - sum(y)}) | {k} | {est[k]:.2f} | {ci[k][0]:.2f}–{ci[k][1]:.2f} | {dif} | {dci} |")
    say("")

    # ------------------------------------------------ 3. conformity warning and reliability by pattern
    say("## 3. Agreement pattern and the chance of being right (MD)")
    say("")
    say("Rows: how the blind answers fell. Columns: whether the last debate round was unanimous. Cells: items, and the share the group got right.")
    say("")
    pat = lambda i: {1: "all 3 blind match", 2: "2 of 3 blind match", 3: "all blind differ"}[len(set(blind[i]))]
    last_un = {i: D["MD"][i]["rounds"][-1]["agreement"] == 1 for i in items}
    cell = defaultdict(list)
    for i in items:
        cell[(pat(i), last_un[i])].append(int(md_ans[i] == key[i]))
    say("| Blind answers | Last round unanimous | Last round split | All |")
    say("| --- | --- | --- | --- |")
    for p in ("all 3 blind match", "2 of 3 blind match", "all blind differ"):
        c = lambda v: f"{len(v)} items, {pct(np.mean(v))} % right" if v else "0"
        say(f"| {p} | {c(cell[(p, True)])} | {c(cell[(p, False)])} | {c(cell[(p, True)] + cell[(p, False)])} |")
    say("")
    warn = {i: last_un[i] and not unan[i] for i in items}
    wrong = [i for i in items if md_ans[i] != key[i]]
    right = [i for i in items if md_ans[i] == key[i]]
    say("A candidate warning rule: **the last round is unanimous but the blind answers were not** (agreement came from members switching).")
    say("")
    say(f"- Fires on {sum(warn.values())} of {len(items)} debates.")
    say(f"- Of the {len(wrong)} wrong group answers, it fires on {sum(warn[i] for i in wrong)} (hit rate {pct(np.mean([warn[i] for i in wrong]))} %).")
    say(f"- Of the {len(right)} right group answers, it fires on {sum(warn[i] for i in right)} (false alarms {pct(np.mean([warn[i] for i in right]))} %).")
    wv = [int(md_ans[i] == key[i]) for i in items if warn[i]]
    nv = [int(md_ans[i] == key[i]) for i in items if last_un[i] and unan[i]]
    say(f"- Group right when it fires: {pct(np.mean(wv))} %; when the last round is unanimous and the blind answers matched too: {pct(np.mean(nv))} %.")
    say("")

    (out / "r2_saved_check.md").write_text("\n".join(lines) + "\n")
    print("\n".join(lines))


if __name__ == "__main__":
    main()
