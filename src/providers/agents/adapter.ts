// Any agent CLI from AGENT_PRESETS, run read-only on the user's own sign-in.

import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import type { CustomProviderConfig, ModelOption } from '../../shared/types';
import { which } from '../binaries';
import { singlePrompt } from '../command';
import { childEnv, readVersion, runProcess, stderrTail } from '../process';
import {
  shorten,
  TurnAborted,
  TurnError,
  type Logger,
  type ProviderAdapter,
  type ProviderAuth,
  type ProviderDetection,
  type ProviderMeta,
  type TurnRequest,
  type TurnResult,
} from '../types';
import { runAcpTurn } from './acp';
import { agentPreset, type AgentPreset, type PrintRun } from './presets';

const ANSI = /\x1b\[[0-9;?]*[ -/]*[@-~]|\x1b\][^\x07]*\x07/g;
const MODEL_CACHE_MS = 30 * 60 * 1000;

/** Where a preset's CLI is installed, if it is. */
export function findAgentBinary(preset: AgentPreset): string | undefined {
  for (const name of preset.binaries) {
    const hit = which(name);
    if (hit) return hit;
  }
  for (const rel of preset.homePaths ?? []) {
    const p = path.join(os.homedir(), rel) + (process.platform === 'win32' ? '.exe' : '');
    try {
      if (fs.statSync(p).isFile()) return p;
    } catch {
      /* not there */
    }
  }
  return undefined;
}

/**
 * Model ids from a CLI's model list: the first word of each line that looks like one.
 * Headers, bullets and the marker of the current model are skipped.
 */
export function parseModelList(out: string): string[] {
  const ids: string[] = [];
  for (const raw of out.replace(ANSI, '').split(/\r?\n/)) {
    const word = raw.replace(/^[\s*>•→✓-]+/, '').split(/\s+/)[0] ?? '';
    if (!/^[a-z][\w.:/-]*\w$/i.test(word) || !/[\d-]/.test(word) || /^(model|name|id)s?$/i.test(word)) continue;
    if (!ids.includes(word)) ids.push(word);
  }
  return ids;
}

/** The prompt for a CLI with no system-prompt option, with where the shared folders are. */
export function agentPrompt(req: Pick<TurnRequest, 'systemPrompt' | 'prompt' | 'folders'>): string {
  const extra = req.folders.slice(1);
  const folders = extra.length ? `\n\nShared folders besides your working folder (read-only): ${extra.join(', ')}` : '';
  return `<meeting_instructions>\n${req.systemPrompt}${folders}\n</meeting_instructions>\n\n${req.prompt}`;
}

/** The arguments for one turn of a CLI that prints its answer. */
export function printArgs(run: PrintRun, req: Pick<TurnRequest, 'model' | 'effort' | 'folders'>): string[] {
  const args = [...run.args];
  if (run.modelFlag && req.model) args.push(run.modelFlag, req.model);
  if (run.effortFlag && req.effort) args.push(run.effortFlag, req.effort);
  if (run.folderFlag) for (const dir of req.folders.slice(1)) args.push(run.folderFlag, dir);
  return args;
}

export class AgentCliAdapter implements ProviderAdapter {
  readonly meta: ProviderMeta;
  readonly efforts: string[];
  readonly auth?: ProviderAuth;
  private readonly preset?: AgentPreset;
  private modelCache?: { at: number; bin: string; models: ModelOption[] };

  constructor(
    private readonly cfg: CustomProviderConfig,
    _index: number,
    private readonly log: Logger,
  ) {
    const preset = agentPreset(cfg.preset);
    this.preset = preset;
    this.efforts = preset?.efforts ?? [];
    this.meta = {
      label: cfg.label,
      vendor: preset?.vendor ?? 'Agent CLI',
      brand: preset?.brand ?? cfg.label,
      color: cfg.color || preset?.color || '#8A8A8A',
      kind: 'agent',
      fileAccess: true,
    };
    if (preset?.loginArgs) {
      this.auth = {
        loginArgs: preset.loginArgs,
        logoutArgs: preset.logoutArgs,
        dropEnv: () => preset.dropEnv ?? [],
      };
    }
  }

  get id(): string {
    return this.cfg.id;
  }

  private env(model: string): NodeJS.ProcessEnv {
    const p = this.preset!;
    const env = { ...childEnv(p.dropEnv ?? []), ...(p.env ?? {}) };
    if (p.run.protocol === 'acp' && p.run.modelEnv && model) env[p.run.modelEnv] = model;
    return env;
  }

