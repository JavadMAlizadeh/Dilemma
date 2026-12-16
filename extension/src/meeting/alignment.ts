import type { AlignmentGroup, AlignmentSnapshot, Meeting, Participant } from '../shared/types';
import { aiParticipants, chairOf, displayTitle, transcriptText } from './prompts';

// After each round, and once more after the conclusion, one participant's model
// reads the transcript and maps where everyone stands: which positions exist,
// who holds which, and how far each pair agrees. The room charts the result.

/** The invitee whose model does the analysis: the chair, else the first AI invitee. */
export function analystOf(m: Meeting): Participant | undefined {
  return chairOf(m) ?? aiParticipants(m)[0];
}

export function stageOfRound(round: number): string {
  return `r${round}`;
}

export function roundOfStage(stage: string): number | undefined {
  const match = /^r(\d+)$/.exec(stage);
  return match ? Number(match[1]) : undefined;
}

/** Sort key: rounds in order, the final snapshot last. */
export function stageOrder(stage: string): number {
  return stage === 'final' ? Number.MAX_SAFE_INTEGER : (roundOfStage(stage) ?? 0);
}

const WRAP_UP = /^(Closing statements|Conclusion by|Meeting reopened)/;

/** The meeting as it stood at the end of a stage: for a round, its discussion only. */
export function meetingAtStage(m: Meeting, stage: string): Meeting {
  const round = roundOfStage(stage);
  if (round === undefined) return m;
  return {
    ...m,
    messages: m.messages.filter(
      (x) => x.round <= round && (x.kind === 'speech' || (x.kind === 'system' && !WRAP_UP.test(x.text))),
    ),
  };
}

/** True when an AI invitee spoke in this stage, so there is something to map. */
export function stageHasSpeech(m: Meeting, stage: string): boolean {
  const round = roundOfStage(stage);
  const ais = new Set(aiParticipants(m).map((p) => p.id));
  if (stage === 'final') return m.messages.some((x) => x.kind === 'conclusion');
  return m.messages.some((x) => x.round === round && x.kind === 'speech' && ais.has(x.speakerId));
}

/** Position groups named in earlier snapshots, oldest first, so keys and colors stay put. */
export function knownGroups(m: Meeting, before?: string): AlignmentGroup[] {
  const limit = before ? stageOrder(before) : Number.MAX_SAFE_INTEGER;
  const seen = new Map<string, AlignmentGroup>();
  const snaps = [...(m.alignment ?? [])].sort((a, b) => stageOrder(a.stage) - stageOrder(b.stage));
  for (const s of snaps) {
    if (stageOrder(s.stage) >= limit) continue;
    for (const g of s.groups) seen.set(g.key, { key: g.key, label: g.label });
  }
  return [...seen.values()];
}

/**
 * The shape of an analysis, as a JSON Schema, for models that can be held to one.
 * Names are limited to the participants', so small models can't misspell them.
 */
export function alignmentSchema(m: Meeting, stage: string): object {
  const name = { type: 'string', enum: m.participants.map((p) => p.name) };
  const score = { type: 'number', minimum: 0, maximum: 100 };
  const properties: Record<string, object> = {
    groups: {
      type: 'array',
      items: { type: 'object', properties: { key: { type: 'string' }, label: { type: 'string' } }, required: ['key', 'label'] },
    },
    positions: {
      type: 'array',
      items: {
        type: 'object',
        properties: { name, group: { type: ['string', 'null'] }, stance: { type: 'string' }, confidence: { type: ['number', 'null'], minimum: 0, maximum: 100 } },
        required: ['name', 'group', 'stance', 'confidence'],
      },
    },
    agreement: {
      type: 'array',
      items: { type: 'object', properties: { a: name, b: name, score }, required: ['a', 'b', 'score'] },
    },
  };
  if (stage === 'final') {
    properties.decision = { type: 'array', items: { type: 'object', properties: { name, score }, required: ['name', 'score'] } };
  }
  properties.summary = { type: 'string' };
  return { type: 'object', properties, required: Object.keys(properties) };
}

export const ANALYST_SYSTEM_PROMPT = [
  'You are a neutral meeting analyst.',
  'You read the transcript of a meeting and map where each participant stands on the question.',
  'You never take sides and never add opinions of your own.',
  'Do not use tools, run commands or read files.',
  'Answer with one JSON object and nothing else: no code fences, no commentary.',
].join('\n');

