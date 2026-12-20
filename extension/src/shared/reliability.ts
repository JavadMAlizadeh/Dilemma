// The reliability label: how often groups were right in our tests when the chair rated the
// group's final consensus in the same band. It reads the chair's rating, not vote counts: on the
// first benchmark the chair's final consensus told right group answers from wrong ones far better
// (AUROC 0.81) than counted agreement (0.55 to 0.68).
//
// Shown only where it was tested: a multiple-choice question (every AI member ended every turn
// with an answer letter, so the position record is exact), a chair's final map with a consensus,
// and at least two AI members who are not all the same model (with copies of one model the chair's
// number did not tell right from wrong). Never for open questions, which have no answer key.
//
// The bands come from benchmark/results/main/label_calibration.json (written by
// benchmark/label_calibration.py); the tests check that the two match.
//
// Shared by the extension host (minutes) and the webview (final alignment card): no Node imports.

import { positionRecord } from './record';
import type { Meeting } from './types';

export interface ReliabilityBand {
  /** Lowest consensus in the band (0-100); the band runs to the next band's min, or 100. */
  min: number;
  /** Cases in the calibration data whose chair's final consensus fell in this band. */
  cases: number;
  /** Of those, cases in which the group's answer was right. */
  right: number;
  /** 95% interval of the share right, in percent (Wilson). */
  low: number;
  high: number;
}

/**
 * Calibration: GPQA-Diamond, 198 questions, round 1 of the first benchmark (Dilemma 1.0 protocol).
 * 792 cases: three-vendor debates with and without characters, chaired by Claude Haiku, and the
 * same debates concluded again by Codex and Gemini.
 */
export const RELIABILITY_CALIBRATION = {
  source: 'gpqa-diamond-r1',
  questions: 198,
  cases: 792,
  bands: [
    { min: 0, cases: 79, right: 55, low: 59, high: 79 },
    { min: 80, cases: 191, right: 171, low: 84, high: 93 },
    { min: 90, cases: 522, right: 507, low: 95, high: 98 },
  ] as ReliabilityBand[],
};

/** What the tests covered, in a sentence. */
export const RELIABILITY_TESTED =
  'Tested on 198 science multiple-choice questions (GPQA-Diamond), each debated by three models from different companies and concluded by three different chairs.';

/** What the label is not. */
export const RELIABILITY_CAVEAT =
  'A share from past tests, not a guarantee for this answer. Not tested on open questions, so never shown for them.';

export interface ReliabilityLabel {
  /** The chair's final consensus, 0-100. */
  consensus: number;
  band: ReliabilityBand;
  /** The band's upper end. */
  max: number;
  /** Share right in the band, in percent, rounded. */
  percent: number;
}

/** Why a meeting gets no label, or undefined when it gets one. */
export function reliabilityGap(m: Meeting): string | undefined {
  const final = (m.alignment ?? []).find((s) => s.stage === 'final' && !s.error);
  if (!final || final.consensus === undefined) return 'no final map with a consensus';
  const rec = positionRecord(m);
  if (rec?.source !== 'letters') return 'not a multiple-choice question';
  const answered = new Set(rec.stages.flatMap((s) => s.positions.map((x) => x.participantId)));
  const ais = m.participants.filter((p) => p.kind === 'ai' && answered.has(p.id));
  if (ais.length < 2) return 'fewer than two AI members';
  const models = new Set(ais.map((p) => `${p.provider ?? ''}\u0000${(p.model ?? '').trim().toLowerCase()}`));
  if (models.size < 2) return 'every AI member is the same model';
  return undefined;
}

/** The label for a concluded meeting, or undefined where it was not tested. */
export function reliabilityLabel(m: Meeting): ReliabilityLabel | undefined {
  if (reliabilityGap(m)) return undefined;
  const consensus = m.alignment!.find((s) => s.stage === 'final')!.consensus!;
  const bands = RELIABILITY_CALIBRATION.bands;
  const i = bands.reduce((at, b, j) => (consensus >= b.min ? j : at), 0);
  const band = bands[i];
  return { consensus, band, max: i + 1 < bands.length ? bands[i + 1].min - 1 : 100, percent: Math.round((100 * band.right) / band.cases) };
}

/** "90 or more", "80–89", "under 80". */
export function bandText(label: ReliabilityLabel): string {
  if (label.max === 100) return `${label.band.min} or more`;
  if (label.band.min === 0) return `under ${label.max + 1}`;
  return `${label.band.min}–${label.max}`;
}

/** "Groups whose chair rated their consensus 90 or more were right in 97% of our tests (507 of 522)." */
export function reliabilityText(label: ReliabilityLabel): string {
  return `Groups whose chair rated their consensus ${bandText(label)} were right in ${label.percent}% of our tests (${label.band.right} of ${label.band.cases}).`;
}
