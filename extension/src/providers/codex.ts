import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import type { ModelOption } from '../shared/types';
import { findCodex } from './binaries';
import { readVersion, runProcess, stderrTail } from './process';
import {
  shorten,
  TurnAborted,
  TurnError,
  withExtras,
  withoutEmail,
  type Logger,
  type ProviderAdapter,
  type ProviderAuth,
  type ProviderDetection,
  type ProviderSettings,
  type TurnRequest,
  type TurnResult,
} from './types';

/** Reasoning levels meant for long agentic runs, not for a turn in a conversation. */
const HIDDEN_EFFORTS = new Set(['persistent']);

const FALLBACK_MODELS: ModelOption[] = [
  { id: 'gpt-6.3-astra', label: 'GPT-6.3-Astra' },
  { id: 'gpt-6.2-astra', label: 'GPT-6.2-Astra' },
  { id: 'gpt-6.2-sol', label: 'GPT-6.2-Sol' },
  { id: 'gpt-6-luna', label: 'GPT-6-Luna' },
];

function codexHome(): string {
  return process.env.CODEX_HOME || path.join(os.homedir(), '.codex');
}

/**
 * Encodes a string as a TOML basic string for `-c key=value` overrides.
 * JSON escapes are valid TOML escapes, apart from lone surrogates and DEL.
 */
function tomlString(s: string): string {
  const wellFormed = (s as any).toWellFormed ? (s as any).toWellFormed() : s;
  return JSON.stringify(wellFormed).replace(/\u007f/g, '\\u007F');
}

/** Codex through `codex exec --json`, read-only and ephemeral. */
export class CodexAdapter implements ProviderAdapter {
  readonly id = 'codex' as const;
  readonly efforts = ['low', 'medium', 'high', 'xhigh', 'max', 'ultra'];

  constructor(
    private readonly settings: () => ProviderSettings,
    private readonly log: Logger,
  ) {}

  readonly auth: ProviderAuth = {
    loginArgs: ['login'],
    logoutArgs: ['logout'],
    dropEnv: () => [],
    status: async (bin) => {
      const r = await runProcess({ bin, args: ['login', 'status'], cwd: os.tmpdir(), timeoutMs: 20000 });
      const line = `${r.stdout}\n${r.stderr}`.split(/\r?\n/).map((l) => l.trim()).find(Boolean) ?? '';
      if (r.code !== 0 || /not logged in/i.test(line)) return { signedIn: false };
      return { signedIn: true, detail: withoutEmail(line.replace(/^logged in (using|with|as)\s*/i, '')) || undefined };
    },
  };

  async detect(): Promise<ProviderDetection> {
    const s = this.settings();
    const bin = findCodex({ configured: s.paths.codex, extensionPath: s.extensionPaths.codex });
    if (!bin) {
      return {
        available: false,
        error: s.paths.codex
          ? `No executable at ${s.paths.codex} (dilemma.codex.path).`
          : 'Codex CLI not found. Install the Codex extension (openai.chatgpt), or set dilemma.codex.path.',
      };
    }
    const v = await readVersion(bin);
    return { available: !v.error, binaryPath: bin, version: v.version, error: v.error };
  }

