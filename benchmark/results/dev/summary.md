# Benchmark results: run `dev`

## Accuracy (GPQA-Diamond)

Items with S results: 2. Best single seat (used for SC and HD): A.

| Condition | n | Accuracy % | 95% CI | Answer calls / item |
| --- | --- | --- | --- | --- |
| S-A | 2 | 50.0 | 0.0–100.0 | 1.0 |
| S-B | 2 | 50.0 | 0.0–100.0 | 1.0 |
| S-C | 2 | 50.0 | 0.0–100.0 | 1.0 |
| SC@1 | 2 | 50.0 | 0.0–100.0 | 1.0 |
| SC@3 | 2 | 100.0 | 100.0–100.0 | 3.0 |
| SC@5 | 2 | 100.0 | 100.0–100.0 | 5.0 |
| HD | 2 | 50.0 | 0.0–100.0 | 7.0 |
| HD-R1vote | 2 | 50.0 | 0.0–100.0 | 3.0 |
| HD-R2vote | 2 | 100.0 | 100.0–100.0 | 6.0 |
| MD | 2 | 50.0 | 0.0–100.0 | 7.0 |
| MD-R1vote | 2 | 50.0 | 0.0–100.0 | 3.0 |
| MD-R2vote | 2 | 50.0 | 0.0–100.0 | 6.0 |
| MDP | 2 | 50.0 | 0.0–100.0 | 7.0 |
| MDP-R1vote | 2 | 50.0 | 0.0–100.0 | 3.0 |
| MDP-R2vote | 2 | 50.0 | 0.0–100.0 | 6.0 |
| MD-chairB | 2 | 50.0 | 0.0–100.0 | nan |
| MD-chairC | 2 | 50.0 | 0.0–100.0 | nan |
| MD-chairA | 2 | 50.0 | 0.0–100.0 | nan |

Debate answers taken from the conclusion vs the final-round vote (conclusion without a letter): HD conclusion 2, MD conclusion 2, MDP conclusion 2

- HD: 10.0 calls per item including alignment maps
- MD: 10.0 calls per item including alignment maps
- MDP: 10.0 calls per item including alignment maps

## H1: mixed-vendor debate vs best single and same-model debate

| Comparison | Difference (pp) | 95% CI | MD only right | Other only right | McNemar p | Holm p |
| --- | --- | --- | --- | --- | --- | --- |
| MD − S-A | +0.0 | +0.0 to +0.0 | 0 | 0 | 1 | 1 |
| MD − HD | +0.0 | -100.0 to +100.0 | 1 | 1 | 1 | 1 |
| MD − SC@5 | -50.0 | -100.0 to +0.0 | 0 | 1 | 1 | nan (secondary) |

**H1 not supported** (both pre-registered differences > 0 with Holm p < .05).

- Exploratory MDP − MD: +0.0 pp (95% CI +0.0 to +0.0), McNemar p = 1
- Exploratory HD − SC@5: -50.0 pp (95% CI -100.0 to +0.0), McNemar p = 1
- Exploratory MD-R1vote − S-A: +0.0 pp (95% CI +0.0 to +0.0), McNemar p = 1

## H2: consensus over rounds, and flips

| Condition | Correct→wrong rate | Wrong→correct rate | Changes / member-round |
| --- | --- | --- | --- |
| HD | 0.0 % (0/3) | 66.7 % (2/3) | 33.3 % |
| MD | 33.3 % (1/3) | 33.3 % (1/3) | 50.0 % |
| MDP | 0.0 % (0/3) | 33.3 % (1/3) | 33.3 % |

Objective agreement (share of member pairs with the same letter) by round, MD:

| Final answer | Round 1 | Round 2 | Last round − Round 1 | Wilcoxon p |
| --- | --- | --- | --- | --- |
| correct (n=1) | 33.3 | 100.0 | +66.7 pp | 1 |
| wrong (n=1) | 33.3 | 0.0 | -33.3 pp | 1 |

**H2a not supported** (agreement rises for both correct and wrong final answers).

Correct→wrong flips, MDP vs MD (GEE logistic, clustered by item): odds ratio nan (95% CI nan–nan), p = nan.

**H2b not supported** (characters lower the correct→wrong flip rate).

## H3: are the chair's consensus estimates valid?


H3b, GPQA MD transcripts: Krippendorff's α (interval) across chairs A, B, C on 6 (item, stage) units: α = -0.016; by stage final 0.00, r1 0.13, r2 -0.18. Missing ratings: 2.
Mean absolute difference in consensus between chairs (points of 100): A–B 23.2, A–C 16.6, B–C 21.4

**H3b not supported** (α ≥ 0.667).

Conclusion accuracy by chair on the same MD transcripts: MD-chairB 50.0 %, MD-chairC 50.0 %, MD-chairA 50.0 %

## H4: does the chair favour its own seat?

Decision score for a seat when it chairs, minus when another seat chairs: mean -3.0 points (95% CI -22.0 to +15.0), n = 5 item-seats, Wilcoxon p = 1.

**H4 not supported** (a chair rates its own seat closer to the decision).

When the chair's own final answer was the lone dissent: the conclusion followed the chair 0 times, the two-member majority 0 times, neither 0 times.

## RQ5: cost

| Condition | Provider | Successful calls | Median latency (s) | Tokens reported |
| --- | --- | --- | --- | --- |
| HD | ollama | 20 | 14.0 | 25,826 |
| MD | ollama | 20 | 14.9 | 25,851 |
| MDP | ollama | 20 | 20.9 | 26,543 |
| S | ollama | 6 | 33.0 | 4,054 |
| SC | ollama | 4 | 49.5 | 2,387 |
| SWAP | ollama | 16 | 18.6 | 25,175 |

Failed call attempts (retried): 0 of 86.

Median wall time per debate (s): HD 147, MD 143, MDP 178

## Answer extraction

Turns with no readable answer letter: HD 0/14, MD 0/14, MDP 0/14, S 0/6, SC 0/4

## Accuracy by domain

| Domain | n | S-A | S-B | S-C | SC@5 | HD | MD | MDP |
| --- | --- | --- | --- | --- | --- | --- | --- | --- |
| Chemistry | 1 | 0.0 | 100.0 | 0.0 | 100.0 | 100.0 | 0.0 | 0.0 |
| Physics | 1 | 100.0 | 0.0 | 100.0 | 100.0 | 0.0 | 100.0 | 100.0 |

