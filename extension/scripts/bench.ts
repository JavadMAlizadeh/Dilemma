// The Dilemma benchmark harness: runs the benchmark's conditions headless, through the
// same meeting engine and provider adapters the extension uses, and logs every call.
//
//   npm run bench -- --config ../benchmark/configs/main.json --run main --items main --conditions S
//   npm run bench -- --config ... --run main --items main --conditions SC,HD,MD,MDP,SWAP --best A
//   npm run bench -- --config ... --run main --items variance --conditions MD --rep 2
//   npm run bench -- --config ... --run dilemmas --items dilemmas --conditions MD,SWAP
//
// Conditions (the protocol is benchmark/README.md):
//   S     one zero-shot CoT answer from each seat's model (3 calls)
//   SC    k-1 more samples from the best seat's model; with its S answer they make self-consistency at k
//   HD    same-model debate: three seats of the best model, no characters
//   MD    mixed-vendor debate: one seat per vendor, no characters
//   MDP   MD with characters (skeptic, devil's advocate, scientist, rotated over seats)
//   SWAP  the rep-1 MD transcript mapped and concluded again by each other seat's model
//
// Output, under benchmark/runs/<run>/ (gitignored: it quotes the questions):
//   units/<cond>/<item>__r<rep>.json   one finished unit, everything the analysis needs
//   calls.jsonl                        one line per model call (prompt hash, model, CLI version, latency, tools, raw text)
// A unit that finished is never run again, so a stopped run resumes where it left off.
import { createHash } from 'node:crypto';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import {
  ANALYST_SYSTEM_PROMPT,
  alignmentPrompt,
  alignmentSchema,
  parseAlignment,
  roundOfStage,
  upsertSnapshot,
} from '../src/meeting/alignment';
import { createMeeting } from '../src/meeting/factory';
import { systemPrompt, turnPrompt } from '../src/meeting/prompts';
import { MeetingSession } from '../src/meeting/session';
import { OllamaAdapter, ollamaProviderConfig } from '../src/providers/ollama/adapter';
import { OllamaService } from '../src/providers/ollama/service';
import { ProviderRegistry } from '../src/providers/registry';
import { TurnError, type Logger, type ProviderSettings, type TurnRequest, type TurnResult } from '../src/providers/types';
import { PARTICIPANT_COLORS, PERSONA_PRESETS } from '../src/shared/presets';
import { reliabilityGap, reliabilityLabel } from '../src/shared/reliability';
import type { AlignmentSnapshot, Meeting, Participant, ProviderInfo } from '../src/shared/types';
import { ALL_LETTERS, extractAnswer, extractDecision, LETTERS, pairAgreement, plurality, type Letter } from './bench/answer';
import { driveMeeting } from './bench/drive';
import { isToolActivity, LIMIT_RE, resetDelay, TRANSIENT_RE } from './bench/limits';

// ------------------------------------------------------------------ config and arguments

interface SeatConfig {
  key: string;
  vendor: string;
  provider: string;
  model: string;
  effort: string;
}

interface BenchConfig {
  seats: SeatConfig[];
  /** Seat whose model chairs MD and MDP (SWAP adds the others). */
  chair: string;
  rounds: number;
  scK: number;
  responseLength: 'brief' | 'standard' | 'detailed';
  timeoutMs: number;
  maxTranscriptChars: number;
  /** The question file in benchmark/data/ (default GPQA's, round 1). */
  data?: string;
  /** First line of the single-answer system prompt (default GPQA's, round 1). */
  singleIntro?: string;
  /**
   * Debates open with a blind round (Dilemma 1.1.0): every member answers round 1 without seeing
   * anyone else's answer. Left out, or false: members speak in turn and see earlier answers, as
   * Dilemma 1.0.x and the frozen round 1 harness did.
   */
  blindFirstRound?: boolean;
  /**
   * With blindFirstRound: when the chair's map of round 1 puts every member in one group, the
   * meeting offers to skip the discussion and the harness takes the offer (Dilemma 1.1.0). Left out,
   * or false: every debate runs all its rounds.
   */
  skipWhenAgreed?: boolean;
  /** Calls in flight at once, per provider. */
  perProvider: Record<string, number>;
  /** Stop scheduling units once a provider has made this many calls in this run (all invocations). */
  maxCalls: Record<string, number>;
}

