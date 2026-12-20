# Reliability label: calibration on the saved round 1 data (run `main`)

Development data for Dilemma 1.1.0, feature 16; exploratory, not pre-registered. A case is one mixed-vendor debate as concluded by one chair; right = that chair's conclusion gives the key. Bands of the chair's final consensus (0–100). Intervals: Wilson 95%, treating cases as independent, which they are not (SWAP re-reads the MD debates), so they are too narrow.

## Pooled (the bands the product shows)

| Chair's final consensus | Cases | Right | Share right | 95% CI |
| --- | --- | --- | --- | --- |
| 0–79 | 79 | 55 | 69.6% | 58.8–78.7% |
| 80–89 | 191 | 171 | 89.5% | 84.4–93.1% |
| 90–100 | 522 | 507 | 97.1% | 95.3–98.3% |

## By chair

| Cases | 0–79 | 80–89 | 90–100 | All |
| --- | --- | --- | --- | --- |
| HD, chair A (left out) | — | — | 186/198 (94%) | 186/198 (94%) |
| MD, chair A | 23/30 (77%) | 61/67 (91%) | 100/101 (99%) | 184/198 (93%) |
| MDP, chair A | 22/30 (73%) | 90/97 (93%) | 70/71 (99%) | 182/198 (92%) |
| SWAP, chair B | 4/10 (40%) | 17/21 (81%) | 161/167 (96%) | 182/198 (92%) |
| SWAP, chair C | 6/9 (67%) | 3/6 (50%) | 176/183 (96%) | 185/198 (93%) |

Seats: A = Claude Haiku, B = Codex (gpt-6-luna, low), C = Gemini (gemini-4-hydrogen-low). The chairs use the scale differently (Haiku rates lower), so the pooled bands average over chairs.

