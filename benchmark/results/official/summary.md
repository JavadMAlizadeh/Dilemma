# Official benchmark: results (official)

Runs: S `official`, MD 1.0.2 `official`, MD 1.1.0 `official-110`; items `hle_order` (201). Analysis `analyze_official.py`, bootstrap B = 10000, seed 20261222. Pre-registered in `OFFICIAL.md`.

## Items

- Listed: 201. Dropped by the refusal rule (a provider refused the item in any condition): 1 (hle-6726941826b7fc6a39fbe581). Analysed: 200.
- S: units missing 0, failed after the retries 0 (both count as wrong).
- MD 1.0.2: units missing 0, failed after the retries 0 (both count as wrong).
- MD 1.1.0: units missing 0, failed after the retries 0 (both count as wrong).

## Accuracy

Best single seat (highest S accuracy, ties to A): **C**.

| Condition | Correct | Accuracy % | 95% CI |
| --- | --- | --- | --- |
| S-A | 78/200 | 39.0 | 32.5–45.9 |
| S-B | 36/200 | 18.0 | 13.3–23.9 |
| S-C | 135/200 | 67.5 | 60.7–73.6 |
| Blind vote | 110/200 | 55.0 | 48.1–61.7 |
| MD 1.0.2 | 114/200 | 57.0 | 50.1–63.7 |
| MD 1.1.0 | 119/200 | 59.5 | 52.6–66.1 |

Debate answers taken from the conclusion / from the final-round plurality: MD 1.0.2 199 / 1; MD 1.1.0 200 / 0.

## H5: 1.1.0 is no worse than 1.0.2, with fewer calls

- Accuracy, 1.1.0 − 1.0.2: +2.5 points, 95% CI -3.5 to +8.5 (only 1.1.0 right 20, only 1.0.2 right 15; exact McNemar p = 0.500). Margin −5 points: lower bound above it.
- Calls per item (all calls, maps included; 200 items with both units ok): 1.1.0 12.52, 1.0.2 14.00; difference -1.48, 95% CI -1.92 to -1.08.
- **H5 supported** (needs both: the accuracy CI's lower bound above −5 points, and the calls CI's upper bound below 0).

## H6: the chair's final consensus predicts a right group answer better than counted agreement

### Dilemma 1.1.0 (the test)

Items with a final map: 200 (right 119, wrong 81).

| Signal | AUROC | 95% CI |
| --- | --- | --- |
| Chair's final consensus | 0.628 | 0.550–0.706 |
| Counted agreement, blind round | 0.417 | 0.341–0.493 |
| Counted agreement, last round | 0.553 | 0.496–0.610 |

- Chair − Counted agreement, blind round: +0.211 (95% CI +0.125 to +0.297), DeLong p = 0.0000, Holm-adjusted 0.0000.
- Chair − last round: +0.075 (95% CI +0.017 to +0.134), DeLong p = 0.0120, Holm-adjusted 0.0120.

**H6 supported** (needs the chair's AUROC above both counted measures, each difference significant after Holm).

### Dilemma 1.0.2 (exploratory)

Items with a final map: 200 (right 114, wrong 86).

| Signal | AUROC | 95% CI |
| --- | --- | --- |
| Chair's final consensus | 0.702 | 0.631–0.773 |
| Counted agreement, round 1 (not blind) | 0.545 | 0.471–0.618 |
| Counted agreement, last round | 0.560 | 0.500–0.619 |

- Chair − Counted agreement, round 1 (not blind): +0.158 (95% CI +0.068 to +0.247), DeLong p = 0.0006, Holm-adjusted 0.0006.
- Chair − last round: +0.143 (95% CI +0.092 to +0.194), DeLong p = 0.0000, Holm-adjusted 0.0000.

## H7: the reliability label is calibrated (Dilemma 1.1.0)

Debates with a label: 200; without one: 0.

| Band (stated share) | Items | Right | Observed % | Wilson 95% CI | Stated share inside? |
| --- | --- | --- | --- | --- | --- |
| 97% | 43 | 34 | 79.1 | 64.8–88.6 | no |
| 90% | 81 | 50 | 61.7 | 50.8–71.6 | no |
| 70% | 76 | 35 | 46.1 | 35.3–57.2 | no |

Expected calibration error 24.4 points; Brier score 0.287 (descriptive).
Skipped debates with a label: 37 (13 right); they are included above.

**H7 not supported** (needs every band with at least 10 items to contain its stated share in the Wilson 95% CI).

## Cost (descriptive)

| Condition | Units ok | Calls per item | Answer calls per item | Minutes per item (median) |
| --- | --- | --- | --- | --- |
| S (three seats) | 200 | 3.00 | 3.00 | 0.48 |
| MD 1.0.2 | 200 | 14.00 | 10.00 | 2.72 |
| MD 1.1.0 | 200 | 12.52 | 8.89 | 2.77 |

## The skip (Dilemma 1.1.0, descriptive)

- Offered 37, taken 37 of 200 debates; skipped debates right: 13/37.
- Shared mistakes (all three blind answers the same wrong letter) among skipped debates: 24.
- Corrections the skip lost (N11): on skipped items, 1.0.2's full debate right and 1.1.0 wrong: 6; the reverse: 1.
- In 1.0.2, items where all three round-1 answers were the same wrong letter and the debate still ended right: 2.

## Other comparisons (descriptive, not hypotheses)

- MD 1.1.0 − S-best: -8.0 points (95% CI -13.5 to -2.5; exact McNemar p = 0.007).
- MD 1.0.2 − S-best: -10.5 points (95% CI -16.5 to -5.0; exact McNemar p = 0.001).
- MD 1.1.0 − Blind vote: +4.5 points (95% CI -1.0 to +10.0; exact McNemar p = 0.163).

## Exploratory

- Skip by exact blind letters instead of the chair's map: 38 items (both rules: 37); accuracy with that answer on those items and 1.1.0's answer elsewhere: 59.5%.
- Subset gold (124 items): S-best 70.2%, MD 1.0.2 62.1%, MD 1.1.0 62.1%.
- Subset revision (76 items): S-best 63.2%, MD 1.0.2 48.7%, MD 1.1.0 55.3%.
- Calls in which a provider used a tool: 0.

