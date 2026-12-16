// Tests the meeting engine's turn-taking with a fake provider (no CLIs, no tokens).
//   npm test
import assert from 'node:assert/strict';
import { parseAlignment } from '../src/meeting/alignment';
import { createMeeting, renameAutoSeats } from '../src/meeting/factory';
import { buildArgs, splitCommand } from '../src/providers/command';
import { contextFor, effortsFor, ThinkFilter } from '../src/providers/ollama/adapter';
import { hfToCatalog, hfVariants, parseLibrarySearch, parseLibraryTags, parseSize } from '../src/providers/ollama/catalog';
import { ollamaUrl } from '../src/providers/ollama/client';
import { friendlyPullError } from '../src/providers/ollama/service';
import { fitOf, parsePullName, prettyModelName, quantOf } from '../src/shared/models';
import { withoutDuplicates } from '../src/providers/registry';
import { displayTitle, initials, seatName, shortTitle } from '../src/shared/util';
import { meetingToMarkdown } from '../src/meeting/minutes';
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

/** What the fake analyst answers: everyone apart in round 1, everyone together at the end. */
function fakeAnalysis(prompt: string, names: string[]): string {
  const final = prompt.includes('Map the final positions');
  const [a, b, c] = names;
  const groupOf = (n: string) => (final || n !== c ? 'G1' : 'G2');
  return '```json\n' + JSON.stringify({
    groups: [{ key: 'G1', label: 'Option A' }, { key: 'G2', label: 'Option B' }],
    positions: names.map((n) => ({ name: n, group: groupOf(n), stance: `${n} on ${groupOf(n)}`, confidence: 70 })),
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
  } = {},
) {
  const meeting = createMeeting({ userName: 'Sam', providers, rounds: opts.rounds ?? 1, agenda: 'Test dilemma?' });
  // Engine tests use short fixture names; seat names have tests of their own.
  meeting.participants.filter((p) => p.kind === 'ai').forEach((p, i) => (p.name = ['Ada', 'Max', 'Nova'][i]));
  meeting.settings.pauseAfterRound = opts.pause ?? false;
  meeting.settings.closingStatements = opts.closing ?? true;
  meeting.settings.trackAlignment = opts.alignment ?? false;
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
        return { text: fakeAnalysis(req.prompt, names), model: 'fake' };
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
      return { text: `Hello from ${name}`, model: 'fake' };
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

const tests: [string, () => Promise<void>][] = [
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
