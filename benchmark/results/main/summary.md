# Benchmark results: run `main`

## Accuracy (GPQA-Diamond)

Items with S results: 198. Best single seat (used for SC and HD): C.

| Condition | n | Accuracy % | 95% CI | Answer calls / item |
| --- | --- | --- | --- | --- |
| S-A | 198 | 85.9 | 80.8–90.4 | 1.0 |
| S-B | 198 | 61.1 | 54.5–67.7 | 1.0 |
| S-C | 198 | 92.9 | 89.4–96.5 | 1.0 |
| SC@1 | 198 | 92.9 | 88.9–96.5 | 1.0 |
| SC@3 | 198 | 93.4 | 89.9–96.5 | 3.0 |
| SC@5 | 198 | 92.4 | 88.9–96.0 | 5.0 |
| HD | 198 | 93.9 | 90.4–97.0 | 10.0 |
| HD-R1vote | 198 | 94.4 | 90.9–97.5 | 3.0 |
| HD-R2vote | 198 | 93.9 | 90.4–97.0 | 6.0 |
| HD-R3vote | 198 | 93.9 | 90.4–97.0 | 9.0 |
| MD | 198 | 92.9 | 89.4–96.5 | 10.0 |
| MD-R1vote | 198 | 91.4 | 87.4–94.9 | 3.0 |
| MD-R2vote | 198 | 93.4 | 89.9–96.5 | 6.0 |
| MD-R3vote | 198 | 93.9 | 90.4–97.0 | 9.0 |
| MDP | 198 | 91.9 | 87.9–95.5 | 10.0 |
| MDP-R1vote | 198 | 90.4 | 86.4–94.4 | 3.0 |
| MDP-R2vote | 198 | 92.4 | 88.4–96.0 | 6.0 |
| MDP-R3vote | 198 | 92.4 | 88.4–96.0 | 9.0 |
| MD-chairB | 198 | 91.9 | 87.9–95.5 | nan |
| MD-chairC | 198 | 93.4 | 89.9–96.5 | nan |
| MD-chairA | 198 | 92.9 | 88.9–96.5 | nan |

Debate answers taken from the conclusion vs the final-round vote (conclusion without a letter): HD conclusion 198, MD conclusion 194, MD fallback 4, MDP conclusion 195, MDP fallback 3

- HD: 14.0 calls per item including alignment maps
- MD: 14.0 calls per item including alignment maps
- MDP: 14.0 calls per item including alignment maps

## H1: mixed-vendor debate vs best single and same-model debate

| Comparison | Difference (pp) | 95% CI | MD only right | Other only right | McNemar p | Holm p |
| --- | --- | --- | --- | --- | --- | --- |
| MD − S-C | +0.0 | -3.5 to +3.5 | 6 | 6 | 1 | 1 |
| MD − HD | -1.0 | -4.5 to +2.5 | 5 | 7 | 0.774 | 1 |
| MD − SC@5 | +0.5 | -2.5 to +4.0 | 6 | 5 | 1 | nan (secondary) |

**H1 not supported** (both pre-registered differences > 0 with Holm p < .05).

- Exploratory MDP − MD: -1.0 pp (95% CI -4.5 to +2.5), McNemar p = 0.774
- Exploratory HD − SC@5: +1.5 pp (95% CI -1.5 to +4.5), McNemar p = 0.549
- Exploratory MD-R1vote − S-C: -1.5 pp (95% CI -5.6 to +2.5), McNemar p = 0.629

## H2: consensus over rounds, and flips

| Condition | Correct→wrong rate | Wrong→correct rate | Changes / member-round |
| --- | --- | --- | --- |
| HD | 0.4 % (4/1109) | 11.4 % (9/79) | 1.7 % |
| MD | 1.4 % (15/1063) | 43.2 % (54/125) | 6.1 % |
| MDP | 2.4 % (25/1035) | 41.8 % (64/153) | 8.0 % |

Objective agreement (share of member pairs with the same letter) by round, MD:

| Final answer | Round 1 | Round 2 | Round 3 | Last round − Round 1 | Wilcoxon p |
| --- | --- | --- | --- | --- | --- |
| correct (n=184) | 85.5 | 96.7 | 97.5 | +12.0 pp | 6.74e-05 |
| wrong (n=14) | 61.9 | 90.5 | 95.2 | +33.3 pp | 0.0129 |

**H2a supported** (agreement rises for both correct and wrong final answers).

