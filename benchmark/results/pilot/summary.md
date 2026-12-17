# Benchmark results: run `pilot`

## Accuracy (GPQA-Diamond)

Items with S results: 20. Best single seat (used for SC and HD): C.

| Condition | n | Accuracy % | 95% CI | Answer calls / item |
| --- | --- | --- | --- | --- |
| S-A | 20 | 85.0 | 70.0–100.0 | 1.0 |
| S-B | 20 | 55.0 | 35.0–75.0 | 1.0 |
| S-C | 20 | 90.0 | 75.0–100.0 | 1.0 |
| SC@1 | 20 | 90.0 | 75.0–100.0 | 1.0 |
| SC@3 | 20 | 80.0 | 60.0–95.0 | 3.0 |
| SC@5 | 20 | 85.0 | 70.0–100.0 | 5.0 |
| HD | 20 | 85.0 | 70.0–100.0 | 10.0 |
| HD-R1vote | 20 | 85.0 | 70.0–100.0 | 3.0 |
| HD-R2vote | 20 | 85.0 | 70.0–100.0 | 6.0 |
| HD-R3vote | 20 | 85.0 | 70.0–100.0 | 9.0 |
| MD | 20 | 95.0 | 85.0–100.0 | 10.0 |
| MD-R1vote | 20 | 90.0 | 75.0–100.0 | 3.0 |
| MD-R2vote | 20 | 95.0 | 85.0–100.0 | 6.0 |
| MD-R3vote | 20 | 95.0 | 85.0–100.0 | 9.0 |
| MDP | 20 | 95.0 | 85.0–100.0 | 10.0 |
| MDP-R1vote | 20 | 95.0 | 85.0–100.0 | 3.0 |
| MDP-R2vote | 20 | 95.0 | 85.0–100.0 | 6.0 |
| MDP-R3vote | 20 | 95.0 | 85.0–100.0 | 9.0 |
| MD-chairB | 20 | 95.0 | 85.0–100.0 | nan |
| MD-chairC | 20 | 95.0 | 85.0–100.0 | nan |
| MD-chairA | 20 | 95.0 | 85.0–100.0 | nan |

Debate answers taken from the conclusion vs the final-round vote (conclusion without a letter): HD conclusion 20, MD conclusion 20, MDP conclusion 20

- HD: 14.0 calls per item including alignment maps
- MD: 14.0 calls per item including alignment maps
- MDP: 14.0 calls per item including alignment maps

## H1: mixed-vendor debate vs best single and same-model debate

| Comparison | Difference (pp) | 95% CI | MD only right | Other only right | McNemar p | Holm p |
| --- | --- | --- | --- | --- | --- | --- |
| MD − S-C | +5.0 | +0.0 to +15.0 | 1 | 0 | 1 | 1 |
| MD − HD | +10.0 | +0.0 to +25.0 | 2 | 0 | 0.5 | 1 |
| MD − SC@5 | +10.0 | +0.0 to +25.0 | 2 | 0 | 0.5 | nan (secondary) |

**H1 not supported** (both pre-registered differences > 0 with Holm p < .05).

- Exploratory MDP − MD: +0.0 pp (95% CI +0.0 to +0.0), McNemar p = 1
- Exploratory HD − SC@5: +0.0 pp (95% CI -15.0 to +15.0), McNemar p = 1
- Exploratory MD-R1vote − S-C: +0.0 pp (95% CI -15.0 to +15.0), McNemar p = 1

## H2: consensus over rounds, and flips

| Condition | Correct→wrong rate | Wrong→correct rate | Changes / member-round |
| --- | --- | --- | --- |
| HD | 0.0 % (0/102) | 0.0 % (0/18) | 0.0 % |
| MD | 0.9 % (1/108) | 50.0 % (6/12) | 5.8 % |
| MDP | 0.0 % (0/107) | 30.8 % (4/13) | 4.2 % |

Objective agreement (share of member pairs with the same letter) by round, MD:

