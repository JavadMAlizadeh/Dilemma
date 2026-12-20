// The position record: for each stage of a meeting, who held which position, how many held
// the most common one, and who switched, when, and whether to the position most of the others
// held at the stage before. It is worked out from what is already stored (the members' turns
// and the chair's alignment maps), so nothing new is saved.
//
// Two sources, never mixed in one meeting:
// - "letters": every AI member ended every turn with a line "Answer: X" (a multiple-choice
//   question). The positions are those letters, so the counts are exact.
// - "map": otherwise the positions are the groups in the chair's alignment maps, so the
//   counts are the chair's estimate.
//
// The wording reports switches only. A switch toward the majority is not evidence that a
// member gave way: members also change answers with no peers at all.
//
// Shared by the extension host (minutes) and the webview (alignment cards): no Node imports.

import type { Meeting, MeetingMessage, Participant } from './types';

export type RecordSource = 'letters' | 'map';

export interface RecordPosition {
  participantId: string;
  /** The letter ("B") or the map's group key ("G2"). */
  position: string;
  /** The letter, or the group's label. */
  label: string;
  /** The turn in which the member stated it, when there is one. */
  messageId?: string;
}

export interface RecordSwitch {
  participantId: string;
  from: string;
  fromLabel: string;
  /** Stage the member last held `from`. */
  fromStage: string;
  to: string;
  toLabel: string;
  stage: string;
  /**
   * True: `to` was the position most of the other members held at the previous stage.
   * False: it wasn't. Undefined: the others had no single most common position then.
   */
  towardMajority?: boolean;
  /** The turn in which the member stated the new position, when there is one. */
  messageId?: string;
}

export interface RecordStage {
  /** "r1", "r2", ... or "final". */
  stage: string;
  round: number;
  /** The positions were given blind (round 1 of a meeting with a blind first round). */
  blind: boolean;
  /** Members who held a position at this stage. */
  positions: RecordPosition[];
  /** Size of each position, largest first (ties by first appearance). */
  sizes: { position: string; label: string; count: number }[];
  switches: RecordSwitch[];
}

export interface PositionRecord {
  source: RecordSource;
  stages: RecordStage[];
}

/** Letters a multiple-choice answer may use (MMLU-Pro has ten options, A to J). */
const LETTER = '[A-J]';
/**
 * "Answer: X" ending a line: "Answer: C", "**Answer:** (C)", "Final answer: [C].", or at the end of a
 * sentence ("… are key. Answer: B"), which models often write instead of a line of its own.
 * The letter must end the line, so "Answer: I think…" never counts, nor does "Answer: Saturn":
 * a member who gives no letter makes the record fall back to the chair's maps.
 */
const ANSWER_LINE = new RegExp(`\\banswer[\\s*_]*[:：][\\s*_]*[\\(\\[]?\\s*(${LETTER})\\s*[\\)\\]]?[\\s*_.]*$`, 'gim');

/** The answer letter a turn commits to: its last "Answer: X" line. */
export function answerLetter(text: string): string | undefined {
  let found: string | undefined;
  ANSWER_LINE.lastIndex = 0;
  for (let m = ANSWER_LINE.exec(text); m; m = ANSWER_LINE.exec(text)) found = m[1].toUpperCase();
  return found;
}

function stageRound(stage: string, m: Meeting): number {
  const r = /^r(\d+)$/.exec(stage);
  return r ? Number(r[1]) : m.round;
}

function stageSort(stage: string): number {
  return stage === 'final' ? Number.MAX_SAFE_INTEGER : Number(/^r(\d+)$/.exec(stage)?.[1] ?? 0);
}

/** Each member's last turn in a stage: a round's speeches, or the closing statements for "final". */
function lastTurns(m: Meeting, stage: string): Map<string, MeetingMessage> {
  const out = new Map<string, MeetingMessage>();
  const round = /^r(\d+)$/.exec(stage) ? Number(stage.slice(1)) : undefined;
  for (const x of m.messages) {
    const inStage = round !== undefined ? x.kind === 'speech' && x.round === round : x.kind === 'closing';
    if (inStage) out.set(x.speakerId, x);
  }
  return out;
}

/** Stages in which an AI member spoke (rounds, then "final" for closing statements). */
function spokenStages(m: Meeting, ais: Set<string>): string[] {
  const rounds = new Set<number>();
  let closing = false;
  for (const x of m.messages) {
    if (!ais.has(x.speakerId)) continue;
    if (x.kind === 'speech') rounds.add(x.round);
    if (x.kind === 'closing') closing = true;
  }
  const out = [...rounds].sort((a, b) => a - b).map((r) => `r${r}`);
  if (closing) out.push('final');
  return out;
}

