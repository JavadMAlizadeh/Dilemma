# Official benchmark: results (pilot-check)

Runs: S `hle-pilot`, MD 1.0.2 `hle-pilot`, MD 1.1.0 `hle-pilot-110`; items `hle_pilot` (30). Analysis `analyze_official.py`, bootstrap B = 10000, seed 20261222. Pre-registered in `OFFICIAL.md`.

## Items

- Listed: 30. Dropped by the refusal rule (a provider refused the item in any condition): 1 (hle-671bc0c855449c636f4bbd36). Analysed: 29.
- S: units missing 0, failed after the retries 0 (both count as wrong).
- MD 1.0.2: units missing 0, failed after the retries 0 (both count as wrong).
- MD 1.1.0: units missing 0, failed after the retries 0 (both count as wrong).

## Accuracy

Best single seat (highest S accuracy, ties to A): **C**.

| Condition | Correct | Accuracy % | 95% CI |
| --- | --- | --- | --- |
| S-A | 15/29 | 51.7 | 34.4–68.6 |
| S-B | 5/29 | 17.2 | 7.6–34.5 |
| S-C | 23/29 | 79.3 | 61.6–90.2 |
| Blind vote | 22/29 | 75.9 | 57.9–87.8 |
| MD 1.0.2 | 21/29 | 72.4 | 54.3–85.3 |
| MD 1.1.0 | 21/29 | 72.4 | 54.3–85.3 |

Debate answers taken from the conclusion / from the final-round plurality: MD 1.0.2 29 / 0; MD 1.1.0 29 / 0.

## H5: 1.1.0 is no worse than 1.0.2, with fewer calls

- Accuracy, 1.1.0 − 1.0.2: +0.0 points, 95% CI -10.3 to +10.3 (only 1.1.0 right 1, only 1.0.2 right 1; exact McNemar p = 1.000). Margin −5 points: lower bound not above it.
- Calls per item (all calls, maps included; 29 items with both units ok): 1.1.0 12.62, 1.0.2 14.00; difference -1.38, 95% CI -2.48 to -0.28.
- **H5 not supported** (needs both: the accuracy CI's lower bound above −5 points, and the calls CI's upper bound below 0).

## H6: the chair's final consensus predicts a right group answer better than counted agreement

### Dilemma 1.1.0 (the test)

Items with a final map: 28 (right 20, wrong 8).
Fewer than 10 right or wrong answers: not testable.

**H6 not testable** (needs the chair's AUROC above both counted measures, each difference significant after Holm).

### Dilemma 1.0.2 (exploratory)

Items with a final map: 29 (right 21, wrong 8).
Fewer than 10 right or wrong answers: not testable.

## H7: the reliability label is calibrated (Dilemma 1.1.0)

Debates with a label: 28; without one: 1 ({'no final map with a consensus': 1}).

| Band (stated share) | Items | Right | Observed % | Wilson 95% CI | Stated share inside? |
| --- | --- | --- | --- | --- | --- |
| 97% | 6 | 5 | 83.3 | 43.6–97.0 | not tested (n < 10) |
| 90% | 12 | 9 | 75.0 | 46.8–91.1 | yes |
| 70% | 10 | 6 | 60.0 | 31.3–83.2 | yes |

Expected calibration error 12.9 points; Brier score 0.213 (descriptive).
Skipped debates with a label: 5 (3 right); they are included above.

**H7 supported** (needs every band with at least 10 items to contain its stated share in the Wilson 95% CI).

## Cost (descriptive)

| Condition | Units ok | Calls per item | Answer calls per item | Minutes per item (median) |
| --- | --- | --- | --- | --- |
| S (three seats) | 29 | 3.00 | 3.00 | 0.29 |
| MD 1.0.2 | 29 | 14.00 | 10.00 | 1.80 |
| MD 1.1.0 | 29 | 12.62 | 8.97 | 1.72 |

## The skip (Dilemma 1.1.0, descriptive)

- Offered 5, taken 5 of 29 debates; skipped debates right: 3/5.
- Shared mistakes (all three blind answers the same wrong letter) among skipped debates: 2.
- Corrections the skip lost (N11): on skipped items, 1.0.2's full debate right and 1.1.0 wrong: 0; the reverse: 0.
- In 1.0.2, items where all three round-1 answers were the same wrong letter and the debate still ended right: 0.

## Other comparisons (descriptive, not hypotheses)

- MD 1.1.0 − S-best: -6.9 points (95% CI -20.7 to +6.9; exact McNemar p = 0.625).
- MD 1.0.2 − S-best: -6.9 points (95% CI -20.7 to +6.9; exact McNemar p = 0.625).
- MD 1.1.0 − Blind vote: -3.4 points (95% CI -17.2 to +10.3; exact McNemar p = 1.000).

## Exploratory

- Skip by exact blind letters instead of the chair's map: 5 items (both rules: 5); accuracy with that answer on those items and 1.1.0's answer elsewhere: 72.4%.
- Subset gold (29 items): S-best 79.3%, MD 1.0.2 72.4%, MD 1.1.0 72.4%.
- Calls in which a provider used a tool: 0.

