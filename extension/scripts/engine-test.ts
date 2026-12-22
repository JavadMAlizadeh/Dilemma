// Tests the meeting engine's turn-taking with a fake provider (no CLIs, no tokens).
//   npm test
import assert from 'node:assert/strict';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { AgentCliAdapter, agentPrompt, parseModelList, printArgs } from '../src/providers/agents/adapter';
import { permissionChoice, runAcpTurn } from '../src/providers/agents/acp';
import { AGENT_PRESETS, agentPreset, type PrintRun } from '../src/providers/agents/presets';
import { cloudCatalog } from '../src/providers/ollama/catalog';
import { deviceCode, signInLink, wantsPastedCode } from '../src/providers/signInOutput';
import { cloudLocalName, isCloudName, prettyCloudName } from '../src/shared/models';
import { parseAlignment } from '../src/meeting/alignment';
import { ALL_LETTERS, extractAnswer, extractDecision, pairAgreement, plurality } from './bench/answer';
import { driveMeeting } from './bench/drive';
import { isToolActivity, LIMIT_RE, resetDelay } from './bench/limits';
import { createMeeting, normalizeMeeting, renameAutoSeats } from '../src/meeting/factory';
import { buildArgs, splitCommand } from '../src/providers/command';
import { contextFor, effortsFor, ThinkFilter } from '../src/providers/ollama/adapter';
import { hfToCatalog, hfVariants, parseLibrarySearch, parseLibraryTags, parseSize } from '../src/providers/ollama/catalog';
import { ollamaUrl } from '../src/providers/ollama/client';
import { friendlyPullError } from '../src/providers/ollama/service';
import { fitOf, parsePullName, prettyModelName, quantOf } from '../src/shared/models';
import { withoutDuplicates } from '../src/providers/registry';
import { displayTitle, initials, seatName, shortTitle } from '../src/shared/util';
import { meetingToMarkdown } from '../src/meeting/minutes';
import { answerLetter, countText, participantName, positionRecord, recordSummary, switchText } from '../src/shared/record';
import { bandText, RELIABILITY_CALIBRATION, reliabilityGap, reliabilityLabel, reliabilityText } from '../src/shared/reliability';
import { argsOf, missingArg, parse, suggestions, type Command } from '../webview/commands';
import { MeetingSession } from '../src/meeting/session';
import { TurnAborted, TurnError, type TurnRequest, type TurnResult } from '../src/providers/types';
import type { Meeting, ProviderInfo, SessionState } from '../src/shared/types';

const providers: ProviderInfo[] = (['claude', 'codex', 'antigravity'] as const).map((id) => ({
  id,
  label: id,
  vendor: id,
  brand: id.charAt(0).toUpperCase() + id.slice(1),
  color: '#888888',
  kind: 'builtin',
  fileAccess: true,
  available: true,
  models: [{ id: 'fake', label: 'Fake' }],
  efforts: [],
  suggestedModel: 'fake',
  suggestedEffort: '',
}));

interface Call {
  name: string;
  kind: string;
}

function kindOf(prompt: string): string {
  if (prompt.includes('Round 1 is blind')) return 'blind';
  if (prompt.includes('addressed you directly')) return 'directed';
  if (prompt.includes('closing statement as')) return 'closing';
  if (prompt.includes('official conclusion')) return 'conclusion';
  return 'speech';
}

function sleep(ms: number, signal: AbortSignal): Promise<void> {
  return new Promise((resolve, reject) => {
    if (signal.aborted) return reject(new TurnAborted());
    const t = setTimeout(resolve, ms);
    signal.addEventListener('abort', () => {
      clearTimeout(t);
      reject(new TurnAborted());
    });
  });
}

/**
 * What the fake analyst answers: everyone apart in round 1, everyone together at the end.
 * r1 overrides round 1: each named participant's group (the host included, when named).
 */
function fakeAnalysis(prompt: string, names: string[], r1?: Record<string, string | null>): string {
  const final = prompt.includes('Map the final positions');
  const round1 = prompt.includes('end of round 1');
  const [a, b, c] = names;
  const groupOf = (n: string) => (round1 && r1 ? (r1[n] ?? null) : final || n !== c ? 'G1' : 'G2');
  const who = round1 && r1 ? Object.keys(r1) : names;
  return '```json\n' + JSON.stringify({
    groups: [{ key: 'G1', label: 'Option A' }, { key: 'G2', label: 'Option B' }],
    positions: who.map((n) => ({ name: n, group: groupOf(n), stance: `${n} on ${groupOf(n)}`, confidence: 70 })),
    agreement: [
      { a, b, score: 80 },
      { a, b: c, score: final ? 70 : 20 },
      { a: b, b: c, score: final ? 60 : 30 },
    ],
    decision: final ? names.map((n) => ({ name: n, score: 90 })) : undefined,
    summary: final ? 'Everyone ended on Option A.' : `${c} prefers Option B.`,
  }) + '\n```';
}

function setup(
  opts: {
    rounds?: number;
    pause?: boolean;
    closing?: boolean;
    delay?: number;
    failOnce?: { name: string; kind?: string }[];
    alignment?: boolean;
    /** Blind first round; off by default, so the other tests cover the in-turn mode. */
    blind?: boolean;
    /** Offer to skip the discussion when the blind answers agree; off by default. */
    skip?: boolean;
    /** The fake analyst's groups for round 1, by name (see fakeAnalysis). */
    r1?: Record<string, string | null>;
    /** A new session for this meeting, as after a VS Code reload; its settings are kept. */
    meeting?: Meeting;
  } = {},
) {
  const meeting = opts.meeting ?? createMeeting({ userName: 'Sam', providers, rounds: opts.rounds ?? 1, agenda: 'Test dilemma?' });
  if (!opts.meeting) {
    // Engine tests use short fixture names; seat names have tests of their own.
    meeting.participants.filter((p) => p.kind === 'ai').forEach((p, i) => (p.name = ['Ada', 'Max', 'Nova'][i]));
    meeting.settings.pauseAfterRound = opts.pause ?? false;
    meeting.settings.closingStatements = opts.closing ?? true;
    meeting.settings.trackAlignment = opts.alignment ?? false;
    meeting.settings.blindFirstRound = opts.blind ?? false;
    meeting.settings.skipWhenAgreed = opts.skip ?? false;
  }
  const calls: Call[] = [];
  const prompts: string[] = [];
  const failOnce = [...(opts.failOnce ?? [])];
  const delay = opts.delay ?? 5;
  const session = new MeetingSession(meeting, {
    async runTurn(_provider, req: TurnRequest): Promise<TurnResult> {
      if (req.systemPrompt.includes('meeting analyst')) {
        const stage = /end of round (\d+)/.exec(req.prompt)?.[1] ?? 'final';
        calls.push({ name: 'analyst', kind: stage });
        const f = failOnce.findIndex((x) => x.name === 'analyst' && (!x.kind || x.kind === stage));
        if (f >= 0) {
          failOnce.splice(f, 1);
          throw new TurnError('analysis failed on purpose');
        }
        await sleep(delay, req.signal);
        return { text: fakeAnalysis(req.prompt, names, opts.r1), model: 'fake' };
      }
      const name = /^You are ([^,.]+)/.exec(req.systemPrompt)?.[1] ?? '?';
      const kind = kindOf(req.prompt);
      prompts.push(req.prompt);
      calls.push({ name, kind });
      const f = failOnce.findIndex((x) => x.name === name && (!x.kind || x.kind === kind));
      if (f >= 0) {
        failOnce.splice(f, 1);
        throw new TurnError(`${name} failed on purpose`);
      }
      for (const piece of ['Hello', ' from ', name]) {
        await sleep(delay, req.signal);
        req.onDelta?.(piece);
      }
      return { text: `Hello from ${name}${kind === 'blind' ? ' (sealed)' : ''}`, model: 'fake' };
    },
    save: () => undefined,
    log: { info: () => undefined, warn: () => undefined, error: () => undefined },
    folders: (m) => m.folders,
    neutralCwd: () => '/tmp',
    limits: () => ({ timeoutMs: 5000, maxTranscriptChars: 50000 }),
  });
  const names = meeting.participants.filter((p) => p.kind === 'ai').map((p) => p.name);
  return { meeting, session, calls, names, prompts };
}

/** Resolves once the engine is idle (not running). */
function idle(session: MeetingSession): Promise<SessionState> {
  return new Promise((resolve) => {
    const check = () => {
      const s = session.state;
      if (!s.running) {
        off();
        resolve(s);
      }
    };
    const off = session.on('state', () => setImmediate(check));
    setImmediate(check);
  });
}

/** Resolves once the engine is idle and no alignment analysis is in flight. */
async function settled(session: MeetingSession): Promise<SessionState> {
  for (;;) {
    const s = await idle(session);
    if (!s.analyzing.length) return s;
    await new Promise((r) => setTimeout(r, 5));
  }
}

/** Read through a function so assertions earlier in a test don't narrow the type. */
const stagesOf = (m: Meeting) => (m.alignment ?? []).map((x) => x.stage);

const seq = (calls: Call[]) => calls.filter((c) => c.name !== 'analyst').map((c) => `${c.name}:${c.kind}`);
const kinds = (m: Meeting) => m.messages.map((x) => x.kind);

/** A meeting with the given turns, for the position record: [name, round or 'closing', text, blind?]. */
function recordMeeting(turns: [string, number | 'closing', string, boolean?][]): Meeting {
  const m = createMeeting({ userName: 'Sam', providers, rounds: 2, agenda: 'Which option?' });
  m.participants.filter((p) => p.kind === 'ai').forEach((p, i) => (p.name = ['Ada', 'Max', 'Nova'][i]));
  const id = (n: string) => m.participants.find((p) => p.name === n)!.id;
  m.messages = turns.map(([n, r, text, blind], i) => ({
    id: `m${i}`,
    speakerId: id(n),
    kind: r === 'closing' ? 'closing' : 'speech',
    text,
    round: r === 'closing' ? 2 : r,
    ts: i,
    blind,
  }));
  m.round = 2;
  m.status = 'active';
  return m;
}

/** A map snapshot in which each named member holds a group ("G1", "G2"; null: no position). */
function snap(m: Meeting, stage: string, groups: Record<string, string | null>): NonNullable<Meeting['alignment']>[number] {
  const id = (n: string) => m.participants.find((p) => p.name === n)!.id;
  return {
    stage,
    round: stage === 'final' ? m.round : Number(stage.slice(1)),
    ts: 0,
    analystId: id('Ada'),
    groups: [{ key: 'G1', label: 'Ship now' }, { key: 'G2', label: 'Wait a month' }],
    positions: Object.entries(groups).map(([n, g]) => ({ participantId: id(n), group: g, stance: '' })),
    agreement: [],
    summary: '',
  };
}