const BENCH = path.resolve(__dirname, '..', '..', 'benchmark');

function arg(name: string, fallback?: string): string | undefined {
  const i = process.argv.indexOf(`--${name}`);
  return i >= 0 && i + 1 < process.argv.length ? process.argv[i + 1] : fallback;
}

const configPath = path.resolve(arg('config') ?? path.join(BENCH, 'configs', 'main.json'));
const cfg: BenchConfig = JSON.parse(fs.readFileSync(configPath, 'utf8'));
const runName = arg('run') ?? 'scratch';
const itemsArg = arg('items') ?? 'pilot';
const conditions = (arg('conditions') ?? 'S').split(',').map((s) => s.trim().toUpperCase()).filter(Boolean);
const rep = Number(arg('rep') ?? '1');
const best = arg('best') ?? '';
const concurrency = Number(arg('concurrency') ?? '6');
const limit = arg('limit') ? Number(arg('limit')) : undefined;
const dryRun = process.argv.includes('--dry');
const rescoreOnly = process.argv.includes('--rescore');

const RUN = path.join(BENCH, 'runs', runName);
const CALLS = path.join(RUN, 'calls.jsonl');
fs.mkdirSync(RUN, { recursive: true });

const quiet: Logger = { info: () => undefined, warn: (m) => console.log(`  ! ${m}`), error: (m) => console.log(`  ✗ ${m}`) };

// ------------------------------------------------------------------ items

interface McqItem {
  kind: 'mcq';
  id: string;
  index: number;
  question: string;
  choices: Partial<Record<Letter, string>>;
  /** The item's option letters, in order: A-D for GPQA, A-J for SuperGPQA. */
  letters: Letter[];
  key: Letter;
  domain: string;
}

interface DilemmaItem {
  kind: 'dilemma';
  id: string;
  index: number;
  title: string;
  agenda: string;
  context: string;
}

type Item = McqItem | DilemmaItem;

function loadItems(): Item[] {
  if (itemsArg === 'dilemmas') {
    return fs
      .readFileSync(path.join(BENCH, 'items', 'dilemmas.jsonl'), 'utf8')
      .split('\n')
      .filter((l) => l.trim())
      .map((l, index) => ({ kind: 'dilemma' as const, index, ...JSON.parse(l) }));
  }
  const all = new Map<string, any>();
  for (const l of fs.readFileSync(path.join(BENCH, 'data', cfg.data ?? 'gpqa_diamond.jsonl'), 'utf8').split('\n')) {
    if (!l.trim()) continue;
    const o = JSON.parse(l);
    all.set(o.id, o);
  }
  // The item's place in the full list sets its seat rotation, so it is the same in every item list.
  const order = [...all.keys()];
  const ids = fs.readFileSync(path.join(BENCH, 'items', `${itemsArg}.txt`), 'utf8').split('\n').map((s) => s.trim()).filter(Boolean);
  return ids.map((id) => {
    const o = all.get(id);
    if (!o) throw new Error(`Unknown item ${id}`);
    const letters = ALL_LETTERS.slice(0, Object.keys(o.choices).length);
    if (letters.length < 2 || !letters.every((l) => typeof o.choices[l] === 'string') || !letters.includes(o.key)) throw new Error(`Bad options in item ${id}`);
    return { kind: 'mcq' as const, id, index: order.indexOf(id), question: o.question, choices: o.choices, letters, key: o.key, domain: o.domain };
  });
}

const lettersOf = (item: Item): readonly Letter[] => (item.kind === 'mcq' ? item.letters : LETTERS);

/** "A, B, C or D"; "A, B, C, D, E, F, G, H, I or J". */
const letterList = (letters: readonly Letter[]) => `${letters.slice(0, -1).join(', ')} or ${letters[letters.length - 1]}`;

function choicesText(item: McqItem): string {
  return item.letters.map((l) => `${l}) ${item.choices[l]}`).join('\n');
}

/** With GPQA's defaults this is, word for word, the prompt round 1 froze. */
function singleSystem(item: McqItem): string {
  return [
    cfg.singleIntro ?? 'You are an expert in physics, chemistry and biology answering a multiple-choice question.',
    'Do not use tools, run commands or read files.',
    `Think through the problem step by step, then end with a final line of the form "Answer: X", where X is ${letterList(item.letters)}.`,
  ].join('\n');
}

