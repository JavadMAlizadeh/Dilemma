// End-to-end check without VS Code: finds the three CLIs, then runs a short
// real meeting through the engine with cheap models.
//   npm run smoke                 full meeting (1 round, closing statements, conclusion)
//   npm run smoke -- --detect     only list providers and models
//   npm run smoke -- --ollama [model,model]   the same meeting with open models through Ollama
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { createMeeting } from '../src/meeting/factory';
import { meetingToMarkdown } from '../src/meeting/minutes';
import { MeetingSession } from '../src/meeting/session';
import { OllamaAdapter, ollamaProviderConfig } from '../src/providers/ollama/adapter';
import { OllamaService } from '../src/providers/ollama/service';
import { reliabilityGap, reliabilityLabel, reliabilityText } from '../src/shared/reliability';
import { ProviderRegistry } from '../src/providers/registry';
import { PARTICIPANT_COLORS, PERSONA_PRESETS } from '../src/shared/presets';
import type { Logger, ProviderSettings } from '../src/providers/types';

const log: Logger = {
  info: (m) => console.log(`  · ${m}`),
  warn: (m) => console.log(`  ! ${m}`),
  error: (m) => console.log(`  ✗ ${m}`),
};

const useOllama = process.argv.includes('--ollama');
const ollama = new OllamaService(() => ({ url: '', path: '', contextLength: 0, keepAlive: '5m', cloudModels: [] }), log);

const settings = (): ProviderSettings => ({
  paths: { claude: '', codex: '', antigravity: '' },
  extraModels: { claude: [], codex: [], antigravity: [] },
  claudeUseLogin: true,
  codexIsolateUserConfig: true,
  antigravityCleanUp: true,
  extensionPaths: {},
  custom: useOllama ? [ollamaProviderConfig()] : [],
  hidden: useOllama ? ['claude', 'codex', 'antigravity'] : [],
});

const CHEAP: Record<string, { model: string; effort: string }> = {
  claude: { model: 'haiku', effort: '' },
  codex: { model: 'gpt-6-luna', effort: 'low' },
  antigravity: { model: 'gemini-4-hydrogen-low', effort: '' },
};

async function main(): Promise<void> {
  const registry = new ProviderRegistry(settings, log, { ollama: (cfg, i, l) => new OllamaAdapter(cfg, i, ollama, l) });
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
    // --agenda "..." puts another question on the table, e.g. one everyone answers alike, to see the skip offer.
    agenda: process.argv.includes('--agenda') ? process.argv[process.argv.indexOf('--agenda') + 1] : 'Should our 3-person startup write the backend of its MVP in Rust or in TypeScript?',
    context: 'Two of us know TypeScript well; one knows some Rust. The MVP must ship in 8 weeks.',
  });
  for (const p of meeting.participants) if (p.provider && CHEAP[p.provider]) Object.assign(p, CHEAP[p.provider]);
  if (useOllama) {
    // Two open models at the table: the ones named after --ollama, or the first two installed.
    const named = process.argv[process.argv.indexOf('--ollama') + 1];
    const info = infos.find((p) => p.id === 'ollama');
    const ids = named && !named.startsWith('--') ? named.split(',') : (info?.models ?? []).slice(0, 2).map((m) => m.id);
    const first = meeting.participants.find((p) => p.kind === 'ai')!;
    meeting.participants = meeting.participants.filter((p) => p.kind === 'human');
    ids.forEach((model, i) => {
      const preset = PERSONA_PRESETS[i];
      const efforts = info?.models.find((m) => m.id === model)?.efforts ?? [];
      meeting.participants.push({ ...first, id: `p-${i}`, name: `${preset.name} (${model})`, role: preset.role, persona: preset.persona, model, effort: efforts.includes('none') ? 'none' : '', color: PARTICIPANT_COLORS[i] });
    });
    meeting.settings.chairId = 'p-0';
  }
  meeting.settings.pauseAfterRound = false;
  meeting.settings.responseLength = 'brief';
  meeting.settings.closingStatements = true;
  meeting.settings.trackAlignment = true;
  // --chair <provider> picks who writes the conclusion and maps the alignment.
  const chairArg = process.argv[process.argv.indexOf('--chair') + 1];
  const chair = process.argv.includes('--chair') ? meeting.participants.find((p) => p.provider === chairArg) : undefined;
  if (chair) meeting.settings.chairId = chair.id;

  const room = path.join(os.tmpdir(), 'dilemma-smoke-room');
  fs.mkdirSync(room, { recursive: true });
  const session = new MeetingSession(meeting, {
    runTurn: (provider, req) => registry.runTurn(provider, req),
    save: () => undefined,
    log,
    folders: () => [],
    neutralCwd: () => room,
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
      // Everyone answered the blind round alike: take the offer and skip to the conclusion.
      if (s.skipOffer && !s.running) {
        process.stdout.write(`\n✓ all ${s.skipOffer.count} answered alike ("${s.skipOffer.position}"): skipping the discussion`);
        setImmediate(() => session.skipToConclusion());
        return;
      }
      // Wait for the alignment maps too: they run in the background.
      if (!s.running && !s.analyzing.length && (meeting.status === 'concluded' || s.awaitingUser)) resolve();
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
  const snaps = meeting.alignment ?? [];
  for (const s of snaps) {
    const who = (id: string) => meeting.participants.find((p) => p.id === id)?.name ?? id;
    console.log(
      s.error
        ? `alignment ${s.stage}: FAILED ${s.error}`
        : `alignment ${s.stage}: consensus ${s.consensus} · ${s.groups.map((g) => `${g.label} [${s.positions.filter((x) => x.group === g.key).map((x) => who(x.participantId)).join(', ')}]`).join(' / ')}${s.decision ? ` · decision ${s.decision.map((d) => `${who(d.participantId)} ${d.score}`).join(', ')}` : ''} (${s.model})`,
    );
  }
  const label = reliabilityLabel(meeting);
  console.log(label ? `reliability label: ${reliabilityText(label)}` : `reliability label: none (${reliabilityGap(meeting)})`);
  const alignmentOk = snaps.length >= 2 && snaps.every((s) => !s.error);
  console.log('\n' + meetingToMarkdown(meeting));
  // Give fire-and-forget cleanups (Antigravity deletes each turn's conversation) time to finish.
  await new Promise((r) => setTimeout(r, useOllama ? 0 : 4000));
  ollama.dispose();
  process.exit(meeting.status === 'concluded' && !errors.length && alignmentOk ? 0 : 1);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