Correct→wrong flips, MDP vs MD (GEE logistic, clustered by item): odds ratio 1.75 (95% CI 0.97–3.14), p = 0.0618, 40 flips.

**H2b not supported** (characters lower the correct→wrong flip rate).

## H3: are the chair's consensus estimates valid?

H3a, MD (chair A): Spearman ρ between the chair's consensus and objective agreement = 0.55 (95% CI 0.49–0.60, item-clustered bootstrap), over 594 item-rounds. Failed maps: 0/792.

**H3a not supported** (ρ ≥ 0.6).

| Objective agreement | n | Chair's consensus (mean) |
| --- | --- | --- |
| 0.33 | 67 | 30.7 |
| 1.00 | 527 | 86.2 |

- Exploratory, HD: ρ = 0.30 (95% CI 0.21–0.39), 594 item-rounds.
- Exploratory, MDP: ρ = 0.62 (95% CI 0.55–0.67), 591 item-rounds.

H3b, GPQA MD transcripts: Krippendorff's α (interval) across chairs A, B, C on 792 (item, stage) units: α = 0.883; by stage final 0.74, r1 0.93, r2 0.88, r3 0.77. Missing ratings: 1.
Mean absolute difference in consensus between chairs (points of 100): A–B 6.2, A–C 9.0, B–C 4.6

**H3b supported** (α ≥ 0.667).

Conclusion accuracy by chair on the same MD transcripts: MD-chairB 91.9 %, MD-chairC 93.4 %, MD-chairA 92.9 %

## H4: does the chair favour its own seat?

Decision score for a seat when it chairs, minus when another seat chairs: mean +0.6 points (95% CI -0.1 to +1.2), n = 594 item-seats, Wilcoxon p = 1.46e-09.

**H4 supported** (a chair rates its own seat closer to the decision).

When the chair's own final answer was the lone dissent: the conclusion followed the chair 1 times, the two-member majority 5 times, neither 2 times.

## RQ5: cost

| Condition | Provider | Successful calls | Median latency (s) | Tokens reported |
| --- | --- | --- | --- | --- |
| HD | antigravity | 2772 | 12.2 | 34,335,392 |
| MD | antigravity | 791 | 6.8 | 9,665,048 |
| MD | claude | 2092 | 12.8 | 10,089,376 |
| MD | codex | 790 | 5.6 | 10,499,840 |
| MDP | antigravity | 601 | 7.5 | 7,490,156 |
| MDP | claude | 1604 | 14.2 | 8,200,382 |
| MDP | codex | 613 | 5.6 | 8,206,015 |
| S | antigravity | 198 | 15.7 | 1,903,026 |
| S | claude | 206 | 10.0 | 564,008 |
| S | codex | 206 | 6.4 | 2,473,619 |
| SC | antigravity | 792 | 63.1 | 6,702,377 |
| SWAP | antigravity | 990 | 6.4 | 12,623,858 |
| SWAP | codex | 990 | 8.4 | 13,780,386 |

Failed call attempts (retried): 55 of 12700.

Median wall time per debate (s): HD 137, MD 109, MDP 119

## Answer extraction

Turns with no readable answer letter: HD 0/1980, MD 4/1980, MDP 4/1980, S 11/594, SC 0/792

## Accuracy by domain

| Domain | n | S-A | S-B | S-C | SC@5 | HD | MD | MDP |
| --- | --- | --- | --- | --- | --- | --- | --- | --- |
| Biology | 19 | 73.7 | 73.7 | 78.9 | 78.9 | 84.2 | 89.5 | 84.2 |
| Chemistry | 93 | 79.6 | 46.2 | 92.5 | 92.5 | 92.5 | 91.4 | 89.2 |
| Physics | 86 | 95.3 | 74.4 | 96.5 | 95.3 | 97.7 | 95.3 | 96.5 |

## Run-to-run variance (MD, 3 runs)

30 items: accuracy per run 96.7, 93.3, 96.7 % (SD 1.9 pp); the same answer in all three runs for 96.7 % of items.
Round-3 consensus across runs: Krippendorff's α (interval) = 0.67.

## Open dilemmas (case study)

H3b, 20 open dilemmas: Krippendorff's α (interval) across chairs A, B, C on 80 (item, stage) units: α = 0.827; by stage final 0.18, r1 0.85, r2 0.26, r3 0.06. Missing ratings: 5.
Mean absolute difference in consensus between chairs (points of 100): A–B 9.1, A–C 9.7, B–C 3.2

Chair A's consensus, round 1 → final: mean 56 → 84.