  /** The top-level `model` key of ~/.codex/config.toml. */
  private userModel(): string | undefined {
    try {
      const text = fs.readFileSync(path.join(codexHome(), 'config.toml'), 'utf8');
      const top = text.split(/^\s*\[/m)[0];
      return /^\s*model\s*=\s*"([^"]+)"/m.exec(top)?.[1];
    } catch {
      return undefined;
    }
  }

  async listModels(): Promise<ModelOption[]> {
    let models: ModelOption[] = [];
    try {
      const cache = JSON.parse(fs.readFileSync(path.join(codexHome(), 'models_cache.json'), 'utf8'));
      models = (Array.isArray(cache?.models) ? cache.models : [])
        .filter((m: any) => typeof m?.slug === 'string' && m.visibility !== 'hide')
        .sort((a: any, b: any) => (a.priority ?? 99) - (b.priority ?? 99))
        .map(
          (m: any): ModelOption => ({
            id: m.slug,
            label: m.display_name || m.slug,
            description: m.description,
            efforts: (Array.isArray(m.supported_reasoning_levels) ? m.supported_reasoning_levels : [])
              .map((l: any) => (typeof l === 'string' ? l : l?.effort))
              .filter((e: unknown): e is string => typeof e === 'string' && !HIDDEN_EFFORTS.has(e)),
          }),
        );
    } catch {
      /* no cache yet: Codex writes it after its first run */
    }
    if (!models.length) models = FALLBACK_MODELS;
    const user = this.userModel();
    const def: ModelOption = {
      id: '',
      label: user ? `Default (${user})` : 'Default',
      description: 'The model set in your Codex config.toml',
    };
    return withExtras([def, ...models], this.settings().extraModels.codex);
  }

  suggested(models: ModelOption[]): { model: string; effort: string } {
    const user = this.userModel();
    const real = models.filter((m) => m.id);
    const model = user && real.some((m) => m.id === user) ? user : (real[0]?.id ?? '');
    return { model, effort: 'medium' };
  }

  async runTurn(bin: string, req: TurnRequest): Promise<TurnResult> {
    const isolate = this.settings().codexIsolateUserConfig;
    const args = [
      'exec',
      '--json',
      '--skip-git-repo-check',
      '--ephemeral',
      '--sandbox',
      'read-only',
      '-C',
      req.cwd,
      '-c',
      'approval_policy="never"',
      '-c',
      `developer_instructions=${tomlString(req.systemPrompt)}`,
    ];
    if (isolate) args.push('--ignore-user-config', '--ignore-rules');
    // With the user config ignored, "Default" still means the model the user picked in Codex.
    const model = req.model || (isolate ? (this.userModel() ?? '') : '');
    if (model) args.push('-m', model);
    if (req.effort) args.push('-c', `model_reasoning_effort=${tomlString(req.effort)}`);
    args.push('-');

    let answer: string | undefined;
    let finalAnswer: string | undefined;
    let failure: string | undefined;
    let tokens: number | undefined;

    this.log.info(`codex turn: model=${model || 'default'} effort=${req.effort || 'default'} cwd=${req.cwd}`);
    req.onActivity?.('thinking');
    const res = await runProcess({
      bin,
      args,
      cwd: req.cwd,
      stdin: req.prompt,
      signal: req.signal,
      timeoutMs: req.timeoutMs,
      onLine: (line) => {
        let o: any;
        try {
          o = JSON.parse(line);
        } catch {
          return;
        }
        const item = o?.item;
        switch (o?.type) {
          case 'item.started':
          case 'item.updated':
          case 'item.completed':
            if (!item) break;
            if (item.type === 'agent_message' && o.type === 'item.completed' && typeof item.text === 'string') {
              // Codex sends whole messages, not deltas; show each as it lands.
              if (answer !== undefined) req.onReset?.();
              answer = item.text;
              if (item.phase === 'final_answer') finalAnswer = item.text;
              req.onDelta?.(item.text);
            } else if (item.type === 'reasoning') {
              req.onActivity?.('thinking');
            } else if (item.type === 'command_execution' && o.type === 'item.started') {
              req.onActivity?.(`running ${shorten(String(item.command ?? 'a command'), 40)}`);
            } else if (item.type === 'web_search') {
              req.onActivity?.('searching the web');
            } else if (item.type === 'mcp_tool_call' && o.type === 'item.started') {
              req.onActivity?.(`calling ${item.tool ?? 'a tool'}`);
            } else if (item.type === 'error' && typeof item.message === 'string') {
              this.log.warn(`codex: ${item.message}`);
            }
            break;
          case 'turn.completed': {
            const u = o.usage;
            if (u) tokens = (u.input_tokens ?? 0) + (u.output_tokens ?? 0);
            break;
          }
          case 'turn.failed':
            failure = o.error?.message ?? 'Codex reported a failed turn.';
            break;
          case 'error':
            failure = typeof o.message === 'string' ? o.message : 'Codex reported an error.';
            break;
        }
      },
    });

    if (res.aborted) throw new TurnAborted();
    if (res.timedOut) throw new TurnError(`Codex took longer than ${Math.round(req.timeoutMs / 1000)} s and was stopped.`);
    const text = finalAnswer ?? answer;
    if (text !== undefined && text.trim()) return { text, model: model || undefined, tokens };
    const tail = stderrTail(res.stderr);
    throw new TurnError(
      failure ?? (tail || (res.code ? `Codex exited with code ${res.code}.` : 'Codex returned no answer.')),
      tail,
    );
  }
}