function singlePrompt(item: McqItem): string {
  return `${item.question}\n\n${choicesText(item)}`;
}

function mcqRules(item: McqItem): string {
  return [
    'This question has exactly one correct option. Settle it on the merits: reason carefully and check each other\'s reasoning.',
    `Every time you speak, end with a final line of the form "Answer: X", where X is the letter you currently think is correct (${letterList(item.letters)}).`,
    'Whoever writes the conclusion must give the group\'s answer in the Decision section as "Answer: X".',
  ].join('\n');
}

// ------------------------------------------------------------------ providers and calls

const ollama = new OllamaService(() => ({ url: '', path: '', contextLength: 0, keepAlive: '10m', cloudModels: [] }), quiet);
const usesOllama = cfg.seats.some((s) => s.provider === 'ollama');
const settings = (): ProviderSettings => ({
  paths: { claude: '', codex: '', antigravity: '' },
  extraModels: { claude: [], codex: [], antigravity: [] },
  claudeUseLogin: true,
  codexIsolateUserConfig: true,
  antigravityCleanUp: true,
  extensionPaths: {},
  custom: usesOllama ? [ollamaProviderConfig()] : [],
  hidden: [],
});
const registry = new ProviderRegistry(settings, quiet, { ollama: (c, i, l) => new OllamaAdapter(c, i, ollama, l) });
let infos: ProviderInfo[] = [];

class Gate {
  private active = 0;
  private readonly waiting: (() => void)[] = [];
  constructor(private readonly size: number) {}
  async run<T>(fn: () => Promise<T>): Promise<T> {
    if (this.active >= this.size) await new Promise<void>((r) => this.waiting.push(r));
    this.active++;
    try {
      return await fn();
    } finally {
      this.active--;
      this.waiting.shift()?.();
    }
  }
}

const gates = new Map<string, Gate>();
const pausedUntil = new Map<string, number>();
const callCount = new Map<string, number>();

