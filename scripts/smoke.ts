// End-to-end check without VS Code: finds the three CLIs, then runs a short
// real meeting through the engine with cheap models.
//   npm run smoke                 full meeting (1 round, closing statements, conclusion)
//   npm run smoke -- --detect     only list providers and models
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { createMeeting } from '../src/meeting/factory';
import { meetingToMarkdown } from '../src/meeting/minutes';
import { MeetingSession } from '../src/meeting/session';
import { ProviderRegistry } from '../src/providers/registry';
import type { Logger, ProviderSettings } from '../src/providers/types';

const log: Logger = {
  info: (m) => console.log(`  · ${m}`),
  warn: (m) => console.log(`  ! ${m}`),
  error: (m) => console.log(`  ✗ ${m}`),
};

const settings = (): ProviderSettings => ({
  paths: { claude: '', codex: '', antigravity: '' },
  extraModels: { claude: [], codex: [], antigravity: [] },
  claudeUseLogin: true,
  codexIsolateUserConfig: true,
  antigravityCleanUp: true,
  extensionPaths: {},
});

const CHEAP: Record<string, { model: string; effort: string }> = {
  claude: { model: 'haiku', effort: '' },
  codex: { model: 'gpt-6-luna', effort: 'low' },
  antigravity: { model: 'gemini-4-hydrogen-low', effort: '' },
};

async function main(): Promise<void> {
  const registry = new ProviderRegistry(settings, log);
  const infos = await registry.info();
  for (const p of infos) {
    console.log(`${p.available ? '✓' : '✗'} ${p.label} ${p.version ?? ''} ${p.binaryPath ?? p.error ?? ''}`);
    console.log(`    models: ${p.models.map((m) => m.id || '(default)').join(', ')}`);
    console.log(`    suggested: ${p.suggestedModel || '(default)'} / ${p.suggestedEffort || '(default effort)'}`);
  }
  if (process.argv.includes('--detect')) return;

  const meeting = createMeeting({
    userName: 'Sam',
    providers: infos,
    rounds: 1,
    title: 'Smoke test: Rust or TypeScript?',
    agenda: 'Should our 3-person startup write the backend of its MVP in Rust or in TypeScript?',
    context: 'Two of us know TypeScript well; one knows some Rust. The MVP must ship in 8 weeks.',
  });
  for (const p of meeting.participants) if (p.provider) Object.assign(p, CHEAP[p.provider]);
  meeting.settings.pauseAfterRound = false;
  meeting.settings.responseLength = 'brief';
  meeting.settings.closingStatements = true;

  const room = path.join(os.tmpdir(), 'dilemma-smoke-room');
  fs.mkdirSync(room, { recursive: true });
  const session = new MeetingSession(meeting, {
    runTurn: (provider, req) => registry.runTurn(provider, req),
    save: () => undefined,
    log,
    cwd: () => room,
    limits: () => ({ timeoutMs: 240_000, maxTranscriptChars: 60_000 }),
  });

  const deltas = new Map<string, number>();
  const started = Date.now();
  session.on('turnStart', (e) => {
    const p = meeting.participants.find((x) => x.id === e.participantId);
    process.stdout.write(`\n→ ${p?.name} (${p?.provider}/${p?.model}) [${e.kind}] `);
  });
  session.on('delta', (e) => deltas.set(e.messageId, (deltas.get(e.messageId) ?? 0) + 1));
  session.on('turnEnd', (e) => process.stdout.write(`done (${deltas.get(e.messageId) ?? 0} chunks)`));

  const finished = new Promise<void>((resolve) =>
    session.on('state', (s) => {
      if (!s.running && (meeting.status === 'concluded' || s.awaitingUser)) resolve();
    }),
  );
  session.start();
  // The human interjects while the first invitee is talking, addressing the Codex invitee.
  const codexName = meeting.participants.find((p) => p.provider === 'codex')?.name;
  if (codexName) setTimeout(() => session.say(`@${codexName}, be concrete: how many weeks would Rust add for us?`), 1500);
  await finished;

  console.log(`\n\nstatus: ${meeting.status} · ${(Date.now() - started) / 1000}s`);
  const errors = meeting.messages.filter((m) => m.kind === 'error');
  if (errors.length) console.log(`errors: ${errors.map((e) => e.text).join(' | ')}`);
  console.log('\n' + meetingToMarkdown(meeting));
  process.exit(meeting.status === 'concluded' && !errors.length ? 0 : 1);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