/** Positions read from the answer letters; undefined when any AI turn lacks one. */
function letterStages(m: Meeting): Omit<RecordStage, 'sizes' | 'switches'>[] | undefined {
  const ais = new Set(m.participants.filter((p) => p.kind === 'ai').map((p) => p.id));
  const stages = spokenStages(m, ais);
  if (!stages.length) return undefined;
  const out: Omit<RecordStage, 'sizes' | 'switches'>[] = [];
  for (const stage of stages) {
    const turns = lastTurns(m, stage);
    const positions: RecordPosition[] = [];
    for (const p of m.participants) {
      const msg = turns.get(p.id);
      if (!msg) continue;
      const letter = answerLetter(msg.text);
      // Every AI turn must give a letter; the host's counts only when they gave one.
      if (!letter) {
        if (ais.has(p.id)) return undefined;
        continue;
      }
      positions.push({ participantId: p.id, position: letter, label: letter, messageId: msg.id });
    }
    out.push({ stage, round: stageRound(stage, m), blind: [...turns.values()].some((x) => x.blind), positions });
  }
  return out;
}

/** Positions read from the chair's alignment maps (failed maps left out). */
function mapStages(m: Meeting): Omit<RecordStage, 'sizes' | 'switches'>[] {
  const snaps = (m.alignment ?? []).filter((s) => !s.error).sort((a, b) => stageSort(a.stage) - stageSort(b.stage));
  return snaps.map((s) => {
    const turns = lastTurns(m, s.stage);
    const positions: RecordPosition[] = [];
    for (const x of s.positions) {
      if (!x.group) continue;
      const label = s.groups.find((g) => g.key === x.group)?.label ?? x.group;
      positions.push({ participantId: x.participantId, position: x.group, label, messageId: turns.get(x.participantId)?.id });
    }
    return { stage: s.stage, round: s.round, blind: [...turns.values()].some((x) => x.blind), positions };
  });
}

function sizesOf(positions: RecordPosition[]): RecordStage['sizes'] {
  const sizes: RecordStage['sizes'] = [];
  for (const x of positions) {
    const known = sizes.find((s) => s.position === x.position);
    if (known) known.count++;
    else sizes.push({ position: x.position, label: x.label, count: 1 });
  }
  // Stable sort: ties keep the order the positions first appeared in.
  return sizes.sort((a, b) => b.count - a.count);
}

/** The single most common position among the others, if there is one. */
function majorityOf(positions: RecordPosition[], except: string): string | undefined {
  const sizes = sizesOf(positions.filter((x) => x.participantId !== except));
  if (!sizes.length || (sizes.length > 1 && sizes[0].count === sizes[1].count)) return undefined;
  return sizes[0].position;
}

/**
 * The meeting's position record, or undefined when there is nothing to record: no stage in
 * which every AI member gave an answer letter, and no alignment map.
 */
export function positionRecord(m: Meeting): PositionRecord | undefined {
  const letters = letterStages(m);
  const source: RecordSource = letters ? 'letters' : 'map';
  const raw = letters ?? mapStages(m);
  if (!raw.some((s) => s.positions.length)) return undefined;

  const last = new Map<string, { position: string; label: string; stage: string }>();
  const stages: RecordStage[] = [];
  for (const [i, s] of raw.entries()) {
    const prev = i > 0 ? raw[i - 1] : undefined;
    const switches: RecordSwitch[] = [];
    for (const x of s.positions) {
      const before = last.get(x.participantId);
      if (before && before.position !== x.position) {
        const majority = prev ? majorityOf(prev.positions, x.participantId) : undefined;
        switches.push({
          participantId: x.participantId,
          from: before.position,
          fromLabel: before.label,
          fromStage: before.stage,
          to: x.position,
          toLabel: x.label,
          stage: s.stage,
          towardMajority: majority === undefined ? undefined : majority === x.position,
          messageId: x.messageId,
        });
      }
      last.set(x.participantId, { position: x.position, label: x.label, stage: s.stage });
    }
    stages.push({ ...s, sizes: sizesOf(s.positions), switches });
  }
  return { source, stages };
}

// ---------------------------------------------------------------- wording