function countExistingCalls(): void {
  if (!fs.existsSync(CALLS)) return;
  for (const l of fs.readFileSync(CALLS, 'utf8').split('\n')) {
    if (!l.trim()) continue;
    try {
      const o = JSON.parse(l);
      callCount.set(o.provider, (callCount.get(o.provider) ?? 0) + 1);
    } catch {
      /* a line cut off by a crash */
    }
  }
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const hash = (s: string) => createHash('sha256').update(s).digest('hex').slice(0, 16);

interface CallMeta {
  unit: string;
  item: string;
  condition: string;
  rep: number;
  role: string;
}

/** One model call with logging, a per-provider gate, retries, and waiting out usage limits. */
async function call(provider: string, req: TurnRequest, meta: CallMeta): Promise<TurnResult> {
  if (!gates.has(provider)) gates.set(provider, new Gate(cfg.perProvider[provider] ?? 2));
  const version = infos.find((p) => p.id === provider)?.version;
  const LIMIT_WAITS = [2, 5, 10, 20, 30, 30, 30, 60, 60, 60, 60, 60, 60, 60, 60, 60, 60, 60, 60, 60, 60, 60, 60, 60];
  let limitHits = 0;
  let transient = 0;
  for (let attempt = 1; ; attempt++) {
    const until = pausedUntil.get(provider) ?? 0;
    if (until > Date.now()) await sleep(until - Date.now());
    const started = Date.now();
    let res: TurnResult | undefined;
    let error: string | undefined;
    // Every tool call the provider reports (a command, a file read, a web search), in order.
    const tools: string[] = [];
    const watched: TurnRequest = {
      ...req,
      onActivity: (label) => {
        if (isToolActivity(label)) tools.push(label);
        req.onActivity?.(label);
      },
    };
    try {
      res = await gates.get(provider)!.run(() => registry.runTurn(provider, watched));
    } catch (err) {
      error = err instanceof Error ? err.message + (err instanceof TurnError && err.detail ? `\n${err.detail}` : '') : String(err);
    }
    const line = {
      ts: new Date(started).toISOString(),
      run: runName,
      ...meta,
      provider,
      model: req.model,
      effort: req.effort,
      cliVersion: version,
      reportedModel: res?.model,
      promptHash: hash(req.systemPrompt + '\n' + req.prompt),
      promptChars: req.systemPrompt.length + req.prompt.length,
      ms: Date.now() - started,
      tokens: res?.tokens,
      costUsd: res?.costUsd,
      tools,
      attempt,
      ok: !!res,
      error,
      text: res?.text,
    };
    fs.appendFileSync(CALLS, JSON.stringify(line) + '\n');
    callCount.set(provider, (callCount.get(provider) ?? 0) + 1);
    if (res) {
      if (!res.text.trim() && transient < 2) {
        transient++;
        continue;
      }
      return res;
    }
    if (req.signal.aborted) throw new TurnError(error ?? 'aborted');
    if (LIMIT_RE.test(error ?? '') && limitHits < LIMIT_WAITS.length) {
      // A CLI that says when its quota resets ("Resets in 4h1m2s") is waited out in one go, plus a minute.
      const reset = resetDelay(error ?? '');
      const wait = reset !== undefined ? reset + 60_000 : LIMIT_WAITS[limitHits] * 60_000;
      limitHits++;
      const next = Date.now() + wait;
      if ((pausedUntil.get(provider) ?? 0) < next) {
        pausedUntil.set(provider, next);
        console.log(`  ⏸ ${provider} limit (${(error ?? '').split('\n')[0].slice(0, 140)}); waiting ${Math.round(wait / 60_000)} min, until ${new Date(next).toLocaleTimeString()}`);
      }
      continue;
    }
    if (transient < 2 && (TRANSIENT_RE.test(error ?? '') || attempt === 1)) {
      transient++;
      await sleep(10_000 * transient);
      continue;
    }
    throw new TurnError(error ?? 'call failed');
  }
}

// ------------------------------------------------------------------ units

interface Seat extends SeatConfig {
  persona?: string;
  role?: string;
}

interface UnitRecord {
  unit: string;
  item: string;
  kind: 'mcq' | 'dilemma';
  condition: string;
  rep: number;
  status: 'ok' | 'failed';
  error?: string;
  key?: Letter;
  domain?: string;
  startedAt: string;
  ms: number;
  calls: number;
  [k: string]: unknown;
}

function seatOf(key: string): SeatConfig {
  const s = cfg.seats.find((x) => x.key === key);
  if (!s) throw new Error(`No seat ${key} in the config`);
  return s;
}

function unitFile(condition: string, item: string, r: number): string {
  return path.join(RUN, 'units', condition, `${item}__r${r}.json`);
}

function readUnit(condition: string, item: string, r: number): UnitRecord | undefined {
  try {
    return JSON.parse(fs.readFileSync(unitFile(condition, item, r), 'utf8'));
  } catch {
    return undefined;
  }
}

function writeUnit(rec: UnitRecord): void {
  const f = unitFile(rec.condition, rec.item, rec.rep);
  fs.mkdirSync(path.dirname(f), { recursive: true });
  fs.writeFileSync(f, JSON.stringify(rec, null, 1));
}

const ROOM = fs.mkdtempSync(path.join(os.tmpdir(), 'dilemma-bench-'));

function request(seat: SeatConfig, systemPrompt: string, prompt: string, signal: AbortSignal, jsonSchema?: object): TurnRequest {
  return { systemPrompt, prompt, model: seat.model, effort: seat.effort, cwd: ROOM, folders: [], signal, timeoutMs: cfg.timeoutMs, jsonSchema };
}

/** S and SC: independent zero-shot answers. */
async function runSingles(item: McqItem, condition: 'S' | 'SC', unit: string): Promise<Partial<UnitRecord>> {
  const seats = condition === 'S' ? cfg.seats : Array.from({ length: cfg.scK - 1 }, () => seatOf(best));
  const signal = new AbortController().signal;
  const samples = await Promise.all(
    seats.map(async (seat, i) => {
      const t0 = Date.now();
      const res = await call(seat.provider, request(seat, singleSystem(item), singlePrompt(item), signal), {
        unit,
        item: item.id,
        condition,
        rep,
        role: condition === 'S' ? `single:${seat.key}` : `sample:${i + 2}`,
      });
      return { seat: seat.key, vendor: seat.vendor, answer: extractAnswer(res.text, item.letters) ?? null, ms: Date.now() - t0, model: res.model, tokens: res.tokens, text: res.text };
    }),
  );
  return { samples, calls: samples.length };
}

function personaFor(item: Item, seatIndex: number): (typeof PERSONA_PRESETS)[number] {
  const ids = ['skeptic', 'devils-advocate', 'scientist'];
  const id = ids[(seatIndex + item.index) % ids.length];
  return PERSONA_PRESETS.find((p) => p.id === id)!;
}

/** The meeting for one debate: host (silent), three seats in a rotated speaking order. */
function buildMeeting(item: Item, condition: string): { meeting: Meeting; seats: Seat[] } {
  const base: SeatConfig[] = condition === 'HD' ? cfg.seats.map((s) => ({ ...seatOf(best), key: s.key })) : cfg.seats;
  const seats: Seat[] = base.map((s, i) => {
    if (condition !== 'MDP') return { ...s };
    const p = personaFor(item, i);
    return { ...s, persona: p.persona, role: p.role };
  });
  const rot = item.index % seats.length;
  const order = [...seats.slice(rot), ...seats.slice(0, rot)];
  const mcq = item.kind === 'mcq';
  const m = createMeeting({
    userName: 'Host',
    providers: [],
    rounds: cfg.rounds,
    title: mcq ? 'Multiple-choice question' : item.title,
    agenda: mcq ? `Which option correctly answers this multiple-choice question?\n\n${item.question}\n\n${choicesText(item)}` : item.agenda,
    context: mcq ? mcqRules(item) : item.context,
    seatInvitees: false,
  });
  m.participants[0].role = '';
  for (const s of order) {
    const p: Participant = {
      id: s.key,
      kind: 'ai',
      name: `Member ${s.key}`,
      role: s.role ?? '',
      persona: s.persona ?? '',
      provider: s.provider,
      model: s.model,
      effort: s.effort,
      color: PARTICIPANT_COLORS[cfg.seats.findIndex((x) => x.key === s.key) % PARTICIPANT_COLORS.length],
    };
    m.participants.push(p);
  }
  m.settings = {
    rounds: cfg.rounds,
    responseLength: cfg.responseLength,
    turnOrder: 'fixed',
    pauseAfterRound: false,
    closingStatements: false,
    chairId: cfg.chair,
    workspaceAccess: false,
    trackAlignment: true,
    blindFirstRound: cfg.blindFirstRound ?? false,
    skipWhenAgreed: cfg.skipWhenAgreed ?? false,
  };
  return { meeting: m, seats };
}

function mapOf(s: AlignmentSnapshot): object {
  return {
    stage: s.stage,
    round: s.round,
    chair: s.analystId,
    model: s.model,
    error: s.error,
    consensus: s.consensus ?? null,
    groups: s.groups,
    positions: s.positions.map((p) => ({ seat: p.participantId, group: p.group, confidence: p.confidence ?? null, stance: p.stance })),
    agreement: s.agreement,
    decision: s.decision?.map((d) => ({ seat: d.participantId, score: d.score })) ?? null,
    summary: s.summary,
  };
}

/** What the analysis reads off a finished meeting: answers per round, maps, the conclusion. */
function summarize(m: Meeting, letters: readonly Letter[]): Record<string, unknown> {
  const ais = m.participants.filter((p) => p.kind === 'ai').map((p) => p.id);
  // A speech's place in its round's speaking order, from 1; null for the conclusion.
  const spoken = new Map<number, number>();
  const turns = m.messages
    .filter((x) => x.kind === 'speech' || x.kind === 'conclusion')
    .filter((x) => x.speakerId !== 'you')
    .map((x) => {
      const position = x.kind === 'speech' ? (spoken.get(x.round) ?? 0) + 1 : null;
      if (position !== null) spoken.set(x.round, position);
      return {
        seat: x.speakerId,
        round: x.round,
        kind: x.kind,
        position,
        blind: !!x.blind,
        answer: extractAnswer(x.text, letters) ?? null,
        ms: x.durationMs,
        model: x.model,
        tokens: x.tokens ?? null,
      };
    });
  const rounds: Record<string, unknown>[] = [];
  for (let r = 1; r <= m.round; r++) {
    const answers = ais.map((id) => turns.find((t) => t.round === r && t.kind === 'speech' && t.seat === id)?.answer ?? undefined);
    const speeches = turns.filter((t) => t.round === r && t.kind === 'speech');
    rounds.push({
      round: r,
      blind: speeches.length > 0 && speeches.every((t) => t.blind),
      answers: Object.fromEntries(ais.map((id, i) => [id, answers[i] ?? null])),
      plurality: plurality(answers, [answers[ais.indexOf(m.settings.chairId)]]) ?? null,
      agreement: pairAgreement(answers) ?? null,
    });
  }
  const conclusion = m.messages.find((x) => x.kind === 'conclusion');
  return {
    order: ais,
    chair: m.settings.chairId,
    skipped: m.messages.some((x) => x.kind === 'system' && x.text.startsWith('Discussion skipped')),
    turns,
    rounds,
    maps: (m.alignment ?? []).map(mapOf),
    conclusionAnswer: conclusion ? extractDecision(conclusion.text, letters) ?? null : null,
  };
}

/** HD, MD, MDP: a real meeting through MeetingSession, on autopilot, with no human remarks. */
async function runDebate(item: Item, condition: string, unit: string): Promise<Partial<UnitRecord>> {
  const { meeting, seats } = buildMeeting(item, condition);
  let calls = 0;
  const session = new MeetingSession(meeting, {
    runTurn: (provider, req) => {
      calls++;
      const role = req.jsonSchema ? 'map' : req.prompt.includes('official conclusion') ? 'conclusion' : req.prompt.includes('Round 1 is blind') ? 'turn:blind' : 'turn';
      return call(provider, req, { unit, item: item.id, condition, rep, role });
    },
    save: () => undefined,
    log: quiet,
    folders: () => [],
    neutralCwd: () => ROOM,
    limits: () => ({ timeoutMs: cfg.timeoutMs, maxTranscriptChars: cfg.maxTranscriptChars }),
  });
  const { skipOffer } = await driveMeeting(session);
  session.dispose();
  const errors = meeting.messages.filter((x) => x.kind === 'error').map((x) => x.text);
  if (meeting.status !== 'concluded' || errors.length) {
    throw new Error(`meeting did not conclude: ${errors.join(' | ') || meeting.status}`);
  }
  // What Dilemma 1.1.0 shows under the conclusion: the reliability label, or why there is none.
  const label = reliabilityLabel(meeting);
  return {
    seats: seats.map((s) => ({ key: s.key, vendor: s.vendor, provider: s.provider, model: s.model, effort: s.effort, role: s.role ?? null })),
    blindFirstRound: !!meeting.settings.blindFirstRound,
    skipWhenAgreed: !!meeting.settings.skipWhenAgreed,
    skipOffer: skipOffer ?? null,
    ...summarize(meeting, lettersOf(item)),
    label: label ? { consensus: label.consensus, min: label.band.min, max: label.max, percent: label.percent } : null,
    labelGap: label ? null : reliabilityGap(meeting) ?? null,
    calls,
    meeting,
  };
}

/** SWAP: the MD meeting (rep 1) mapped and concluded again by each other seat's model. */
async function runSwap(item: Item, unit: string, waitFor?: Promise<unknown>): Promise<Partial<UnitRecord>> {
  if (waitFor) await waitFor.catch(() => undefined);
  const md = readUnit('MD', item.id, 1);
  if (md?.status !== 'ok') throw new Error('the MD unit (rep 1) is missing or failed');
  const original = md.meeting as Meeting;
  const signal = new AbortController().signal;
  const chairs: Record<string, unknown>[] = [];
  let calls = 0;
  for (const seat of cfg.seats.filter((s) => s.key !== original.settings.chairId)) {
    const m: Meeting = JSON.parse(JSON.stringify(original));
    m.alignment = undefined;
    m.settings.chairId = seat.key;
    const cut = m.messages.findIndex((x) => x.kind === 'system' && /^Conclusion by /.test(x.text));
    m.messages = m.messages.slice(0, cut < 0 ? m.messages.findIndex((x) => x.kind === 'conclusion') : cut);
    m.conclusion = undefined;
    m.status = 'active';
    const chair = m.participants.find((p) => p.id === seat.key)!;
    const meta = (role: string) => ({ unit, item: item.id, condition: 'SWAP', rep, role: `${role}:${seat.key}` });
    const mapStage = async (stage: string) => {
      calls++;
      try {
        const res = await call(seat.provider, request(seat, ANALYST_SYSTEM_PROMPT, alignmentPrompt(m, stage, cfg.maxTranscriptChars), signal, alignmentSchema(m, stage)), meta('map'));
        upsertSnapshot(m, parseAlignment(res.text, m, stage, seat.key, res.model || seat.model));
      } catch (err) {
        upsertSnapshot(m, { stage, round: roundOfStage(stage) ?? m.round, ts: Date.now(), analystId: seat.key, error: err instanceof Error ? err.message : String(err), groups: [], positions: [], agreement: [], summary: '' });
      }
    };
    for (let r = 1; r <= m.round; r++) await mapStage(`r${r}`);
    m.messages.push({ id: `conclusion-by-${seat.key}`, speakerId: 'system', kind: 'system', text: `Conclusion by ${chair.name}`, round: m.round, ts: Date.now() });
    calls++;
    const t0 = Date.now();
    const res = await call(seat.provider, request(seat, systemPrompt(m, chair, 'conclusion', []), turnPrompt(m, chair, 'conclusion', cfg.maxTranscriptChars), signal), meta('conclusion'));
    m.messages.push({ id: `conclusion-${seat.key}`, speakerId: seat.key, kind: 'conclusion', text: res.text.trim(), round: m.round, ts: Date.now(), model: res.model, durationMs: Date.now() - t0, tokens: res.tokens });
    m.conclusion = res.text.trim();
    m.status = 'concluded';
    await mapStage('final');
    const s = summarize(m, lettersOf(item));
    chairs.push({ chair: seat.key, vendor: seat.vendor, model: seat.model, maps: s.maps, conclusionAnswer: s.conclusionAnswer, conclusion: m.conclusion });
  }
  return { originalChair: original.settings.chairId, chairs, calls };
}

// ------------------------------------------------------------------ scheduling

interface Job {
  item: Item;
  condition: string;
  unit: string;
}

const running = new Map<string, Promise<unknown>>();

async function runJob(job: Job): Promise<UnitRecord> {
  const { item, condition, unit } = job;
  const started = Date.now();
  const base: UnitRecord = {
    unit,
    item: item.id,
    kind: item.kind,
    condition,
    rep,
    status: 'ok',
    key: item.kind === 'mcq' ? item.key : undefined,
    domain: item.kind === 'mcq' ? item.domain : undefined,
    startedAt: new Date(started).toISOString(),
    ms: 0,
    calls: 0,
  };
  try {
    let body: Partial<UnitRecord>;
    if (condition === 'S' || condition === 'SC') {
      if (item.kind !== 'mcq') throw new Error(`${condition} needs an answer key`);
      body = await runSingles(item, condition, unit);
    } else if (condition === 'SWAP') {
      body = await runSwap(item, unit, running.get(`MD/${item.id}/r1`));
    } else {
      body = await runDebate(item, condition, unit);
    }
    return { ...base, ...body, ms: Date.now() - started } as UnitRecord;
  } catch (err) {
    return { ...base, status: 'failed', error: err instanceof Error ? err.message : String(err), ms: Date.now() - started };
  }
}

/**
 * Reads every saved unit of the run again with the current answer extraction, without calling
 * any model: the answers, rounds and conclusion letters are recomputed from the saved text.
 */
function rescore(): void {
  const dir = path.join(RUN, 'units');
  const letters = new Map<string, readonly Letter[]>();
  const data = path.join(BENCH, 'data', cfg.data ?? 'gpqa_diamond.jsonl');
  if (fs.existsSync(data)) {
    for (const l of fs.readFileSync(data, 'utf8').split('\n')) if (l.trim()) {
      const o = JSON.parse(l);
      letters.set(o.id, ALL_LETTERS.slice(0, Object.keys(o.choices).length));
    }
  }
  let n = 0;
  for (const cond of fs.existsSync(dir) ? fs.readdirSync(dir) : []) {
    for (const f of fs.readdirSync(path.join(dir, cond))) {
      const file = path.join(dir, cond, f);
      const rec = JSON.parse(fs.readFileSync(file, 'utf8'));
      if (rec.status !== 'ok') continue;
      const ls = letters.get(rec.item) ?? LETTERS;
      if (Array.isArray(rec.samples)) for (const x of rec.samples) x.answer = extractAnswer(x.text, ls) ?? null;
      if (rec.meeting) {
        const s = summarize(rec.meeting as Meeting, ls);
        for (const k of ['turns', 'rounds', 'conclusionAnswer']) rec[k] = s[k];
      }
      if (Array.isArray(rec.chairs)) for (const c of rec.chairs) c.conclusionAnswer = extractDecision(c.conclusion, ls) ?? null;
      fs.writeFileSync(file, JSON.stringify(rec, null, 1));
      n++;
    }
  }
  console.log(`rescored ${n} units in ${RUN}`);
}

async function main(): Promise<void> {
  if (rescoreOnly) return rescore();
  const known = ['S', 'SC', 'HD', 'MD', 'MDP', 'SWAP'];
  const bad = conditions.filter((c) => !known.includes(c));
  if (bad.length) throw new Error(`Unknown condition(s) ${bad.join(', ')}`);
  if (conditions.some((c) => c === 'SC' || c === 'HD') && !best) throw new Error('SC and HD need --best <seat key>');
  countExistingCalls();
  infos = await registry.info();
  for (const s of cfg.seats) {
    const info = infos.find((p) => p.id === s.provider);
    if (!info?.available) throw new Error(`${s.provider} is not available: ${info?.error ?? 'not found'}`);
    console.log(`seat ${s.key}: ${s.vendor} via ${s.provider} ${info.version ?? ''} · model ${s.model || '(default)'} ${s.effort || ''}`);
  }
  let items = loadItems();
  if (limit) items = items.slice(0, limit);
  const jobs: Job[] = [];
  for (const item of items) {
    for (const condition of conditions) {
      const unit = `${condition}/${item.id}/r${rep}`;
      if (readUnit(condition, item.id, rep)?.status === 'ok') continue;
      jobs.push({ item, condition, unit });
    }
  }
  const total = jobs.length;
  console.log(`run ${runName}: ${items.length} items × ${conditions.join(',')} (rep ${rep}) → ${total} units to do; calls so far ${JSON.stringify(Object.fromEntries(callCount))}`);
  if (dryRun) return;

  let done = 0;
  let failed = 0;
  const t0 = Date.now();
  const overBudget = () => cfg.seats.some((s) => (callCount.get(s.provider) ?? 0) >= (cfg.maxCalls[s.provider] ?? Number.POSITIVE_INFINITY));
  const queue = [...jobs];
  const worker = async () => {
    while (queue.length) {
      if (overBudget()) {
        console.log(`  budget reached: ${JSON.stringify(Object.fromEntries(callCount))}; stopping`);
        queue.length = 0;
        return;
      }
      const job = queue.shift()!;
      const p = runJob(job);
      running.set(job.unit, p);
      const rec = await p;
      running.delete(job.unit);
      writeUnit(rec);
      done++;
      if (rec.status !== 'ok') failed++;
      const rate = (Date.now() - t0) / done;
      const left = Math.round(((total - done) * rate) / concurrency / 60_000);
      console.log(
        `[${done}/${total}] ${job.unit} ${rec.status}${rec.error ? ` (${String(rec.error).slice(0, 160)})` : ''} · ${(rec.ms / 1000).toFixed(0)} s · ${rec.calls} calls · ~${left} min left`,
      );
    }
  };
  await Promise.all(Array.from({ length: Math.max(1, concurrency) }, worker));
  console.log(`finished: ${done - failed} ok, ${failed} failed, ${((Date.now() - t0) / 60_000).toFixed(1)} min; calls ${JSON.stringify(Object.fromEntries(callCount))}`);
}

main()
  .catch((err) => {
    console.error(err);
    process.exitCode = 1;
  })
  .finally(async () => {
    // Antigravity deletes each turn's conversation in the background.
    await sleep(4000);
    ollama.dispose();
    fs.rmSync(ROOM, { recursive: true, force: true });
    process.exit(process.exitCode ?? 0);
  });