export function alignmentPrompt(m: Meeting, stage: string, maxChars: number): string {
  const view = meetingAtStage(m, stage);
  const round = roundOfStage(stage);
  const people = m.participants.map((p) => `- ${p.name}${p.role ? ` (${p.role})` : ''}${p.kind === 'human' ? ' [host]' : ''}`);
  const previous = knownGroups(m, stage);
  const nextKey = `G${previous.reduce((n, g) => Math.max(n, Number(/^G(\d+)$/.exec(g.key)?.[1] ?? 0)), 0) + 1}`;
  const moment =
    stage === 'final'
      ? 'Map the final positions: what each participant ended on, taking their closing statement as their final word, and compare each with the decision in the conclusion.'
      : `Map the positions as they stand at the end of round ${round}.`;

  const shape = [
    '{',
    '  "groups": [{ "key": "G1", "label": "the position in at most 6 words" }],',
    '  "positions": [{ "name": "exact participant name", "group": "G1", "stance": "their position in at most 14 words", "confidence": 70 }],',
    '  "agreement": [{ "a": "name", "b": "name", "score": 80 }],',
    stage === 'final' ? '  "decision": [{ "name": "name", "score": 90 }],' : '',
    '  "summary": "One sentence: where they overlap and where they split."',
    '}',
  ].filter(Boolean);

  const rules = [
    '- A group is one recommendation. Put participants in the same group when they recommend substantially the same thing, even for different reasons.',
    previous.length
      ? `- Earlier rounds named these positions. Reuse a key when a position is substantially the same; give a new position the next free key, starting at ${nextKey}.\n${previous.map((g) => `  ${g.key}: ${g.label}`).join('\n')}`
      : '- Number the groups G1, G2, ... in the order the positions first appeared.',
    '- Include every AI participant in "positions". Include the host only if they stated a view of their own.',
    '- Someone who has not taken a position gets "group": null and "confidence": null.',
    '- "confidence" is the confidence they stated, else your estimate from how firmly they argued (0-100).',
    '- "agreement" scores every pair of participants who took a position: 100 = same recommendation for the same reasons, 50 = partial overlap, 0 = opposed.',
    stage === 'final'
      ? '- "decision" scores each participant in "positions": how closely their final position matches the decision in the conclusion (100 = fully, 0 = opposed).'
      : '',
    '- Use the participants\' names exactly as listed.',
  ].filter(Boolean);

  return [
    `MEETING: ${displayTitle(m)}`,
    '',
    'THE QUESTION',
    m.agenda.trim(),
    '',
    'PARTICIPANTS',
    ...people,
    '',
    'TRANSCRIPT',
    transcriptText(view, maxChars) || '(Nobody has spoken yet.)',
    '',
    'TASK',
    moment,
    'Return this JSON shape:',
    ...shape,
    '',
    'Rules:',
    ...rules,
  ].join('\n');
}

function clampScore(v: unknown): number | undefined {
  const n = typeof v === 'number' ? v : typeof v === 'string' ? Number.parseFloat(v) : Number.NaN;
  if (!Number.isFinite(n)) return undefined;
  // Some models answer 0-1 instead of 0-100.
  const scaled = n > 0 && n <= 1 && !Number.isInteger(n) ? n * 100 : n;
  return Math.round(Math.max(0, Math.min(100, scaled)));
}

function str(v: unknown, max: number): string {
  return typeof v === 'string' ? v.replace(/\s+/g, ' ').trim().slice(0, max) : '';
}

/** Pulls the JSON object out of a reply, tolerating code fences and stray text. */
export function extractJson(text: string): any {
  const fenced = /```(?:json)?\s*([\s\S]*?)```/i.exec(text);
  const body = fenced ? fenced[1] : text;
  const start = body.indexOf('{');
  const end = body.lastIndexOf('}');
  if (start < 0 || end <= start) throw new Error('The analysis did not contain a JSON object.');
  return JSON.parse(body.slice(start, end + 1));
}

