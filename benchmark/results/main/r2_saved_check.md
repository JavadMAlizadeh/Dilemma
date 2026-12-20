# Round 2, R2.0: free check on the saved round 1 data (run `main`)

Exploratory, not pre-registered; no model calls. Items: 198. Blind answers: the S answers of seats A, B, C (for HD: S-C and two SC samples of the same model).

## 1. Debate only when needed (mixed vendors)

| Policy | Accuracy % | 95% CI | vs MD (pp, McNemar p) | vs S-C (pp, McNemar p) | Debates skipped | Calls / item (product) | Calls / item (as run) | Tokens / item (as run) |
| --- | --- | --- | --- | --- | --- | --- | --- | --- |
| S-C alone | 92.9 | 89.4–96.5 | +0.0 (p = 1) | — | — | 1.0 | 1.0 | 9,611 |
| Blind vote, no debate | 90.4 | 85.9–94.4 | -2.5 (p = 0.267) | -2.5 (p = 0.125) | — | 3.0 | 3.0 | 24,953 |
| MD, always debate | 92.9 | 89.4–96.5 | — | +0.0 (p = 1) | — | 14.3 | 14.3 | 117,924 |
| Skip if all 3 blind match, else MD | 92.9 | 88.9–96.5 | +0.0 (p = 1) | +0.0 (p = 1) | 120 (60.6 %) | 7.5 | 8.7 | 72,989 |
| Skip if 2+ blind match, else MD | 90.9 | 86.9–94.9 | -2.0 (p = 0.388) | -2.0 (p = 0.289) | 191 (96.5 %) | 3.5 | 3.6 | 29,776 |

Calls (product): the blind round replaces debate round 1, so a debated item costs what an MD debate cost (14 calls with maps); a skipped item costs the 3 blind answers (a conclusion would add 1–2). Calls (as run): blind answers plus the whole MD debate, as both were run here. Tokens include alignment maps.

- Blind answers all matched on 120 of 198 items; the shared answer was wrong on 7 of them (5.8 %). MD got 1 of those 7 right anyway.
- On the 78 items where the blind answers differed: blind vote 84.6 %, S-C 91.0 %, MD 91.0 %.

## 2. H6, first look: which agreement predicts a correct group answer?

AUROC for telling a correct final answer from a wrong one (0.5 = chance, 1 = perfect). 95% CIs from 2,000 item bootstraps; 'vs blind' is the paired difference from blind agreement.

| Condition | Signal | AUROC | 95% CI | vs blind | 95% CI |
| --- | --- | --- | --- | --- | --- |
| MD (wrong: 14) | Blind agreement | 0.55 | 0.41–0.68 | — | — |
| MD (wrong: 14) | Round 1 agreement (in turn, not blind) | 0.68 | 0.53–0.82 | +0.13 | -0.03 to +0.29 |
| MD (wrong: 14) | Last-round agreement | 0.52 | 0.47–0.59 | -0.03 | -0.19 to +0.14 |
| MD (wrong: 14) | Chair's consensus, final map | 0.81 | 0.70–0.90 | +0.26 | +0.11 to +0.42 |
| MDP (wrong: 16) | Blind agreement | 0.59 | 0.46–0.72 | — | — |
| MDP (wrong: 16) | Round 1 agreement (in turn, not blind) | 0.65 | 0.52–0.78 | +0.06 | -0.08 to +0.20 |
| MDP (wrong: 16) | Last-round agreement | 0.65 | 0.54–0.77 | +0.05 | -0.07 to +0.16 |
| MDP (wrong: 16) | Chair's consensus, final map | 0.82 | 0.70–0.93 | +0.22 | +0.11 to +0.35 |
| HD (wrong: 12) | Blind agreement | 0.55 | 0.46–0.67 | — | — |
| HD (wrong: 12) | Round 1 agreement (in turn, not blind) | 0.60 | 0.48–0.74 | +0.05 | -0.09 to +0.20 |
| HD (wrong: 12) | Last-round agreement | 0.50 | 0.50–0.50 | -0.05 | -0.17 to +0.04 |
| HD (wrong: 12) | Chair's consensus, final map | 0.49 | 0.49–0.50 | -0.05 | -0.17 to +0.04 |

## 3. Agreement pattern and the chance of being right (MD)

Rows: how the blind answers fell. Columns: whether the last debate round was unanimous. Cells: items, and the share the group got right.

| Blind answers | Last round unanimous | Last round split | All |
| --- | --- | --- | --- |
| all 3 blind match | 117 items, 94.9 % right | 3 items, 66.7 % right | 120 items, 94.2 % right |
| 2 of 3 blind match | 66 items, 89.4 % right | 5 items, 100.0 % right | 71 items, 90.1 % right |
| all blind differ | 7 items, 100.0 % right | 0 | 7 items, 100.0 % right |

A candidate warning rule: **the last round is unanimous but the blind answers were not** (agreement came from members switching).

- Fires on 73 of 198 debates.
- Of the 14 wrong group answers, it fires on 7 (hit rate 50.0 %).
- Of the 184 right group answers, it fires on 66 (false alarms 35.9 %).
- Group right when it fires: 90.4 %; when the last round is unanimous and the blind answers matched too: 94.9 %.