  async detect(): Promise<ProviderDetection> {
    const p = this.preset;
    if (!p) return { available: false, error: `Dilemma doesn't know the agent CLI "${this.cfg.preset ?? ''}". Remove it and add it again.` };
    const bin = findAgentBinary(p);
    if (!bin) return { available: false, error: `${p.label} isn't installed (looked for ${p.binaries.join(', ')}). Get it at ${p.installUrl}` };
    const v = await readVersion(bin);
    return { available: !v.error, binaryPath: bin, version: v.version, error: v.error };
  }

  async listModels(bin: string | undefined): Promise<ModelOption[]> {
    const p = this.preset;
    if (!p) return [];
    let models = p.models;
    if (bin && p.modelsArgs) {
      const cached = this.modelCache;
      if (cached && cached.bin === bin && Date.now() - cached.at < MODEL_CACHE_MS) models = cached.models;
      else {
        try {
          const r = await runProcess({ bin, args: p.modelsArgs, cwd: os.tmpdir(), env: this.env(''), timeoutMs: 30000 });
          const ids = r.code === 0 ? parseModelList(r.stdout) : [];
          if (ids.length) {
            const known = new Map(p.models.map((m) => [m.id, m]));
            models = ids.map((id) => known.get(id) ?? { id, label: id, name: id });
            this.modelCache = { at: Date.now(), bin, models };
          } else this.log.warn(`${p.label}: "${p.modelsArgs.join(' ')}" listed no models: ${shorten(stderrTail(r.stderr) || r.stdout, 200)}`);
        } catch (err) {
          this.log.warn(`${p.label}: listing models failed: ${err instanceof Error ? err.message : String(err)}`);
        }
      }
    }
    const def: ModelOption = { id: '', label: 'Default', description: `The model set in your ${p.label} settings` };
    return [def, ...models];
  }

  suggested(): { model: string; effort: string } {
    return { model: '', effort: '' };
  }

  async runTurn(bin: string, req: TurnRequest): Promise<TurnResult> {
    const p = this.preset;
    if (!p) throw new TurnError(`Dilemma doesn't know the agent CLI "${this.cfg.preset ?? ''}".`);
    this.log.info(`${p.label} turn: model=${req.model || 'default'} effort=${req.effort || 'default'} cwd=${req.cwd}`);
    if (p.run.protocol === 'acp') {
      return runAcpTurn({
        bin,
        args: p.run.args,
        cwd: req.cwd,
        env: this.env(req.model),
        text: agentPrompt(req),
        model: req.model,
        authMethod: p.run.authMethod,
        label: p.label,
        signInHint: p.signInHint,
        signal: req.signal,
        timeoutMs: req.timeoutMs,
        onDelta: req.onDelta,
        onReset: req.onReset,
        onActivity: req.onActivity,
        log: (m) => this.log.info(m),
      });
    }
    return this.runPrint(p, p.run, bin, req);
  }

  private async runPrint(p: AgentPreset, run: PrintRun, bin: string, req: TurnRequest): Promise<TurnResult> {
    req.onActivity?.('thinking');
    let streamed = '';
    const res = await runProcess({
      bin,
      args: printArgs(run, req),
      cwd: req.cwd,
      stdin: singlePrompt(req.systemPrompt, req.prompt),
      env: this.env(req.model),
      signal: req.signal,
      timeoutMs: req.timeoutMs,
      onData: (chunk) => {
        const text = chunk.replace(ANSI, '');
        if (!text) return;
        streamed += text;
        req.onDelta?.(text);
      },
    });
    if (res.aborted) throw new TurnAborted();
    if (res.timedOut) throw new TurnError(`${p.label} took longer than ${Math.round(req.timeoutMs / 1000)} s and was stopped.`);
    const text = (res.stdout.replace(ANSI, '') || streamed).trim();
    const tail = stderrTail(res.stderr);
    if (res.code !== 0 || !text) {
      const auth = /log ?in|sign ?in|auth|unauthori[sz]ed|401|403/i.test(tail);
      if (auth) throw new TurnError(`${p.label} isn't signed in. ${p.signInHint}`, tail);
      if (!text) throw new TurnError(tail || `${p.label} exited with code ${res.code} without an answer.`, tail);
    }
    return { text, model: req.model || undefined };
  }
}