const tests: [string, () => Promise<void>][] = [
  [
    'position record: reads "Answer: X" only where the letter ends a line; the last one wins',
    async () => {
      assert.equal(answerLetter('I lean B.\n\nAnswer: C'), 'C');
      assert.equal(answerLetter('**Answer:** (D)'), 'D');
      assert.equal(answerLetter('Final answer: [J].'), 'J');
      assert.equal(answerLetter('Answer: A\nOn reflection...\nANSWER: B'), 'B');
      assert.equal(answerLetter('Answer: I think it is B'), undefined, 'a sentence is not an answer line');
      assert.equal(answerLetter('The answer is B'), undefined);
      assert.equal(answerLetter('Answer: K'), undefined, 'only A to J');
      assert.equal(answerLetter('Peer-reviewed sources are key. Answer: B'), 'B', 'at the end of a sentence, as models often write it');
      assert.equal(answerLetter('I go with Saturn.\nAnswer: Saturn'), undefined, 'a name is not a letter');
      assert.equal(answerLetter('My answer: B, though I may change it.'), undefined, 'the letter must end the line');
    },
  ],
  [
    'position record: exact counts from the answer letters, switches and the majority they moved to',
    async () => {
      const m = recordMeeting([
        ['Ada', 1, 'Answer: A', true],
        ['Max', 1, 'Answer: B', true],
        ['Nova', 1, 'Answer: B', true],
        ['Sam', 2, 'I have no letter, just a remark.'],
        ['Ada', 2, 'Convinced.\nAnswer: B'],
        ['Max', 2, 'Answer: C'],
        ['Nova', 2, 'Answer: B'],
        ['Ada', 'closing', 'Answer: B'],
        ['Max', 'closing', 'Answer: B'],
        ['Nova', 'closing', 'Answer: B'],
      ]);
      const rec = positionRecord(m)!;
      assert.equal(rec.source, 'letters', "the host's remark without a letter doesn't matter");
      assert.deepEqual(rec.stages.map((s) => s.stage), ['r1', 'r2', 'final']);
      assert.equal(rec.stages[0].blind, true);
      assert.equal(countText(rec.stages[0], rec.source), '2 of 3 answered B');
      const [ada, max] = rec.stages[1].switches;
      assert.equal(ada.towardMajority, true, 'both others answered B in round 1');
      assert.equal(max.towardMajority, undefined, 'the others split A and B in round 1');
      assert.equal(ada.messageId, 'm4');
      assert.equal(countText(rec.stages[1], rec.source), '2 of 3 answered B');
      assert.equal(rec.stages[2].switches[0].towardMajority, true, 'Max back to B, which both others gave in round 2');
      const name = participantName(m);
      assert.equal(switchText(ada, rec, name), 'Ada switched from A to B in round 2, the answer most others gave in round 1.');
      assert.equal(recordSummary(rec), 'all 3 answered B · 3 switches: 2 in round 2, 1 in the closing statements');
      const md = meetingToMarkdown(m);
      assert.match(md, /## Position record\n\n\*Exact: counted from the answer letters\.\*/);
      assert.match(md, /\| Round 1 \(blind\) \| 2 of 3 answered B \| — \|/);
      assert.match(md, /\| Max \| B \| C \| B \|/);
      assert.doesNotMatch(md, /conform/i);
    },
  ],
  [
    "position record: without a letter in every AI turn it falls back to the chair's maps, marked as an estimate",
    async () => {
      const m = recordMeeting([
        ['Ada', 1, 'Answer: A'],
        ['Max', 1, 'We should wait.'],
        ['Nova', 1, 'Answer: B'],
        ['Ada', 2, 'Still shipping.'],
        ['Max', 2, 'Fine, ship it.'],
        ['Nova', 2, 'Ship.'],
      ]);
      assert.equal(positionRecord(m), undefined, 'no letters and no maps: nothing to record');
      assert.doesNotMatch(meetingToMarkdown(m), /Position record/);
      m.alignment = [
        snap(m, 'r1', { Ada: 'G1', Max: 'G2', Nova: null }),
        { ...snap(m, 'r2', {}), error: 'failed' },
        snap(m, 'final', { Ada: 'G1', Max: 'G1', Nova: 'G1' }),
      ];
      const rec = positionRecord(m)!;
      assert.equal(rec.source, 'map');
      assert.deepEqual(rec.stages.map((s) => s.stage), ['r1', 'final'], 'a failed map is left out');
      assert.equal(countText(rec.stages[0], rec.source), 'the two hold different positions', 'Nova had no position');
      assert.equal(countText(rec.stages[1], rec.source), 'all 3 hold the same position');
      const [sw] = rec.stages[1].switches;
      assert.equal(sw.towardMajority, true, 'Ada was the only other member with a position in round 1');
      assert.equal(switchText(sw, rec, participantName(m)), 'Max switched from Wait a month to Ship now in the closing statement, the position most others held in round 1.');
      assert.equal(recordSummary(rec), 'all 3 hold the same position · 1 switched in the closing statements');
      assert.match(meetingToMarkdown(m), /\*The chair’s estimate, from its map\. Check it against the turns\.\*/);
    },
  ],
  [
    'reliability label: the bands match the calibration written by benchmark/label_calibration.py',
    async () => {
      const file = path.join(__dirname, '..', '..', 'benchmark', 'results', 'main', 'label_calibration.json');
      const saved = JSON.parse(fs.readFileSync(file, 'utf8'));
      assert.equal(saved.source, RELIABILITY_CALIBRATION.source);
      assert.equal(saved.questions, RELIABILITY_CALIBRATION.questions);
      assert.equal(saved.cases, RELIABILITY_CALIBRATION.cases);
      assert.deepEqual(saved.bands, RELIABILITY_CALIBRATION.bands.map((b) => ({ min: b.min, right: b.right, cases: b.cases, low: b.low, high: b.high })));
      assert.equal(RELIABILITY_CALIBRATION.bands.reduce((n, b) => n + b.cases, 0), RELIABILITY_CALIBRATION.cases);
    },
  ],
  [
    "reliability label: from the chair's final consensus, only for a multiple-choice meeting of different models",
    async () => {
      const m = recordMeeting([
        ['Ada', 1, 'Answer: A', true],
        ['Max', 1, 'Answer: B', true],
        ['Nova', 1, 'Answer: B', true],
        ['Ada', 2, 'Answer: B'],
        ['Max', 2, 'Answer: B'],
        ['Nova', 2, 'Answer: B'],
      ]);
      const ais = m.participants.filter((p) => p.kind === 'ai');
      ais.forEach((p, i) => ((p.provider = (['claude', 'codex', 'antigravity'] as const)[i]), (p.model = '')));
      m.conclusion = 'Answer: B';
      m.status = 'concluded';
      assert.equal(reliabilityGap(m), 'no final map with a consensus');
      const final = { ...snap(m, 'final', { Ada: 'G1', Max: 'G1', Nova: 'G1' }), consensus: 92 };
      m.alignment = [final];
      const label = reliabilityLabel(m)!;
      assert.equal(label.band.min, 90);
      assert.equal(label.percent, 97);
      assert.equal(bandText(label), '90 or more');
      assert.equal(reliabilityText(label), 'Groups whose chair rated their consensus 90 or more were right in 97% of our tests (507 of 522).');
      const md = meetingToMarkdown(m);
      assert.match(md, /\*\*Reliability label\.\*\* The chair rated the group's final consensus 92\. Groups whose chair rated their consensus 90 or more/);
      assert.match(md, /Not tested on open questions, so never shown for them\./);

      const at = (c: number) => ((final.consensus = c), reliabilityLabel(m)!);
      assert.equal(bandText(at(89)), '80–89');
      assert.equal(at(89).percent, 90);
      assert.equal(bandText(at(80)), '80–89');
      assert.equal(bandText(at(79)), 'under 80');
      assert.equal(at(0).percent, 70);
      assert.equal(bandText(at(100)), '90 or more');

      ais.forEach((p) => ((p.provider = 'claude'), (p.model = 'haiku')));
      assert.equal(reliabilityGap(m), 'every AI member is the same model', 'copies of one model: the number told nothing');
      ais[2].model = 'opus';
      assert.ok(reliabilityLabel(m), 'two different models are enough');
      m.messages[5].text = 'B, without a letter line';
      assert.equal(reliabilityGap(m), 'not a multiple-choice question', 'an open question has no answer key');
      assert.doesNotMatch(meetingToMarkdown(m), /Reliability label/);
      m.messages[5].text = 'Answer: B';
      m.alignment = [{ ...final, error: 'failed' }];
      assert.equal(reliabilityLabel(m), undefined, 'a failed final map gives no label');
    },
  ],
  [
    'blind round: nobody sees another answer in round 1; round 2 sees them all, marked blind',
    async () => {
      const { meeting, session, calls, prompts } = setup({ rounds: 2, closing: false, blind: true });
      session.start();
      await idle(session);
      assert.deepEqual(seq(calls), ['Ada:blind', 'Max:blind', 'Nova:blind', 'Ada:speech', 'Max:speech', 'Nova:speech', 'Ada:conclusion']);
      for (const p of prompts.slice(0, 3)) {
        assert.ok(!p.includes('Hello from'), 'a blind turn saw an answer');
        assert.ok(p.includes('(Nobody has spoken yet.)') || p.includes('blind: everyone answers'));
      }
      const r1 = meeting.messages.filter((x) => x.round === 1 && x.kind === 'speech');
      assert.equal(r1.length, 3);
      assert.ok(r1.every((x) => x.blind === true));
      assert.ok(meeting.messages.filter((x) => x.round === 2 && x.kind === 'speech').every((x) => !x.blind));
      assert.match(meeting.messages[0].text, /^Round 1 of 2 · blind/);
      const ada2 = prompts[3];
      for (const n of ['Ada', 'Max', 'Nova']) assert.ok(ada2.includes(`Hello from ${n} (sealed)`));
      assert.ok(ada2.includes('[answered blind]'));
      assert.ok(ada2.includes('were given blind'));
      // Only the first turn after the blind round carries the note.
      assert.ok(!prompts[6].includes('were given blind'));
      assert.match(meetingToMarkdown(meeting), /\*\*Max\*\* \(.*\) — answered blind:/);
    },
  ],
  [
    'blind round: the human answers first, sealed until everyone has answered',
    async () => {
      const { meeting, session, calls, prompts } = setup({ rounds: 2, closing: false, blind: true, pause: true });
      session.start();
      let s = await idle(session);
      assert.equal(s.blindAnswerDue, true);
      assert.equal(s.awaitingUser, true);
      assert.equal(calls.length, 0);
      session.say('My own answer: option B');
      s = await idle(session);
      assert.equal(s.blindAnswerDue, false);
      const mine = meeting.messages.find((x) => x.speakerId === 'you');
      assert.equal(mine?.blind, true);
      assert.equal(mine?.round, 1);
      assert.deepEqual(seq(calls), ['Ada:blind', 'Max:blind', 'Nova:blind']);
      for (const p of prompts) assert.ok(!p.includes('option B') && !p.includes('Hello from'));
      session.continue();
      await idle(session);
      assert.ok(prompts[3].includes('My own answer: option B'));
      assert.match(prompts[3], /Sam \(Host\) \[host, answered blind\]/);
    },
  ],
  [
    'blind round: Continue skips the human answer; the members still answer blind',
    async () => {
      const { meeting, session, calls, prompts } = setup({ rounds: 1, closing: false, blind: true, pause: true });
      session.start();
      assert.equal((await idle(session)).blindAnswerDue, true);
      session.continue();
      await idle(session);
      assert.deepEqual(seq(calls).slice(0, 3), ['Ada:blind', 'Max:blind', 'Nova:blind']);
      assert.ok(!meeting.messages.some((x) => x.speakerId === 'you'));
      for (const p of prompts.slice(0, 3)) assert.ok(!p.includes('Hello from'));
    },
  ],
  [
    'blind round: a remark or @mention during it is heard only once the blind answers are in',
    async () => {
      const { session, calls, prompts } = setup({ rounds: 1, closing: false, blind: true, delay: 15 });
      session.start();
      await new Promise((r) => setTimeout(r, 20));
      session.say('@Nova what about the cost?');
      await idle(session);
      assert.deepEqual(seq(calls), ['Ada:blind', 'Max:blind', 'Nova:blind', 'Nova:directed', 'Ada:conclusion']);
      for (const p of prompts.slice(0, 3)) assert.ok(!p.includes('what about the cost') && !p.includes('Hello from'));
      assert.ok(prompts[3].includes('what about the cost') && prompts[3].includes('Hello from Ada (sealed)'));
    },
  ],
  [
    'blind round: a failed blind turn retried stays blind',
    async () => {
      const { meeting, session, calls, prompts } = setup({ rounds: 1, closing: false, blind: true, failOnce: [{ name: 'Max', kind: 'blind' }] });
      session.start();
      await idle(session);
      const err = meeting.messages.find((x) => x.kind === 'error');
      assert.equal(err?.retry?.blind, true);
      session.retry(err!.id);
      await idle(session);
      assert.deepEqual(seq(calls), ['Ada:blind', 'Max:blind', 'Max:blind', 'Nova:blind', 'Ada:conclusion']);
      assert.ok(!prompts[2].includes('Hello from Ada'));
      assert.equal(meeting.messages.find((x) => x.speakerId === meeting.participants[2].id && x.kind === 'speech')?.blind, true);
    },
  ],
  [
    'blind round: after a reload it is finished blind by those who had not answered',
    async () => {
      const first = setup({ rounds: 2, closing: false, blind: true, pause: true, delay: 15 });
      first.session.start();
      first.session.continue();
      // "Reload" once the first member has answered, while the second is speaking.
      while (!first.meeting.messages.some((x) => x.kind === 'speech' && x.blind)) await new Promise((r) => setTimeout(r, 2));
      first.session.dispose();
      const m = first.meeting;
      const done = m.messages.filter((x) => x.kind === 'speech' && x.blind).map((x) => x.speakerId);
      assert.ok(done.length >= 1 && done.length < 3, `expected a cut-off blind round, got ${done.length} answers`);
      const again = setup({ meeting: m });
      const s = again.session.state;
      assert.equal(s.blindAnswerDue, false);
      assert.equal(s.queue.length, 3 - done.length);
      again.session.continue();
      await idle(again.session);
      assert.ok(seq(again.calls).every((c) => c.endsWith(':blind')));
      for (const p of again.prompts) assert.ok(!p.includes('Hello from'));
      assert.equal(m.messages.filter((x) => x.round === 1 && x.kind === 'speech' && x.blind).length, 3);
    },
  ],
  [
    'skip: when all blind answers agree, the meeting stops and offers to go straight to the conclusion',
    async () => {
      const agree = { Ada: 'G1', Max: 'G1', Nova: 'G1' };
      const { meeting, session, calls } = setup({ rounds: 2, closing: true, blind: true, alignment: true, skip: true, r1: agree });
      session.start();
      const s = await idle(session);
      assert.deepEqual(seq(calls), ['Ada:blind', 'Max:blind', 'Nova:blind'], 'no round 2 before the human picks, even on autopilot');
      assert.deepEqual(s.skipOffer, { position: 'Option A', count: 3 });
      assert.equal(s.awaitingUser, true);
      assert.equal(meeting.status, 'active');
      session.skipToConclusion();
      await settled(session);
      assert.deepEqual(seq(calls), ['Ada:blind', 'Max:blind', 'Nova:blind', 'Ada:conclusion'], 'no discussion and no closing statements');
      assert.equal(meeting.status, 'concluded');
      assert.ok(meeting.messages.some((x) => x.kind === 'system' && x.text === 'Discussion skipped: all 3 gave the same answer in the blind round'));
      assert.equal(session.state.skipOffer, undefined);
      assert.match(meetingToMarkdown(meeting), /Discussion skipped/);
    },
  ],
  [
    'skip: Discuss anyway (Continue) starts round 2 and the offer goes',
    async () => {
      const { session, calls } = setup({ rounds: 2, closing: false, blind: true, alignment: true, skip: true, r1: { Ada: 'G1', Max: 'G1', Nova: 'G1' } });
      session.start();
      assert.ok((await idle(session)).skipOffer);
      session.continue();
      const s = await settled(session);
      assert.equal(s.skipOffer, undefined);
      assert.deepEqual(seq(calls), ['Ada:blind', 'Max:blind', 'Nova:blind', 'Ada:speech', 'Max:speech', 'Nova:speech', 'Ada:conclusion']);
      session.skipToConclusion();
      assert.equal(seq(calls).length, 7, 'a declined offer cannot be taken later');
    },
  ],
  [
    'skip: a remark from the human declines the offer; the room discusses it',
    async () => {
      const { meeting, session, calls } = setup({ rounds: 2, closing: false, blind: true, alignment: true, skip: true, pause: true, r1: { Ada: 'G1', Max: 'G1', Nova: 'G1' } });
      session.start();
      session.continue();
      assert.ok((await idle(session)).skipOffer);
      session.say('But what about the cost?');
      await idle(session);
      assert.deepEqual(seq(calls).slice(3), ['Ada:speech', 'Max:speech', 'Nova:speech']);
      assert.equal(meeting.round, 2);
    },
  ],
  [
    'skip: no offer when the blind answers differ; the meeting runs on as before',
    async () => {
      const { session, calls } = setup({ rounds: 2, closing: false, blind: true, alignment: true, skip: true });
      session.start();
      const s = await settled(session);
      assert.equal(s.skipOffer, undefined);
      assert.deepEqual(seq(calls), ['Ada:blind', 'Max:blind', 'Nova:blind', 'Ada:speech', 'Max:speech', 'Nova:speech', 'Ada:conclusion']);
    },
  ],
  [
    'skip: the host\'s blind answer counts; a different one means no offer',
    async () => {
      for (const [sam, offered] of [['G1', true], ['G2', false]] as const) {
        const { session } = setup({ rounds: 2, closing: false, blind: true, alignment: true, skip: true, pause: true, r1: { Ada: 'G1', Max: 'G1', Nova: 'G1', Sam: sam } });
        session.start();
        session.say('My answer');
        const s = await settled(session);
        assert.deepEqual(s.skipOffer, offered ? { position: 'Option A', count: 4 } : undefined, `host in ${sam}`);
      }
    },
  ],
  [
    'bench harness: takes the skip offer and drives the meeting to its conclusion',
    async () => {
      const agree = { Ada: 'G1', Max: 'G1', Nova: 'G1' };
      const taken = setup({ rounds: 2, closing: false, blind: true, alignment: true, skip: true, r1: agree });
      assert.deepEqual(await driveMeeting(taken.session), { skipOffer: { position: 'Option A', count: 3 } });
      assert.deepEqual(seq(taken.calls), ['Ada:blind', 'Max:blind', 'Nova:blind', 'Ada:conclusion']);
      assert.equal(taken.meeting.status, 'concluded');
      assert.ok((taken.meeting.alignment ?? []).some((x) => x.stage === 'final'), 'resolves only once the final map is in');
      const apart = setup({ rounds: 2, closing: false, blind: true, alignment: true, skip: true });
      assert.deepEqual(await driveMeeting(apart.session), {});
      assert.equal(seq(apart.calls).length, 7);
      assert.equal(apart.meeting.status, 'concluded');
      const inTurn = setup({ rounds: 2, closing: false, alignment: true, r1: agree });
      assert.deepEqual(await driveMeeting(inTurn.session), {}, 'round 1 harness settings: no blind round, no offer');
      assert.deepEqual(seq(inTurn.calls), ['Ada:speech', 'Max:speech', 'Nova:speech', 'Ada:speech', 'Max:speech', 'Nova:speech', 'Ada:conclusion']);
    },
  ],
  [
    'bench harness: usage-limit messages and when the quota resets',
    async () => {
      for (const msg of [
        "You've hit your weekly limit · resets 10am (America/New_York) · out of usage credits",
        "You've hit your 5-hour limit · resets 7am (America/New_York) · out of usage credits",
        'Individual quota reached. Please upgrade your subscription to increase your limits. Resets in 3h58m56s.',
        'Error: 429 Too Many Requests',
      ]) assert.ok(LIMIT_RE.test(msg), msg);
      for (const msg of ['Claude Code process exited with code 1', 'Timed out after 600 s', 'returned no answer']) assert.ok(!LIMIT_RE.test(msg), msg);
      // 2026-12-21 15:30 in New York (EST, UTC-5) is 20:30 UTC.
      const now = Date.UTC(2026, 11, 21, 20, 30);
      const h = 3_600_000;
      assert.equal(resetDelay('Resets in 3h58m56s.', now), 3 * h + 58 * 60_000 + 56_000);
      assert.equal(resetDelay('try again in 35m', now), 35 * 60_000);
      assert.equal(resetDelay("You've hit your weekly limit · resets 10am (America/New_York) · out of usage credits", now), 18.5 * h, 'the next 10am in New York');
      assert.equal(resetDelay('resets 7:45pm (America/New_York)', now), 4.25 * h, 'later the same day');
      assert.equal(resetDelay('resets 10am (Europe/Berlin)', now), 12.5 * h, 'another zone: 21:30 in Berlin now');
      assert.equal(resetDelay('resets Wed 10am (America/New_York)', now), 42.5 * h, 'a weekday: Monday now');
      assert.equal(resetDelay('resets Dec 24, 10am (America/New_York)', now), 66.5 * h);
      // Summer time in New York starts 2027-03-14: from 7am EST on the 13th to 10am EDT on the 15th is 50 hours, not 51.
      assert.equal(resetDelay('resets Mar 15, 10am (America/New_York)', Date.UTC(2027, 2, 13, 12)), 50 * h, 'across the switch to summer time');
      assert.equal(resetDelay('resets 10am (Not/AZone)', now) !== undefined, true, 'an unknown zone falls back to the local one');
      assert.equal(resetDelay('quota exceeded', now), undefined);
      assert.equal(resetDelay('Resets in 55h14m7s.', now), (55 * 60 + 14) * 60_000 + 7000);
      assert.equal(resetDelay('Resets in 300h.', now), undefined, 'longer than 8 days: a misparse');
    },
  ],
  [
    'bench harness: tool use is told apart from thinking',
    async () => {
      assert.equal(isToolActivity('thinking'), false);
      assert.equal(isToolActivity('loading the model'), false);
      for (const label of ['running ls -la', 'searching the web', 'calling fetch', 'reading src/app.ts']) assert.equal(isToolActivity(label), true, label);
    },
  ],
  [
    'skip: off, without the map, or after a failed map, nothing waits and nothing is offered',
    async () => {
      const agree = { Ada: 'G1', Max: 'G1', Nova: 'G1' };
      for (const opts of [
        { skip: false, alignment: true },
        { skip: true, alignment: false },
        { skip: true, alignment: true, failOnce: [{ name: 'analyst', kind: '1' }] },
      ]) {
        const { session, calls } = setup({ rounds: 2, closing: false, blind: true, r1: agree, ...opts });
        session.start();
        const s = await settled(session);
        assert.equal(s.skipOffer, undefined, JSON.stringify(opts));
        assert.equal(seq(calls).length, 7, JSON.stringify(opts));
      }
    },
  ],
  [
    'skip: a member who sits out the blind round, or a failed blind turn, means no offer',
    async () => {
      const agree = { Ada: 'G1', Max: 'G1', Nova: 'G1' };
      const failed = setup({ rounds: 2, closing: false, blind: true, alignment: true, skip: true, r1: agree, failOnce: [{ name: 'Max', kind: 'blind' }] });
      failed.session.start();
      await idle(failed.session);
      failed.session.continue();
      assert.equal((await settled(failed.session)).skipOffer, undefined);
      // Two who answered and agree still get the offer when the third sits out.
      const muted = setup({ rounds: 2, closing: false, blind: true, alignment: true, skip: true, r1: { Ada: 'G1', Max: 'G1' } });
      muted.session.setMuted(muted.meeting.participants.find((p) => p.name === 'Nova')!.id, true);
      muted.session.start();
      assert.deepEqual((await idle(muted.session)).skipOffer, { position: 'Option A', count: 2 });
    },
  ],
  [
    'skip: a remark typed while round 1 is being mapped goes first, and no offer is made',
    async () => {
      const { session, calls } = setup({ rounds: 2, closing: false, blind: true, alignment: true, skip: true, delay: 20, r1: { Ada: 'G1', Max: 'G1', Nova: 'G1' } });
      session.start();
      while (!calls.some((c) => c.name === 'analyst')) await new Promise((r) => setTimeout(r, 2));
      session.say('Wait, consider the cost');
      const s = await settled(session);
      assert.equal(s.skipOffer, undefined);
      assert.deepEqual(seq(calls).slice(3, 6), ['Ada:speech', 'Max:speech', 'Nova:speech']);
    },
  ],
  [
    'skip: the offer stands again after a reload',
    async () => {
      const first = setup({ rounds: 2, closing: false, blind: true, alignment: true, skip: true, r1: { Ada: 'G1', Max: 'G1', Nova: 'G1' } });
      first.session.start();
      assert.ok((await settled(first.session)).skipOffer);
      first.session.dispose();
      const again = setup({ meeting: first.meeting });
      assert.deepEqual(again.session.state.skipOffer, { position: 'Option A', count: 3 });
      again.session.skipToConclusion();
      await idle(again.session);
      assert.deepEqual(seq(again.calls), ['Ada:conclusion']);
    },
  ],
  [
    'skip: new meetings default to it',
    async () => {
      assert.equal(createMeeting({ userName: 'Sam', providers, rounds: 3 }).settings.skipWhenAgreed, true);
    },
  ],
  [
    'blind round off: members speak in turn and see the earlier answers (1.0.x behaviour)',
    async () => {
      const { meeting, session, calls, prompts } = setup({ rounds: 1, closing: false, blind: false });
      session.start();
      await idle(session);
      assert.deepEqual(seq(calls), ['Ada:speech', 'Max:speech', 'Nova:speech', 'Ada:conclusion']);
      assert.ok(prompts[1].includes('Hello from Ada'));
      assert.ok(!meeting.messages.some((x) => x.blind));
      assert.equal(meeting.messages[0].text, 'Round 1 of 1');
    },
  ],
  [
    'blind round: new meetings default to it; meetings from 1.0.x load with it',
    async () => {
      assert.equal(createMeeting({ userName: 'Sam', providers, rounds: 3 }).settings.blindFirstRound, true);
      assert.equal(normalizeMeeting({ id: 'old', settings: { rounds: 3, turnOrder: 'fixed' } }).settings.blindFirstRound, true);
    },
  ],
  [
    'benchmark: reads the answer letter out of a reply',
    async () => {
      const cases: [string, string | undefined][] = [
        ['Long reasoning...\nAnswer: C', 'C'],
        ['**Answer:** (B)', 'B'],
        ['Final answer: D.', 'D'],
        ['I said Answer: A before, but now Answer: B', 'B'],
        ['ANSWER: [c]', 'C'],
        ['Answer - D', 'D'],
        ['So the correct answer is (A), because the shift is larger.', 'A'],
        ['## Decision\nThe group agrees. Answer: C — the ester.', 'C'],
        ['## Decision\nNo consensus. The leading option is B.\n\nAnswer: B', 'B'],
        ['Reasoning about A and B here.\n\n**D**', 'D'],
        ['I go with option B.', 'B'],
        ['Answer: As I argued, the ring strain dominates.', undefined],
        ['Answer: Because A) is wrong', undefined],
        ['The answers differ: Bob thinks so.', undefined],
        ['', undefined],
        ['Answer: E', undefined],
        ['Answer: C\n\nWhy: (A) fails because...', 'C'],
      ];
      for (const [text, want] of cases) assert.equal(extractAnswer(text), want, JSON.stringify(text));
      assert.equal(extractAnswer('I think the answer is a subtle one.'), undefined, 'a lowercase article is not a letter');
      const conclusions: [string, string | undefined][] = [
        ['## Decision\nAnswer: C\n\n## Why\n- Option B fails.', 'C'],
        ['## Decision\nNo consensus. Leading option is C, (1+nv)/(n+v).\n\n## Why\n- Option A gives more than 1.', 'C'],
        ['## Decision\nNo consensus is needed: all participants converged on D, so the group recommends D, ΔP_z = ħ/√2.\n\n## Why\n- Option B would require the range.', 'D'],
        ['## Decision\nNo consensus needed: the group unanimously recommends option A, r = (0,0,0).\n\n## Why\n- Option B is the pure state.', 'A'],
        ['## Decision\nThe group is split between B and C.\n\n## Why\n- Option B ...', undefined],
        ['## Decision\nA careful reading favours the ester.\n\n## Why\n- Option D ...', undefined],
        ['## Why\n- Option B fails.', undefined],
        ['## Decision\nChoose **C) 8**. Product 4 has eight environments.\n\n## Why', 'C'],
        ['## Decision\nRecommend **A**: under the usual model.\n\n## Why', 'A'],
        ['## Decision\nAdopt C (4π). The integral equals the flux.\n\n## Why\n- Option A is wrong.', 'C'],
      ];
      for (const [text, want] of conclusions) assert.equal(extractDecision(text), want, JSON.stringify(text));
      const ten = ALL_LETTERS;
      const tenCases: [string, string | undefined][] = [
        ['Long reasoning...\nAnswer: H', 'H'],
        ['**Answer:** (J)', 'J'],
        ['Answer: E', 'E'],
        ['Answer: I', 'I'],
        ['Answer: (I) because the flux is conserved.', 'I'],
        ["Answer: I think it's G.\n\nAnswer: G", 'G'],
        ['Answer: I think the second one.', undefined],
        ["Answer: I'm not sure.", undefined],
        ['Answer: A proton is released.', undefined],
        ['Answer: a', undefined],
        ['Answer: K', undefined],
        ['Reasoning.\n\n**F**', 'F'],
        ['So the correct answer is (F).', 'F'],
        ['I go with option H.', 'H'],
        ['The offered choices are flawed. Hence the intended choice is **B**.', 'B'],
        ['Reasoning.\nSo it must be **(G)**, not **(G)** again.', 'G'],
        ['Either **B** or **C** fits.', undefined],
        ['**B.** By the grid-minor theorem.\nThus C contains the grid.', 'B'],
        ['**D) Recursively enumerable subsets of the naturals**\n\nThe set is r.e. but not recursive.', 'D'],
        ['**(C)**\nBecause the mass cancels.', 'C'],
        ['**A proton** carries the charge.\nSo nothing more to add.', undefined],
        ['**Analysis.** The rate doubles.\nNo option fits.', undefined],
        ['**B)** First thought.\nOn reflection, Answer: E', 'E'],
        ['Answer: D\n\nThe last line mentions **B**.', 'D'],
      ];
      for (const [text, want] of tenCases) assert.equal(extractAnswer(text, ten), want, `A-J ${JSON.stringify(text)}`);
      assert.equal(extractAnswer('Answer: E'), undefined, 'GPQA reads only A to D');
      assert.equal(extractAnswer('So the best fit is **C**.'), 'C', 'a bold letter in the last line, as a last resort');
      assert.equal(extractDecision('## Decision\nThe group recommends option H, 4.2 kJ.\n\n## Why\n- Option B fails.', ten), 'H');
      assert.equal(extractDecision('## Decision\nAnswer: J\n\n## Why\n- Option A fails.', ten), 'J');
      assert.equal(plurality(['A', 'B', 'A']), 'A');
      assert.equal(plurality(['A', 'B', 'C'], ['C']), 'C', 'a three-way tie goes to the tie-breaker');
      assert.equal(plurality(['A', 'B', undefined], ['B']), 'B');
      assert.equal(plurality([undefined, undefined]), undefined);
      assert.equal(pairAgreement(['A', 'A', 'A']), 1);
      assert.equal(pairAgreement(['A', 'A', 'B']), 1 / 3);
      assert.equal(pairAgreement(['A', undefined, undefined]), 0);
    },
  ],
  [
    'a muted invitee sits out rounds and closing statements until unmuted, but still answers @mentions',
    async () => {
      const { meeting, session, calls } = setup({ rounds: 3, pause: true, delay: 1 });
      const [ada, max, nova] = meeting.participants.filter((p) => p.kind === 'ai');
      session.start();
      await idle(session);
      session.setMuted(max.id, true);
      session.continue();
      let s = await idle(session);
      assert.deepEqual(seq(calls).slice(3), ['Ada:speech', 'Nova:speech'], 'round 2 without Max');
      assert.ok(meeting.messages.some((x) => x.kind === 'system' && x.text === 'Round 2 of 3 · Max sits out'));
      session.setMuted(max.id, false);
      session.continue();
      s = await idle(session);
      assert.deepEqual(seq(calls).slice(5), ['Ada:speech', 'Max:speech', 'Nova:speech'], 'Max is back in round 3');
      assert.equal(max.muted, undefined);
      // Muting mid-round takes them out of the rest of it.
      session.setMuted(nova.id, true);
      session.say('@Nova what do you think?');
      s = await idle(session);
      assert.equal(seq(calls).at(-1), 'Nova:directed', 'a mention still reaches a muted invitee');
      session.setMuted(ada.id, true);
      session.setMuted(max.id, true);
      session.continue();
      s = await idle(session);
      assert.ok(s.awaitingUser && meeting.round === 3, 'with everyone muted no round starts');
      session.setMuted(max.id, false);
      session.conclude();
      await idle(session);
      assert.deepEqual(seq(calls).slice(-2), ['Max:closing', 'Ada:conclusion'], 'only the unmuted close; the chair still concludes');
      assert.equal(meeting.status, 'concluded');
    },
  ],
  [
    'alignment is mapped after each round and after the conclusion, without holding up the meeting',
    async () => {
      const { meeting, session, calls, names } = setup({ rounds: 2, alignment: true });
      session.start();
      await settled(session);
      assert.equal(meeting.status, 'concluded');
      assert.equal(seq(calls).length, 10, 'every turn still ran');
      assert.deepEqual(calls.filter((c) => c.name === 'analyst').map((c) => c.kind), ['1', '2', 'final']);
      const snaps = meeting.alignment ?? [];
      assert.deepEqual(snaps.map((s) => s.stage), ['r1', 'r2', 'final']);
      const r1 = snaps[0];
      assert.equal(r1.groups.length, 2);
      assert.equal(r1.consensus, Math.round((80 + 20 + 30) / 3));
      const final = snaps[2];
      assert.deepEqual(final.groups.map((g) => g.key), ['G1'], 'only held positions are kept');
      assert.equal(final.decision?.length, 3);
      const md = meetingToMarkdown(meeting);
      assert.ok(md.includes('## Alignment') && md.includes('Option A (' + names.join(', ') + ')'));
    },
  ],
  [
    'a failed analysis is recorded, the meeting carries on, and it can be mapped again',
    async () => {
      const { meeting, session } = setup({ rounds: 1, closing: false, alignment: true, failOnce: [{ name: 'analyst', kind: '1' }] });
      session.start();
      await settled(session);
      assert.equal(meeting.status, 'concluded');
      assert.ok(meeting.alignment?.find((s) => s.stage === 'r1')?.error);
      assert.ok(!meeting.alignment?.find((s) => s.stage === 'final')?.error);
      session.analyze();
      await settled(session);
      assert.ok(!meeting.alignment?.find((s) => s.stage === 'r1')?.error);
    },
  ],
  [
    'maps cut off by a reload are picked up when the meeting opens again; failed ones wait to be asked',
    async () => {
      const first = setup({ rounds: 2, closing: false, alignment: true, failOnce: [{ name: 'analyst', kind: '1' }] });
      first.session.start();
      await settled(first.session);
      assert.ok(first.meeting.alignment?.find((s) => s.stage === 'r1')?.error, 'r1 failed');
      // The reload cut off r2 and the final map: they left no snapshot at all.
      first.meeting.alignment = first.meeting.alignment?.filter((s) => s.stage === 'r1');
      first.session.dispose();
      const again = setup({ meeting: first.meeting });
      again.session.resumeAlignment();
      await settled(again.session);
      assert.deepEqual(again.calls.filter((c) => c.name === 'analyst').map((c) => c.kind), ['2', 'final'], 'only the cut-off stages');
      assert.ok(again.meeting.alignment?.find((s) => s.stage === 'r1')?.error, 'the failed stage is not retried on its own');
      again.session.resumeAlignment();
      await settled(again.session);
      assert.equal(again.calls.filter((c) => c.name === 'analyst').length, 2, 'opening again maps nothing twice');
    },
  ],
  [
    'with alignment off, opening a meeting maps nothing on its own',
    async () => {
      const first = setup({ rounds: 1, closing: false });
      first.session.start();
      await settled(first.session);
      const again = setup({ meeting: first.meeting });
      again.session.resumeAlignment();
      await settled(again.session);
      assert.equal(again.calls.filter((c) => c.name === 'analyst').length, 0);
    },
  ],
  [
    'with alignment off nothing is mapped until asked',
    async () => {
      const { meeting, session, calls } = setup({ rounds: 1, closing: false });
      session.start();
      await settled(session);
      assert.equal(calls.filter((c) => c.name === 'analyst').length, 0);
      assert.ok(!meeting.alignment, "nothing mapped");
      session.analyze('final');
      await settled(session);
      assert.deepEqual(stagesOf(meeting), ['final']);
    },
  ],
  [
    'the analysis parser copes with fences, first names, 0-1 scores and skipped pairs',
    async () => {
      const { meeting, names } = setup();
      const [a, b, c] = names;
      const reply = `Here you go:\n\`\`\`json\n${JSON.stringify({
        groups: [{ key: 'G1', label: 'Yes' }, { key: 'G2', label: 'No' }, { key: 'G3', label: 'Nobody' }],
        positions: [
          { name: a, group: 'G1', stance: 'yes', confidence: 0.8 },
          { name: b.toUpperCase(), group: 'G1', stance: 'yes too' },
          { name: c, group: 'G9', stance: 'unsure' },
          { name: 'Stranger', group: 'G2', stance: 'no' },
        ],
        agreement: [{ a, b: c, score: 0.4 }],
        summary: 'Mostly yes.',
      })}\n\`\`\``;
      const snap = parseAlignment(reply, meeting, 'r1', meeting.participants[1].id);
      assert.deepEqual(snap.groups.map((g) => g.key), ['G1']);
      assert.equal(snap.positions.length, 3);
      assert.equal(snap.positions[0].confidence, 80);
      assert.equal(snap.positions[2].group, null, 'unknown group key means no position');
      assert.deepEqual(snap.agreement.map((x) => x.score), [85], 'pair with the unplaced member dropped; same-group pair filled in');
      assert.equal(snap.consensus, 85);
      assert.throws(() => parseAlignment('no json here', meeting, 'r1', 'x'));
    },
  ],
  [
    'autopilot runs every round, closing statements and the conclusion',
    async () => {
      const { meeting, session, calls, names } = setup({ rounds: 2 });
      const [a, b, c] = names;
      session.start();
      await idle(session);
      assert.equal(meeting.status, 'concluded');
      assert.deepEqual(seq(calls), [
        `${a}:speech`, `${b}:speech`, `${c}:speech`,
        `${a}:speech`, `${b}:speech`, `${c}:speech`,
        `${a}:closing`, `${b}:closing`, `${c}:closing`,
        `${a}:conclusion`,
      ]);
      assert.equal(meeting.conclusion, `Hello from ${a}`);
      assert.equal(kinds(meeting).filter((k) => k === 'system').length, 4); // 2 rounds, closing, conclusion
    },
  ],
  [
    'with the floor after each round, the human speaks and then wraps up',
    async () => {
      const { meeting, session, calls, names } = setup({ rounds: 2, pause: true });
      session.start();
      let s = await idle(session);
      assert.ok(s.awaitingUser, 'floor after round 1');
      assert.equal(s.plannedRoundsDone, false);
      assert.equal(calls.length, 3);
      session.say('I think we should be careful.');
      s = await idle(session);
      assert.ok(s.awaitingUser, 'floor after round 2');
      assert.equal(meeting.round, 2);
      assert.ok(s.plannedRoundsDone);
      assert.equal(calls.length, 6);
      session.conclude();
      await idle(session);
      assert.equal(meeting.status, 'concluded');
      assert.deepEqual(seq(calls).slice(6), [...names.map((n) => `${n}:closing`), `${names[0]}:conclusion`]);
    },
  ],
  [
    'a remark with @mention made mid-turn is heard next and replaces that invitee\'s turn',
    async () => {
      const { session, calls, names, meeting } = setup({ rounds: 1, closing: false, delay: 30 });
      const [a, b, c] = names;
      session.start();
      await new Promise((r) => setTimeout(r, 20)); // a is speaking
      session.say(`@${c} what would it cost?`);
      assert.deepEqual(session.state.pendingUser, [`@${c} what would it cost?`]);
      await idle(session);
      assert.deepEqual(seq(calls), [`${a}:speech`, `${c}:directed`, `${b}:speech`, `${a}:conclusion`]);
      const human = meeting.messages.findIndex((m) => m.speakerId === 'you');
      const firstAi = meeting.messages.findIndex((m) => m.kind === 'speech' && m.speakerId !== 'you');
      assert.ok(human > firstAi, 'the remark lands after the speaker who was talking');
    },
  ],
  [
    'files sent with a remark join the attachments, also when sent mid-turn',
    async () => {
      const { session, meeting, prompts } = setup({ rounds: 2, pause: true, closing: false, delay: 30 });
      session.start();
      await new Promise((r) => setTimeout(r, 20)); // someone is speaking
      session.say('See the numbers.', [{ name: 'costs.csv', path: '/x/costs.csv', content: 'a,b\n1,2' }]);
      assert.equal(meeting.attachments.length, 1, 'attached at once, so the next turn sees it');
      let s = await idle(session);
      const remark = meeting.messages.find((m) => m.text === 'See the numbers.');
      assert.deepEqual(remark?.attachments, ['costs.csv']);
      assert.ok(prompts.at(-1)!.includes('ATTACHED: costs.csv'), 'later turns get the file');
      assert.ok(prompts.at(-1)!.includes('(Attached: costs.csv'), 'and the transcript says when it came');
      // The same file again replaces its text; another file with the same name gets "(2)".
      session.say('', [
        { name: 'costs.csv', path: '/x/costs.csv', content: 'a,b\n3,4' },
        { name: 'costs.csv', path: '/y/costs.csv', content: 'other' },
      ]);
      s = await idle(session);
      assert.deepEqual(meeting.attachments.map((a) => a.name), ['costs.csv', 'costs.csv (2)']);
      assert.equal(meeting.attachments[0].content, 'a,b\n3,4');
      const last = meeting.messages.filter((m) => m.speakerId === 'you').at(-1);
      assert.equal(last?.text, "I've attached costs.csv, costs.csv (2).", 'files alone still make a remark');
      assert.ok(s.awaitingUser);
    },
  ],
  [
    'configure changes a running meeting: rounds, length, floor, chair, title, folders',
    async () => {
      const { session, meeting, calls, names } = setup({ rounds: 1, pause: true, closing: false });
      session.start();
      let s = await idle(session);
      assert.ok(s.plannedRoundsDone);
      const max = meeting.participants.find((p) => p.name === names[1])!;
      session.configure({
        title: '  Renamed  ',
        settings: { rounds: 2, responseLength: 'brief', pauseAfterRound: false, chairId: max.id, rounds_: 1 } as any,
        folders: ['/a', '/a', ''],
      });
      assert.equal(meeting.title, 'Renamed');
      assert.equal(meeting.settings.rounds, 2);
      assert.equal(meeting.settings.responseLength, 'brief');
      assert.deepEqual(meeting.folders, ['/a']);
      assert.equal(session.state.plannedRoundsDone, false, 'one more round is planned now');
      session.configure({ settings: { chairId: 'nobody', rounds: 99 } });
      assert.equal(meeting.settings.chairId, max.id, 'an unknown chair is ignored');
      assert.equal(meeting.settings.rounds, 12, 'rounds are capped');
      session.configure({ settings: { rounds: 2 } });
      session.continue();
      s = await idle(session);
      assert.equal(meeting.status, 'concluded', 'with the floor off, round 2 runs on to the conclusion');
      assert.equal(seq(calls).at(-1), `${names[1]}:conclusion`);
    },
  ],
  [
    'pause stops after the current speaker and continue resumes the round',
    async () => {
      const { session, calls, names } = setup({ rounds: 1, closing: false, delay: 30 });
      session.start();
      await new Promise((r) => setTimeout(r, 20));
      session.pause();
      let s = await idle(session);
      assert.ok(s.awaitingUser);
      assert.deepEqual(seq(calls), [`${names[0]}:speech`]);
      assert.deepEqual(s.queue, session.meeting.participants.filter((p) => p.kind === 'ai').slice(1).map((p) => p.id));
      session.continue();
      s = await idle(session);
      assert.equal(session.meeting.status, 'concluded');
    },
  ],
  [
    'stop cuts the speaker off and keeps the partial text',
    async () => {
      const { session, meeting, names } = setup({ rounds: 1, delay: 40 });
      session.start();
      await new Promise((r) => setTimeout(r, 60)); // first piece delivered
      session.stop();
      const s = await idle(session);
      assert.ok(s.awaitingUser);
      const last = meeting.messages[meeting.messages.length - 1];
      assert.equal(last.interrupted, true);
      assert.equal(last.text, 'Hello');
      assert.equal(s.queue.length, names.length - 1);
    },
  ],
  [
    'a failed turn can be retried',
    async () => {
      const { session, meeting, calls, names } = setup({ rounds: 1, closing: false, failOnce: [{ name: 'Max' }] });
      const failing = names.indexOf('Max');
      assert.ok(failing >= 0, 'the Codex invitee is called Max');
      session.start();
      let s = await idle(session);
      assert.ok(s.awaitingUser);
      const err = meeting.messages.find((m) => m.kind === 'error');
      assert.ok(err?.retry);
      session.retry(err!.id);
      s = await idle(session);
      assert.equal(meeting.status, 'concluded');
      assert.equal(meeting.messages.filter((m) => m.kind === 'error').length, 0);
      assert.equal(calls.filter((c) => c.name === 'Max').length, 2);
    },
  ],
  [
    'pressing Continue after a failed conclusion writes it instead of skipping it',
    async () => {
      const { session, meeting, calls, names } = setup({ rounds: 1, failOnce: [{ name: 'Ada', kind: 'conclusion' }] });
      assert.equal(names[0], 'Ada', 'the Claude invitee chairs');
      session.start();
      let s = await idle(session);
      assert.ok(s.awaitingUser);
      assert.equal(s.phase, 'conclusion');
      assert.equal(meeting.status, 'active');
      session.continue();
      s = await idle(session);
      assert.equal(meeting.status, 'concluded');
      assert.equal(meeting.conclusion, 'Hello from Ada');
      assert.equal(calls.filter((c) => c.kind === 'conclusion').length, 2);
    },
  ],
  [
    'a remark typed while the conclusion is written does not trigger a second one',
    async () => {
      const { session, meeting, calls } = setup({ rounds: 1, closing: false, delay: 30 });
      session.start();
      const conclusionStarted = new Promise<void>((resolve) =>
        session.on('turnStart', (e) => {
          if (e.kind === 'conclusion') resolve();
        }),
      );
      await conclusionStarted;
      session.say('Thanks, everyone.');
      await idle(session);
      assert.equal(meeting.status, 'concluded');
      assert.equal(calls.filter((c) => c.kind === 'conclusion').length, 1);
      assert.equal(meeting.messages[meeting.messages.length - 1].text, 'Thanks, everyone.');
    },
  ],
  [
    'speaking after the conclusion reopens the meeting with an extra round',
    async () => {
      const { session, meeting, calls, names } = setup({ rounds: 1, closing: false, pause: true });
      session.start();
      await idle(session);
      session.conclude();
      await idle(session);
      assert.equal(meeting.status, 'concluded');
      const before = calls.length;
      session.say('New information: the budget doubled.');
      const s = await idle(session);
      assert.equal(meeting.status, 'active');
      assert.ok(s.awaitingUser);
      assert.equal(meeting.round, 2);
      assert.deepEqual(seq(calls).slice(before), names.map((n) => `${n}:speech`));
    },
  ],
  [
    'back to setup is allowed only before anyone has spoken',
    async () => {
      const { session, meeting } = setup({ rounds: 1, failOnce: [{ name: 'Ada' }] });
      session.start();
      await idle(session);
      assert.equal(meeting.messages.filter((m) => m.kind === 'error').length, 1);
      assert.ok(session.resetToDraft());
      assert.equal(meeting.status, 'draft');
      assert.equal(meeting.messages.length, 0);
    },
  ],
  [
    'new invitees are named after their seat, "Claude - Opus 5.5", and stay unique',
    async () => {
      const claude: ProviderInfo = {
        ...providers[0],
        models: [
          { id: '', label: 'Default (opus)' },
          { id: 'opus', label: 'Opus (latest)', name: 'Opus 5.5' },
          { id: 'claude-fable-5-2', label: 'Claude Fable 5.2' },
        ],
        suggestedModel: 'opus',
      };
      assert.equal(seatName(claude, 'claude', 'opus'), 'Claude - Opus 5.5');
      assert.equal(seatName(claude, 'claude', 'claude-fable-5-2'), 'Claude - Fable 5.2');
      assert.equal(seatName(claude, 'claude', ''), 'Claude - Opus 5.5', 'Default (opus) is named after opus');
      const m = createMeeting({ userName: 'Sam', providers: [claude, claude], rounds: 1 });
      const names = m.participants.filter((p) => p.kind === 'ai').map((p) => p.name);
      assert.deepEqual(names, ['Claude - Opus 5.5', 'Claude - Opus 5.5 (2)']);
      // An older meeting's preset names follow the seat; a name the user typed stays.
      m.participants[1].name = 'Ada';
      m.participants[2].name = 'Dr. Who';
      renameAutoSeats(m, [claude]);
      assert.equal(m.participants[1].name, 'Claude - Opus 5.5');
      assert.equal(m.participants[2].name, 'Dr. Who');
      const agy: ProviderInfo = { ...providers[2], brand: 'Antigravity', models: [{ id: 'g-high', label: 'Gemini 4 Hydrogen (High)' }], suggestedModel: 'g-high' };
      assert.equal(seatName(agy, 'antigravity', 'g-high'), 'Antigravity - Gemini 4 Hydrogen');
      const old = createMeeting({ userName: 'Sam', providers: [agy], rounds: 1 });
      old.participants[1].name = 'Antigravity - Gemini 4 Hydrogen (High)';
      renameAutoSeats(old, [agy]);
      assert.equal(old.participants[1].name, 'Antigravity - Gemini 4 Hydrogen', 'older names with a note are updated');
      assert.equal(initials('Claude - Opus 5.5'), 'CO');
      assert.equal(initials('Ada Lovelace'), 'AL');
    },
  ],
  [
    '@mentions work with seat names: full name, brand, model, and the longest match wins',
    async () => {
      const { session, meeting } = setup({ rounds: 1, pause: true, delay: 1 });
      const ais = meeting.participants.filter((p) => p.kind === 'ai');
      ais[0].name = 'Claude - Opus 5.5';
      ais[1].name = 'Claude - Opus 5.5 (2)';
      ais[2].name = 'Codex - GPT-6.3-Astra';
      const mentions = (t: string) => (session as any).mentions(t) as string[];
      assert.deepEqual(mentions('@Claude - Opus 5.5 (2) what do you think?'), [ais[1].id]);
      assert.deepEqual(mentions('@Claude - Opus 5.5, and you?'), [ais[0].id]);
      assert.deepEqual(mentions('@Claude both of you'), [ais[0].id, ais[1].id]);
      assert.deepEqual(mentions('@GPT-6.3-Astra then @Codex'), [ais[2].id]);
      assert.deepEqual(mentions('nobody here'), []);
    },
  ],
  [
    'model lists drop a Default that repeats a listed model, and repeated labels',
    async () => {
      const r = withoutDuplicates([
        { id: '', label: 'Default (gpt-6.3-astra)' },
        { id: 'gpt-6.3-astra', label: 'GPT-6.3-Astra' },
        { id: 'gpt-6.3-astra-2', label: 'GPT-6.3-Astra' },
        { id: 'gpt-6-luna', label: 'GPT-6-Luna' },
      ]);
      assert.deepEqual(r.models.map((m) => m.id), ['gpt-6.3-astra', 'gpt-6-luna']);
      assert.equal(r.defaultModel, 'gpt-6.3-astra');
      const keep = withoutDuplicates([{ id: '', label: 'Default' }, { id: 'x', label: 'X' }]);
      assert.deepEqual(keep.models.map((m) => m.id), ['', 'x'], 'a Default that names no model stays');
    },
  ],
  [
    'slash commands: invitee names with spaces, completion and missing arguments',
    async () => {
      const names = ['Claude - Opus 5.5', 'Claude - Opus 5.5 (2)', 'Codex - GPT-6'];
      const ran: string[][] = [];
      const cmds: Command[] = [
        {
          name: 'model',
          group: 'x',
          desc: 'Change a model',
          args: [
            { name: 'invitee', kind: 'invitee', options: () => names.map((value) => ({ value })) },
            { name: 'model', kind: 'word', options: () => [{ value: 'opus' }, { value: 'sonnet' }] },
          ],
          run: (a) => void ran.push(a),
        },
        { name: 'rounds', aliases: ['r'], group: 'x', desc: 'Rounds', args: [{ name: 'n', kind: 'word' }], run: () => undefined },
        { name: 'title', group: 'x', desc: 'Title', args: [{ name: 'text', kind: 'text' }], run: () => undefined },
      ];
      let p = parse(cmds, '/model Claude - Opus 5.5 (2) son');
      assert.deepEqual(p.values, ['Claude - Opus 5.5 (2)'], 'the longest name wins');
      assert.equal(p.index, 1);
      assert.deepEqual(argsOf(p), ['Claude - Opus 5.5 (2)', 'son']);
      p = parse(cmds, '/model @Codex - GPT-6 sonnet');
      assert.deepEqual(argsOf(p), ['Codex - GPT-6', 'sonnet'], '@ in front of a name is fine');
      p = parse(cmds, '/model 2 opus');
      assert.deepEqual(argsOf(p), ['2', 'opus'], 'invitees by number');
      p = parse(cmds, '/model Claude - O');
      assert.equal(p.index, 0);
      assert.equal(p.partial, 'Claude - O', 'an unfinished name is still being typed');
      assert.deepEqual(suggestions(cmds, '/model Claude - O').items.map((i) => i.value), ['Claude - Opus 5.5', 'Claude - Opus 5.5 (2)']);
      assert.equal(suggestions(cmds, '/model Codex - GPT-6 s').items[0]?.value, 'sonnet', 'a prefix match comes first');
      assert.deepEqual(suggestions(cmds, '/r').items.map((i) => i.value), ['rounds'], 'aliases find the command');
      assert.equal(parse(cmds, '/title  A new  name ').partial, 'A new  name ', 'text takes the rest of the line');
      assert.match(missingArg(cmds[0], ['Codex - GPT-6']) ?? '', /needs model/);
      assert.equal(missingArg(cmds[0], ['Codex - GPT-6', 'opus']), undefined);
    },
  ],
  [
    'command-line providers: quoting, {model} and {prompt}',
    async () => {
      assert.deepEqual(splitCommand(`copilot -p {prompt} --model "{model}" --flag 'a b'`), ['copilot', '-p', '{prompt}', '--model', '{model}', '--flag', 'a b']);
      assert.throws(() => splitCommand('bad "quote'));
      assert.deepEqual(buildArgs(['run', '{model}'], 'llama3.2', 'hi'), { args: ['run', 'llama3.2'], stdin: 'hi' });
      assert.deepEqual(buildArgs(['--model', '{model}', '-p', '{prompt}'], '', 'hi'), { args: ['-p', 'hi'], stdin: undefined });
    },
  ],
  [
    'meeting titles are short',
    async () => {
      assert.equal(shortTitle('Hypothetical Relationship Dilemma: Personal Independence vs. Shared Life'), 'Hypothetical Relationship Dilemma');
      assert.equal(shortTitle('Should we rewrite the app? We have 8 weeks and two engineers.'), 'Should we rewrite the app?');
      assert.equal(shortTitle('## **Rust or TypeScript** for the backend'), 'Rust or TypeScript for the backend');
      assert.equal(shortTitle('Should our three-person startup write the backend of its MVP in Rust or TypeScript'), 'Should our three-person startup write…');
      assert.equal(displayTitle({ title: '', agenda: '\n# Hiring plan\nDetails…' }), 'Hiring plan');
      assert.equal(displayTitle({ title: '', agenda: '' }), 'Untitled meeting');
      assert.equal(displayTitle({ title: 'Q3 budget', agenda: 'x' }), 'Q3 budget');
    },
  ],
  [
    'open models: names, quantizations and what to pull',
    async () => {
      assert.equal(prettyModelName('qwen3:8b'), 'Qwen3 8B');
      assert.equal(prettyModelName('llama3.2:latest'), 'Llama3.2');
      assert.equal(prettyModelName('gemma3n:e4b'), 'Gemma3n E4B');
      assert.equal(prettyModelName('hf.co/unsloth/Qwen3-8B-GGUF:Q4_K_M'), 'Qwen3-8B Q4_K_M');
      assert.equal(prettyModelName('qwen4:35b-a3b'), 'Qwen4 35b-a3b');
      assert.equal(quantOf('Qwen3.8-27B-UD-Q4_K_M.gguf'), 'UD-Q4_K_M');
      assert.equal(quantOf('Qwen3.8-27B-Q8_0.gguf'), 'Q8_0');
      assert.equal(quantOf('BF16/Qwen3.8-27B-BF16-00001-of-00002.gguf'), 'BF16');
      assert.equal(quantOf('model.IQ3_XXS.gguf'), 'IQ3_XXS');
      assert.equal(quantOf('Qwen3-8B.gguf'), undefined);
      assert.equal(parsePullName(' qwen3:8b '), 'qwen3:8b');
      assert.equal(parsePullName('hf.co/unsloth/Qwen3-8B-GGUF:Q4_K_M'), 'hf.co/unsloth/Qwen3-8B-GGUF:Q4_K_M');
      assert.equal(parsePullName('https://huggingface.co/unsloth/Qwen3-8B-GGUF'), 'hf.co/unsloth/Qwen3-8B-GGUF');
      assert.equal(parsePullName('https://huggingface.co/unsloth/Qwen3-8B-GGUF/blob/main/Qwen3-8B-Q5_K_M.gguf'), 'hf.co/unsloth/Qwen3-8B-GGUF:Q5_K_M');
      assert.equal(parsePullName('https://ollama.com/library/gemma3'), 'gemma3');
      assert.ok(typeof parsePullName('rm -rf /') !== 'string');
      assert.ok(typeof parsePullName('') !== 'string');
      const GB = 1024 ** 3;
      assert.equal(fitOf(5 * GB, 36 * GB), 'fits');
      assert.equal(fitOf(25 * GB, 36 * GB), 'tight');
      assert.equal(fitOf(60 * GB, 36 * GB), 'too-large');
      assert.equal(parseSize('3.2GB'), 3.2e9);
      assert.equal(parseSize('815MB'), 815e6);
    },
  ],
  [
    'open models: reading the Ollama library and Hugging Face',
    async () => {
      const item = (name: string, badges: string, extra = '') =>
        `<li class="x"><a href="/library/${name}" class="group"><h2 title="${name}"><span>${name}</span></h2><span title="Updated December 15, 2026">20h</span>` +
        `<div>${badges}</div><p class="mt-1">The ${name} model &amp; friends.</p><span title="9,090,964 downloads">9.1M</span>${extra}</a></li>`;
      const cap = (t: string) => `<span  class="inline-flex items-center rounded-md bg-indigo-50 px-2 text-indigo-600">${t}</span>`;
      const size = (t: string) => `<span  class="inline-flex items-center rounded-md bg-[#ddf4ff] px-2 text-blue-600">${t}</span>`;
      const cloud = `<span  class="inline-flex items-center rounded-md bg-cyan-50 px-2 text-cyan-600">cloud</span>`;
      const html = item('qwen3.8', cap('tools') + cap('thinking') + size('27b')) + item('glm-5.3', cap('tools') + cloud) + item('embed-2', cap('embedding') + size('300m')) + item('qwen4', cap('vision'));
      const found = parseLibrarySearch(html);
      assert.deepEqual(found.map((f) => f.id), ['qwen3.8', 'qwen4'], 'cloud-only and embedding models are left out');
      assert.deepEqual(found[0].capabilities, ['tools', 'thinking']);
      assert.deepEqual(found[0].sizes, ['27b']);
      assert.equal(found[0].downloads, 9090964);
      assert.equal(found[0].description, 'The qwen3.8 model & friends.');

      const tag = (name: string, digest: string, size: string, latest = false) =>
        `<a href="/library/${name}" class="md:hidden flex"><span class="group-hover:underline">${name}</span>` +
        (latest ? '<span class="ml-2 rounded-full">latest</span>' : '') +
        `<span class="font-mono">${digest}</span> • ${size} • 256K context window  • <span>Text, Image input • 2 months ago</span></a>`;
      const tags =
        tag('bonsai-2:latest', 'c8b5462f8688', '3.2GB') + tag('bonsai-2:9b', 'c8b5462f8688', '3.2GB', true) + tag('bonsai-2:2b', '111111111111', '911MB') +
        tag('bonsai-2:9b-q8_0', '222222222222', '9.9GB') + tag('bonsai-2:cloud', '333333333333', '-');
      const variants = parseLibraryTags(tags, 'bonsai-2');
      assert.deepEqual(variants.map((v) => v.label), ['2b', '9b', '9b-q8_0'], 'latest merges into 9b; cloud is dropped; precisions last');
      assert.equal(variants[1].recommended, true);
      assert.equal(variants[1].pull, 'bonsai-2:9b');
      assert.equal(variants[2].more, true);
      assert.equal(variants[0].detail, '256K context window · Text, Image input');

      const files = [
        { type: 'file', path: 'M-UD-Q4_K_M.gguf', size: 16e9 },
        { type: 'file', path: 'M-Q8_0.gguf', size: 29e9 },
        { type: 'file', path: 'BF16/M-BF16-00001-of-00002.gguf', size: 50e9 },
        { type: 'file', path: 'BF16/M-BF16-00002-of-00002.gguf', size: 5e9 },
        { type: 'file', path: 'mmproj-F16.gguf', size: 1e9 },
        { type: 'file', path: 'imatrix_unsloth.gguf', size: 1e7 },
        { type: 'file', path: 'MTP/mtp-M-Q4_0.gguf', size: 1e9 },
        { type: 'file', path: 'README.md', size: 10 },
      ];
      const hv = hfVariants('owner/M-GGUF', files);
      assert.deepEqual(hv.map((v) => v.label), ['UD-Q4_K_M', 'Q8_0', 'BF16']);
      assert.equal(hv[0].pull, 'hf.co/owner/M-GGUF:UD-Q4_K_M');
      assert.equal(hv[0].sizeBytes, 17e9, 'the vision projector is downloaded too');
      assert.equal(hv[0].recommended, true);
      assert.equal(hv[2].parts, 2);
      assert.deepEqual(hfVariants('o/r', [{ type: 'file', path: 'r.gguf', size: 1e9 }]).map((v) => v.pull), ['hf.co/o/r']);
      const hf = hfToCatalog([
        { id: 'a/chat-GGUF', downloads: 5, tags: ['base_model:quantized:a/chat'] },
        { id: 'a/embed-GGUF', pipeline_tag: 'feature-extraction' },
        { id: 'a/vl-GGUF', pipeline_tag: 'image-text-to-text' },
      ]);
      assert.deepEqual(hf.map((x) => x.id), ['a/chat-GGUF', 'a/vl-GGUF']);
      assert.equal(hf[0].description, 'GGUF of a/chat');
      assert.deepEqual(hf[1].capabilities, ['vision']);
    },
  ],
  [
    'open models: turns (thinking, context size, server address, errors)',
    async () => {
      const run = (chunks: string[]) => {
        let thought = 0;
        const f = new ThinkFilter(() => thought++);
        const out = chunks.map((c) => f.push(c)).join('') + f.flush();
        return { out, thought };
      };
      assert.deepEqual(run(['<think>hmm', ' more</thi', 'nk>\n\nAnswer.']), { out: 'Answer.', thought: 1 });
      assert.deepEqual(run(['  <thi', 'nk>x</think>Hi']), { out: 'Hi', thought: 1 });
      assert.deepEqual(run(['Plain ', 'answer with <think> later']), { out: 'Plain answer with <think> later', thought: 0 });
      assert.deepEqual(run(['<', 'b>bold</b>']), { out: '<b>bold</b>', thought: 0 });
      assert.deepEqual(run(['<think>never closed']), { out: '', thought: 1 });

      assert.equal(contextFor(3000, false, 131072, 0), 8192);
      assert.equal(contextFor(60000, false, 131072, 0), 32768);
      assert.equal(contextFor(60000, true, 131072, 0), 65536);
      assert.equal(contextFor(60000, true, 32768, 0), 32768, 'never more than the model takes');
      assert.equal(contextFor(60000, true, 32768, 16384), 16384, 'the setting wins');

      const caps = (...c: string[]) => ({ capabilities: new Set(c) });
      assert.deepEqual(effortsFor('qwen3:8b', caps('completion', 'thinking')), ['none', 'high']);
      assert.deepEqual(effortsFor('gpt-oss:20b', caps('completion', 'thinking')), ['low', 'medium', 'high']);
      assert.deepEqual(effortsFor('llama3.2', caps('completion', 'tools')), []);

      assert.equal(ollamaUrl('', {}), 'http://127.0.0.1:11434');
      assert.equal(ollamaUrl('', { OLLAMA_HOST: '0.0.0.0:11500' }), 'http://127.0.0.1:11500');
      assert.equal(ollamaUrl('http://localhost:9000/', {}), 'http://localhost:9000');

      assert.match(friendlyPullError('hf.co/o/r:BF16', 'pull model manifest: 400: {"error":"This tag is a sharded GGUF. Ollama does not yet support it."}'), /split into several files/);
      assert.match(friendlyPullError('nope:1b', 'pull model manifest: file does not exist'), /no model called nope:1b/);
    },
  ],

  [
    'agent CLIs: presets, model lists, prompts and arguments',
    async () => {
      assert.deepEqual(AGENT_PRESETS.map((p) => p.id), ['grok', 'copilot']);
      for (const p of AGENT_PRESETS) {
        assert.ok(p.terms.checked && p.terms.source.startsWith('https://'), `${p.id}: terms were checked`);
        assert.ok(p.signInHint && p.installUrl.startsWith('https://'));
      }
      const grok = agentPreset('grok')!;
      assert.equal(grok.run.protocol, 'acp');
      assert.equal(grok.env?.GROK_SANDBOX, 'read-only', 'Grok runs in its read-only sandbox');
      assert.equal(grok.env?.GROK_WRITE_FILE, '0');

      assert.deepEqual(parseModelList('MODEL          CONTEXT\n* grok-build   (current)\n  grok-4.7     500k\n\x1b[2m  grok-4.6\x1b[0m\nUse -m to pick one.\n'), ['grok-build', 'grok-4.7', 'grok-4.6']);
      assert.deepEqual(parseModelList(''), []);

      const p = agentPrompt({ systemPrompt: 'Be brief.', prompt: 'Round 1.', folders: ['/a', '/b', '/c'] });
      assert.match(p, /^<meeting_instructions>\nBe brief\./);
      assert.match(p, /besides your working folder \(read-only\): \/b, \/c/);
      assert.ok(p.endsWith('Round 1.'));
      assert.ok(!agentPrompt({ systemPrompt: 's', prompt: 'p', folders: ['/a'] }).includes('besides'));

      const copilot = agentPreset('copilot')!.run as PrintRun;
      const args = printArgs(copilot, { model: 'gpt-5.4', effort: 'high', folders: ['/a', '/b'] });
      assert.ok(args.includes('--available-tools=view,glob,grep'), 'only the read and search tools');
      assert.ok(args.includes('--deny-tool=shell') && args.includes('--deny-tool=write'));
      assert.ok(!args.some((a) => a.startsWith('--allow-all')), 'never a blanket permission');
      assert.deepEqual(args.slice(-6), ['--model', 'gpt-5.4', '--effort', 'high', '--add-dir', '/b']);
      assert.ok(!printArgs(copilot, { model: '', effort: '', folders: [] }).includes('--model'));
    },
  ],
  [
    'agent CLIs: ACP turns are read-only and stream the answer',
    async () => {
      // Permission requests: reading is allowed once, anything else refused.
      const opts = [
        { optionId: 'a1', kind: 'allow_once' },
        { optionId: 'a2', kind: 'allow_always' },
        { optionId: 'r1', kind: 'reject_once' },
      ];
      assert.deepEqual(permissionChoice({ toolCall: { kind: 'read' }, options: opts }), { outcome: 'selected', optionId: 'a1' });
      assert.deepEqual(permissionChoice({ toolCall: { kind: 'search' }, options: opts }), { outcome: 'selected', optionId: 'a1' });
      for (const kind of ['edit', 'delete', 'move', 'execute', 'fetch', 'other', undefined]) {
        assert.deepEqual(permissionChoice({ toolCall: { kind }, options: opts }), { outcome: 'selected', optionId: 'r1' }, `refuses ${kind}`);
      }
      assert.deepEqual(permissionChoice({ toolCall: { kind: 'edit' }, options: [opts[0]] }), { outcome: 'cancelled' });

      // A fake ACP agent: signs in with the cached token, asks to read and to edit, then answers.
      const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'dilemma-acp-'));
      const agent = path.join(dir, 'agent.js');
      fs.writeFileSync(
        agent,
        `const rl = require('readline').createInterface({ input: process.stdin });
const send = (o) => process.stdout.write(JSON.stringify({ jsonrpc: '2.0', ...o }) + '\\n');
const log = [];
let promptId, sid = 's1', asks = 0;
const update = (u) => send({ method: 'session/update', params: { sessionId: sid, update: u } });
rl.on('line', (line) => {
  const m = JSON.parse(line);
  log.push(m.method ?? ('reply:' + JSON.stringify(m.result ?? m.error)));
  if (m.method === 'initialize') send({ id: m.id, result: { protocolVersion: 1, authMethods: [{ id: 'xai.api_key' }, { id: 'cached_token' }] } });
  else if (m.method === 'authenticate') send({ id: m.id, result: m.params.methodId === 'cached_token' ? {} : null });
  else if (m.method === 'session/new') {
    if (process.env.FAKE_SIGNED_OUT) return send({ id: m.id, error: { code: -32000, message: 'Authentication required' } });
    send({ id: m.id, result: { sessionId: sid, models: { currentModelId: 'grok-build', availableModels: [{ modelId: 'grok-build' }, { modelId: 'grok-4.7' }] } } });
  } else if (m.method === 'session/set_model') send({ id: m.id, result: {} });
  else if (m.method === 'session/prompt') {
    promptId = m.id;
    update({ sessionUpdate: 'agent_thought_chunk', content: { type: 'text', text: 'hmm' } });
    update({ sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: 'Let me look.' } });
    update({ sessionUpdate: 'tool_call', toolCallId: 't1', title: 'Read README.md', kind: 'read', status: 'pending' });
    send({ id: 100, method: 'session/request_permission', params: { sessionId: sid, toolCall: { toolCallId: 't1', kind: 'read' }, options: [{ optionId: 'ok', kind: 'allow_once' }, { optionId: 'no', kind: 'reject_once' }] } });
    send({ id: 101, method: 'session/request_permission', params: { sessionId: sid, toolCall: { toolCallId: 't2', kind: 'edit', title: 'Edit README.md' }, options: [{ optionId: 'ok', kind: 'allow_once' }, { optionId: 'no', kind: 'reject_once' }] } });
    send({ id: 102, method: 'fs/write_text_file', params: { sessionId: sid, path: '/x', content: 'y' } });
  } else if (m.id >= 100 && m.id <= 102 && ++asks === 3) {
    update({ sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: 'Hello ' } });
    update({ sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: 'there.' } });
    send({ id: promptId, result: { stopReason: 'end_turn' } });
  }
});
rl.on('close', () => { require('fs').writeFileSync(${JSON.stringify(path.join(dir, 'log.json'))}, JSON.stringify({ log, model: process.env.GROK_DEFAULT_MODEL, sandbox: process.env.GROK_SANDBOX })); process.exit(0); });
`,
      );
      let deltas = '';
      let resets = 0;
      const activity: string[] = [];
      const turn = (env: NodeJS.ProcessEnv = {}) =>
        runAcpTurn({
          bin: process.execPath,
          args: [agent],
          cwd: dir,
          env: { ...process.env, GROK_DEFAULT_MODEL: 'grok-4.7', GROK_SANDBOX: 'read-only', ...env },
          text: 'the prompt',
          model: 'grok-4.7',
          authMethod: 'cached_token',
          label: 'Grok Build',
          signInHint: 'Sign in with grok login.',
          signal: new AbortController().signal,
          timeoutMs: 20000,
          onDelta: (t) => (deltas += t),
          onReset: () => resets++,
          onActivity: (a) => activity.push(a),
        });
      const res = await turn();
      assert.equal(res.text, 'Hello there.', 'the preamble before the tool call is dropped');
      assert.equal(res.model, 'grok-4.7');
      assert.equal(resets, 1);
      assert.ok(deltas.endsWith('Hello there.'));
      assert.ok(activity.includes('thinking') && activity.includes('reading README.md'));
      const seen = JSON.parse(fs.readFileSync(path.join(dir, 'log.json'), 'utf8'));
      assert.deepEqual(seen.log.slice(0, 5), ['initialize', 'authenticate', 'session/new', 'session/set_model', 'session/prompt']);
      assert.ok(seen.log.includes('reply:{"outcome":{"outcome":"selected","optionId":"ok"}}'), 'reading allowed');
      assert.ok(seen.log.includes('reply:{"outcome":{"outcome":"selected","optionId":"no"}}'), 'editing refused');
      assert.ok(seen.log.some((l: string) => l.startsWith('reply:{"code":-32601')), 'no file system offered');
      assert.equal(seen.model, 'grok-4.7');
      assert.equal(seen.sandbox, 'read-only');

      await assert.rejects(turn({ FAKE_SIGNED_OUT: '1' }), (err: unknown) => err instanceof TurnError && /isn't signed in\. Sign in with grok login\./.test(err.message));
      fs.rmSync(dir, { recursive: true, force: true });
    },
  ],
  [
    'agent CLIs: a print-mode turn (Copilot CLI) reads the prompt from stdin',
    async () => {
      if (process.platform === 'win32') return;
      const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'dilemma-copilot-'));
      const bin = path.join(dir, 'copilot');
      fs.writeFileSync(
        bin,
        `#!${process.execPath}
let input = '';
process.stdin.on('data', (d) => (input += d));
process.stdin.on('end', () => {
  if (process.env.FAKE_FAIL) { process.stderr.write('Error: not logged in. Run copilot login.\\n'); process.exit(1); }
  process.stdout.write('\\x1b[1mAnswer\\x1b[0m: ' + (input.includes('Be brief.') && input.includes('Round 1.') ? 'got it' : 'missing') + ' ' + process.argv.slice(2).filter((a) => !a.startsWith('--')).join(',') + ' token=' + (process.env.GH_TOKEN ?? 'none'));
});
`,
      );
      fs.chmodSync(bin, 0o755);
      const adapter = new AgentCliAdapter({ id: 'agent:copilot', kind: 'agent', label: 'GitHub Copilot CLI', preset: 'copilot' }, 0, { info() {}, warn() {}, error() {} });
      const req = (): TurnRequest => ({
        systemPrompt: 'Be brief.',
        prompt: 'Round 1.',
        model: 'gpt-5.4',
        effort: '',
        cwd: dir,
        folders: [dir],
        signal: new AbortController().signal,
        timeoutMs: 20000,
      });
      const old = process.env.GH_TOKEN;
      process.env.GH_TOKEN = 'ghp_for_something_else';
      try {
        const res = await adapter.runTurn(bin, req());
        assert.equal(res.text, 'Answer: got it gpt-5.4 token=none', 'prompt on stdin, model flag, colors and GH_TOKEN removed');
        process.env.FAKE_FAIL = '1';
        await assert.rejects(adapter.runTurn(bin, req()), (err: unknown) => err instanceof TurnError && /isn't signed in\. Sign in with your GitHub account/.test(err.message));
      } finally {
        delete process.env.FAKE_FAIL;
        if (old === undefined) delete process.env.GH_TOKEN;
        else process.env.GH_TOKEN = old;
        fs.rmSync(dir, { recursive: true, force: true });
      }
    },
  ],
  [
    'sign-in: the page to open and codes, from what a CLI prints',
    async () => {
      assert.equal(
        signInLink('Starting local login server on http://localhost:1455.\nIf your browser did not open, navigate to this URL to authenticate:\n\nhttps://auth.openai.com/oauth/authorize?response_type=code&client_id=app_X&state=abc.\n'),
        'https://auth.openai.com/oauth/authorize?response_type=code&client_id=app_X&state=abc',
        'the https page, not the local server, without the full stop',
      );
      assert.equal(signInLink('To sign in, navigate to:\n    \x1b[1mhttps://ollama.com/connect?name=mac&key=c3NoLWVk\x1b[0m\n'), 'https://ollama.com/connect?name=mac&key=c3NoLWVk');
      assert.equal(signInLink('Checking for updates…'), undefined);
      assert.equal(deviceCode('Please visit https://github.com/login/device and enter code 8F3A-21BC to sign in.'), '8F3A-21BC');
      assert.equal(deviceCode('https://x.ai/device?id=ABCD-1234'), undefined, 'no "code" said: not a code to type');
      assert.ok(wantsPastedCode('Browser didn’t open? Use the url below to sign in\n\nhttps://claude.ai/oauth?x=1\n\nPaste code here if prompted >'));
      assert.ok(!wantsPastedCode('Waiting for the browser…'));
    },
  ],
  [
    'open models: Ollama cloud names and the live cloud list',
    async () => {
      assert.equal(cloudLocalName('kimi-k3'), 'kimi-k3:cloud');
      assert.equal(cloudLocalName('gpt-oss:120b'), 'gpt-oss:120b-cloud');
      assert.equal(cloudLocalName('glm-5.4:cloud'), 'glm-5.4:cloud');
      assert.ok(isCloudName(cloudLocalName('deepseek-v4.1-flash:1017')));
      assert.equal(prettyCloudName('gpt-oss:120b-cloud'), 'Gpt-oss 120B');
      assert.equal(prettyCloudName('deepseek-v4.1-flash:cloud'), 'Deepseek-v4.1-flash');
      const list = cloudCatalog(
        [
          { name: 'deepseek-v4.1-flash', size: 486723007816, modified_at: '2026-10-17T03:00:00-07:00', capabilities: ['completion', 'thinking', 'tools', 'vision'] },
          { name: 'gpt-oss:120b', size: 65290180781, modified_at: '2026-08-05T00:00:00Z', capabilities: ['completion', 'tools', 'thinking'] },
          { name: 'clef:27b', size: 1, modified_at: '2026-11-01T00:00:00Z', capabilities: ['decision', 'vision'] },
          { name: 'kimi-k3', size: 0, modified_at: '2026-12-01T00:00:00Z', capabilities: ['vision', 'thinking', 'completion', 'tools'] },
        ],
        '',
      );
      assert.deepEqual(list.map((m) => m.id), ['kimi-k3:cloud', 'deepseek-v4.1-flash:cloud', 'gpt-oss:120b-cloud'], 'newest first, no non-chat models');
      assert.equal(list[0].sizeBytes, undefined);
      assert.deepEqual(list[1].capabilities, ['thinking', 'tools', 'vision']);
      assert.deepEqual(cloudCatalog([{ name: 'deepseek-v4-pro' }, { name: 'kimi-k3' }], 'DeepSeek').map((m) => m.id), ['deepseek-v4-pro:cloud']);
    },
  ],
];

(async () => {
  let failed = 0;
  for (const [name, fn] of tests) {
    try {
      await fn();
      console.log(`✓ ${name}`);
    } catch (err) {
      failed++;
      console.log(`✗ ${name}\n  ${err instanceof Error ? err.message : String(err)}`);
    }
  }
  console.log(failed ? `\n${failed} failed` : `\nall ${tests.length} passed`);
  process.exit(failed ? 1 : 0);
})();