export function recordStageName(stage: string, lower = false): string {
  const name = stage === 'final' ? 'The final positions' : `Round ${stage.slice(1)}`;
  return lower ? name.charAt(0).toLowerCase() + name.slice(1) : name;
}

/** Where the counts come from, in a few words. */
export function sourceText(source: RecordSource): string {
  return source === 'letters' ? 'exact: counted from the answer letters' : 'the chair’s estimate, from its map';
}

/**
 * How many hold the same position at a stage: "2 of 3 answered B", "all 3 hold the same position",
 * "split 2–2", "no two hold the same position".
 */
export function countText(s: RecordStage, source: RecordSource): string {
  const n = s.positions.length;
  if (!n) return 'nobody held a position';
  const top = s.sizes[0];
  const tied = s.sizes.length > 1 && s.sizes[1].count === top.count;
  const same = source === 'letters' ? `answered ${top.label}` : 'hold the same position';
  if (n === 1) return source === 'letters' ? `1 answered ${top.label}` : '1 member held a position';
  if (top.count === n) return `${n === 2 ? 'both' : `all ${n}`} ${same}`;
  if (n === 2 && top.count === 1) return source === 'letters' ? `the two gave different answers (${s.sizes.map((x) => x.label).join(', ')})` : 'the two hold different positions';
  if (top.count === 1) return source === 'letters' ? `no two gave the same answer (${s.sizes.map((x) => x.label).join(', ')})` : 'no two hold the same position';
  if (tied) return `split ${s.sizes.map((x) => x.count).join('–')}${source === 'letters' ? ` (${s.sizes.map((x) => x.label).join(', ')})` : ''}`;
  return `${top.count} of ${n} ${same}`;
}

/** "1 switched", "2 switched, 1 of them to the position most others held". Empty when nobody did. */
export function switchCountText(s: RecordStage): string {
  const n = s.switches.length;
  if (!n) return '';
  const toward = s.switches.filter((x) => x.towardMajority).length;
  if (!toward) return `${n} switched`;
  if (n === 1) return '1 switched, to the position most others held';
  return `${n} switched, ${toward === n ? 'all' : `${toward} of them`} to the position most others held`;
}

/** One switch in words: "Max switched from A (round 1) to B in round 2, the answer most others gave in round 1." */
export function switchText(x: RecordSwitch, rec: PositionRecord, name: (id: string) => string): string {
  const i = rec.stages.findIndex((s) => s.stage === x.stage);
  const prev = i > 0 ? rec.stages[i - 1] : undefined;
  const what = rec.source === 'letters' ? 'answer' : 'position';
  const fromWhen = prev && prev.stage !== x.fromStage ? ` (${recordStageName(x.fromStage, true)})` : '';
  const when = x.stage === 'final' ? 'in the closing statement' : `in ${recordStageName(x.stage, true)}`;
  const majority =
    x.towardMajority === true && prev
      ? `, the ${what} most others ${rec.source === 'letters' ? 'gave' : 'held'} in ${recordStageName(prev.stage, true)}`
      : x.towardMajority === false && prev
        ? `, not the ${what} most others ${rec.source === 'letters' ? 'gave' : 'held'} in ${recordStageName(prev.stage, true)}`
        : '';
  return `${name(x.participantId)} switched from ${x.fromLabel}${fromWhen} to ${x.toLabel} ${when}${majority}.`;
}

/** The record of one stage in one line: "2 of 3 answered B · 1 switched". */
export function stageLine(s: RecordStage, source: RecordSource): string {
  return [countText(s, source), switchCountText(s)].filter(Boolean).join(' · ');
}

/** The whole meeting in one line: "all 3 answered B · 1 switched in round 2". */
export function recordSummary(rec: PositionRecord): string {
  const last = rec.stages.at(-1)!;
  const where = (s: RecordStage) => (s.stage === 'final' ? 'in the closing statements' : `in round ${s.round}`);
  const switched = rec.stages.filter((s) => s.switches.length);
  const total = switched.reduce((n, s) => n + s.switches.length, 0);
  const moves = !total
    ? 'nobody switched'
    : switched.length === 1
      ? `${total} switched ${where(switched[0])}`
      : `${total} switches: ${switched.map((s) => `${s.switches.length} ${where(s)}`).join(', ')}`;
  return `${countText(last, rec.source)} · ${moves}`;
}

export function participantName(m: Meeting): (id: string) => string {
  const byId = new Map<string, Participant>(m.participants.map((p) => [p.id, p]));
  return (id) => byId.get(id)?.name ?? '?';
}