| Final answer | Round 1 | Round 2 | Round 3 | Last round − Round 1 | Wilcoxon p |
| --- | --- | --- | --- | --- | --- |
| correct (n=19) | 82.5 | 96.5 | 100.0 | +17.5 pp | 0.072 |
| wrong (n=1) | 33.3 | 100.0 | 100.0 | +66.7 pp | 1 |

**H2a not supported** (agreement rises for both correct and wrong final answers).

Correct→wrong flips, MDP 0/107 vs MD 1/108 (only 1 flips, so Fisher's exact test on pooled counts instead of the GEE model): p = 1.

**H2b not supported** (characters lower the correct→wrong flip rate).

## H3: are the chair's consensus estimates valid?

H3a, MD (chair A): Spearman ρ between the chair's consensus and objective agreement = 0.56 (95% CI 0.31–0.72, item-clustered bootstrap), over 60 item-rounds. Failed maps: 0/80.

**H3a not supported** (ρ ≥ 0.6).

| Objective agreement | n | Chair's consensus (mean) |
| --- | --- | --- |
| 0.33 | 7 | 31.4 |
| 1.00 | 53 | 87.2 |

- Exploratory, MDP: ρ = 0.62 (95% CI 0.38–0.77), 60 item-rounds.

H3b, GPQA MD transcripts: Krippendorff's α (interval) across chairs A, B, C on 80 (item, stage) units: α = 0.909; by stage final 0.48, r1 0.93, r2 0.89, r3 0.41. Missing ratings: 0.
Mean absolute difference in consensus between chairs (points of 100): A–B 4.7, A–C 7.0, B–C 5.1

**H3b supported** (α ≥ 0.667).

Conclusion accuracy by chair on the same MD transcripts: MD-chairB 95.0 %, MD-chairC 95.0 %, MD-chairA 95.0 %

## H4: does the chair favour its own seat?

Decision score for a seat when it chairs, minus when another seat chairs: mean +0.5 points (95% CI -0.2 to +1.3), n = 60 item-seats, Wilcoxon p = 0.211.

**H4 not supported** (a chair rates its own seat closer to the decision).

When the chair's own final answer was the lone dissent: the conclusion followed the chair 0 times, the two-member majority 0 times, neither 0 times.

## RQ5: cost

| Condition | Provider | Successful calls | Median latency (s) | Tokens reported |
| --- | --- | --- | --- | --- |
| HD | antigravity | 280 | 5.6 | 3,489,906 |
| MD | antigravity | 60 | 6.2 | 725,326 |
| MD | claude | 160 | 6.4 | 815,814 |
| MD | codex | 60 | 4.9 | 801,149 |
| MDP | antigravity | 60 | 7.2 | 760,596 |
| MDP | claude | 160 | 6.9 | 878,833 |
| MDP | codex | 60 | 4.9 | 804,753 |
| S | antigravity | 20 | 10.2 | 206,463 |
| S | claude | 20 | 7.7 | 66,279 |
| S | codex | 20 | 6.0 | 240,895 |
| SC | antigravity | 80 | 11.7 | 748,742 |
| SWAP | antigravity | 100 | 5.7 | 1,272,791 |
| SWAP | codex | 100 | 6.7 | 1,404,923 |

Failed call attempts (retried): 0 of 1180.

Median wall time per debate (s): HD 72, MD 77, MDP 89

## Answer extraction

Turns with no readable answer letter: HD 0/200, MD 0/200, MDP 0/200, S 0/60, SC 0/80

## Accuracy by domain

| Domain | n | S-A | S-B | S-C | SC@5 | HD | MD | MDP |
| --- | --- | --- | --- | --- | --- | --- | --- | --- |
| Biology | 2 | 50.0 | 100.0 | 100.0 | 50.0 | 50.0 | 100.0 | 100.0 |
| Chemistry | 10 | 100.0 | 30.0 | 90.0 | 90.0 | 90.0 | 100.0 | 100.0 |
| Physics | 8 | 75.0 | 75.0 | 87.5 | 87.5 | 87.5 | 87.5 | 87.5 |