/** Turns the analyst's reply into a snapshot. Throws when it can't be used. */
export function parseAlignment(
  text: string,
  m: Meeting,
  stage: string,
  analystId: string,
  model?: string,
): AlignmentSnapshot {
  let raw: any;
  try {
    raw = extractJson(text);
  } catch (err) {
    throw new Error(`The analysis could not be read: ${err instanceof Error ? err.message : String(err)}`);
  }
  const byName = new Map<string, Participant>();
  for (const p of m.participants) {
    byName.set(p.name.toLowerCase(), p);
    const first = p.name.split(/\s+/)[0].toLowerCase();
    if (!byName.has(first)) byName.set(first, p);
  }
  const who = (v: unknown): Participant | undefined => {
    const name = str(v, 80).replace(/^@/, '').replace(/\s*\(.*\)$/, '').toLowerCase();
    return name ? byName.get(name) ?? byName.get(name.split(/\s+/)[0]) : undefined;
  };

  const groups: AlignmentGroup[] = [];
  for (const g of Array.isArray(raw.groups) ? raw.groups : []) {
    const key = str(g?.key, 12);
    const label = str(g?.label, 80);
    if (key && label && !groups.some((x) => x.key === key)) groups.push({ key, label });
  }
  const keys = new Set(groups.map((g) => g.key));

  const positions: AlignmentSnapshot['positions'] = [];
  for (const pos of Array.isArray(raw.positions) ? raw.positions : []) {
    const p = who(pos?.name);
    if (!p || positions.some((x) => x.participantId === p.id)) continue;
    const group = typeof pos.group === 'string' && keys.has(pos.group.trim()) ? pos.group.trim() : null;
    positions.push({
      participantId: p.id,
      group,
      stance: str(pos.stance, 160),
      confidence: group ? clampScore(pos.confidence) : undefined,
    });
  }
  if (!positions.some((x) => x.group)) throw new Error('The analysis did not place anyone in a position.');

  // Keep only groups someone holds, in key order, so the legend matches the chart.
  const held = new Set(positions.map((x) => x.group).filter(Boolean));
  const usedGroups = groups.filter((g) => held.has(g.key));

  const placed = new Set(positions.filter((x) => x.group).map((x) => x.participantId));
  const agreement: AlignmentSnapshot['agreement'] = [];
  for (const pair of Array.isArray(raw.agreement) ? raw.agreement : []) {
    const a = who(pair?.a);
    const b = who(pair?.b);
    const score = clampScore(pair?.score);
    if (!a || !b || a.id === b.id || score === undefined || !placed.has(a.id) || !placed.has(b.id)) continue;
    if (agreement.some((x) => (x.a === a.id && x.b === b.id) || (x.a === b.id && x.b === a.id))) continue;
    agreement.push({ a: a.id, b: b.id, score });
  }
  // A pair the analyst skipped still has an answer when both hold the same position.
  const ids = [...placed];
  const groupOf = new Map(positions.map((x) => [x.participantId, x.group]));
  for (let i = 0; i < ids.length; i++) {
    for (let j = i + 1; j < ids.length; j++) {
      const [a, b] = [ids[i], ids[j]];
      if (agreement.some((x) => (x.a === a && x.b === b) || (x.a === b && x.b === a))) continue;
      if (groupOf.get(a) === groupOf.get(b)) agreement.push({ a, b, score: 85 });
    }
  }

  let decision: AlignmentSnapshot['decision'];
  if (stage === 'final' && Array.isArray(raw.decision)) {
    decision = [];
    for (const d of raw.decision) {
      const p = who(d?.name);
      const score = clampScore(d?.score);
      if (p && score !== undefined && !decision.some((x) => x.participantId === p.id)) decision.push({ participantId: p.id, score });
    }
  }

  const consensus = agreement.length
    ? Math.round(agreement.reduce((sum, x) => sum + x.score, 0) / agreement.length)
    : placed.size === 1
      ? 100
      : undefined;

  return {
    stage,
    round: roundOfStage(stage) ?? m.round,
    ts: Date.now(),
    analystId,
    model,
    groups: usedGroups,
    positions,
    agreement,
    decision,
    consensus,
    summary: str(raw.summary, 400),
  };
}

/** Stores a snapshot, replacing any earlier one for the same stage. */
export function upsertSnapshot(m: Meeting, snap: AlignmentSnapshot): void {
  const list = (m.alignment ?? []).filter((x) => x.stage !== snap.stage);
  list.push(snap);
  list.sort((a, b) => stageOrder(a.stage) - stageOrder(b.stage));
  m.alignment = list;
}
