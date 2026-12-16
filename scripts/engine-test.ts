// Tests the meeting engine's turn-taking with a fake provider (no CLIs, no tokens).
//   npm test
import assert from 'node:assert/strict';
import { createMeeting } from '../src/meeting/factory';
import { MeetingSession } from '../src/meeting/session';
import { TurnAborted, TurnError, type TurnRequest, type TurnResult } from '../src/providers/types';
import type { Meeting, ProviderInfo, SessionState } from '../src/shared/types';

const providers: ProviderInfo[] = (['claude', 'codex', 'antigravity'] as const).map((id) => ({
  id,
  label: id,
  vendor: id,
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

function setup(
  opts: { rounds?: number; pause?: boolean; closing?: boolean; delay?: number; failOnce?: { name: string; kind?: string }[] } = {},
) {
  const meeting = createMeeting({ userName: 'Sam', providers, rounds: opts.rounds ?? 1, agenda: 'Test dilemma?' });
  meeting.settings.pauseAfterRound = opts.pause ?? false;
  meeting.settings.closingStatements = opts.closing ?? true;
  const calls: Call[] = [];
  const failOnce = [...(opts.failOnce ?? [])];
  const delay = opts.delay ?? 5;
  const session = new MeetingSession(meeting, {
    async runTurn(_provider, req: TurnRequest): Promise<TurnResult> {
      const name = /^You are ([^,.]+)/.exec(req.systemPrompt)?.[1] ?? '?';
      const kind = kindOf(req.prompt);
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
    cwd: () => '/tmp',
    limits: () => ({ timeoutMs: 5000, maxTranscriptChars: 50000 }),
  });
  const names = meeting.participants.filter((p) => p.kind === 'ai').map((p) => p.name);
  return { meeting, session, calls, names };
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

const seq = (calls: Call[]) => calls.map((c) => `${c.name}:${c.kind}`);
const kinds = (m: Meeting) => m.messages.map((x) => x.kind);

const tests: [string, () => Promise<void>][] = [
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
