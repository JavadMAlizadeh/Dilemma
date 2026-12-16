import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import type { ModelOption } from '../shared/types';
import { findClaude } from './binaries';
import { childEnv, readVersion, runProcess, stderrTail } from './process';
import {
  shorten,
  TurnAborted,
  TurnError,
  withExtras,
  type Logger,
  type ProviderAdapter,
  type ProviderAuth,
  type ProviderDetection,
  type ProviderSettings,
  type TurnRequest,
  type TurnResult,
} from './types';

const MODELS: ModelOption[] = [
  { id: 'fable', label: 'Fable (latest)', description: 'Alias for the newest Fable model' },
  { id: 'opus', label: 'Opus (latest)', description: 'Alias for the newest Opus model' },
  { id: 'sonnet', label: 'Sonnet (latest)', description: 'Alias for the newest Sonnet model' },
  { id: 'haiku', label: 'Haiku (latest)', description: 'Alias for the newest Haiku model' },
  { id: 'claude-fable-5-2', label: 'Claude Fable 5.2' },
  { id: 'claude-opus-5-5', label: 'Claude Opus 5.5' },
  { id: 'claude-sonnet-5-5', label: 'Claude Sonnet 5.5' },
  { id: 'claude-haiku-5-5', label: 'Claude Haiku 5.5' },
];

/**
 * Short name of a model for invitee names: an alias ("opus") is named after the
 * newest model it stands for ("Opus 5.5"), a full id after its label.
 */
function nameOf(id: string): string | undefined {
  const exact = MODELS.find((m) => m.id === id && id.startsWith('claude-'));
  const target = exact ?? MODELS.find((m) => m.id.startsWith(`claude-${id}-`));
  return target?.label.replace(/^Claude\s+/, '');
}

/** Claude Code through its headless print mode: `claude -p --output-format stream-json`. */
export class ClaudeAdapter implements ProviderAdapter {
  readonly id = 'claude' as const;
  readonly efforts = ['low', 'medium', 'high', 'xhigh', 'max'];

  constructor(
    private readonly settings: () => ProviderSettings,
    private readonly log: Logger,
  ) {}

  readonly auth: ProviderAuth = {
    loginArgs: ['auth', 'login'],
    logoutArgs: ['auth', 'logout'],
    dropEnv: () => (this.settings().claudeUseLogin ? ['ANTHROPIC_API_KEY', 'ANTHROPIC_AUTH_TOKEN'] : []),
    status: async (bin) => {
      const useLogin = this.settings().claudeUseLogin;
      if (!useLogin && (process.env.ANTHROPIC_API_KEY || process.env.ANTHROPIC_AUTH_TOKEN)) {
        return { signedIn: true, detail: 'API key' };
      }
      const r = await runProcess({ bin, args: ['auth', 'status'], cwd: os.tmpdir(), env: childEnv(this.auth.dropEnv()), timeoutMs: 20000 });
      const o = JSON.parse(r.stdout);
      if (!o?.loggedIn) return { signedIn: false };
      const plan = typeof o.subscriptionType === 'string' && o.subscriptionType ? `Claude ${o.subscriptionType.charAt(0).toUpperCase()}${o.subscriptionType.slice(1)}` : '';
      return { signedIn: true, detail: plan || (typeof o.authMethod === 'string' ? o.authMethod : undefined) };
    },
  };

  async detect(): Promise<ProviderDetection> {
    const s = this.settings();
    const bin = findClaude({ configured: s.paths.claude, extensionPath: s.extensionPaths.claude });
    if (!bin) {
      return {
        available: false,
        error: s.paths.claude
          ? `No executable at ${s.paths.claude} (dilemma.claude.path).`
          : 'Claude Code CLI not found. Install the Claude Code extension, or set dilemma.claude.path.',
      };
    }
    const v = await readVersion(bin);
    return { available: !v.error, binaryPath: bin, version: v.version, error: v.error };
  }

  /** The model set in ~/.claude/settings.json, if any. */
  private userModel(): string | undefined {
    try {
      const file = path.join(process.env.CLAUDE_CONFIG_DIR || path.join(os.homedir(), '.claude'), 'settings.json');
      const model = JSON.parse(fs.readFileSync(file, 'utf8'))?.model;
      return typeof model === 'string' && model ? model : undefined;
    } catch {
      return undefined;
    }
  }

  async listModels(): Promise<ModelOption[]> {
    const user = this.userModel();
    const def: ModelOption = {
      id: '',
      label: user ? `Default (${user})` : 'Default',
      description: 'The model set in your Claude Code settings',
      name: user ? nameOf(user) : undefined,
    };
    // An alias ("opus") always means the newest model of its family, so it is listed
    // under that model's name ("Opus 5.5") and the full id it stands for is left out.
    const aliases = MODELS.filter((m) => !m.id.startsWith('claude-')).map((m) => {
      const name = nameOf(m.id);
      return { ...m, label: name ?? m.label, name, description: `Always the newest ${m.id.charAt(0).toUpperCase()}${m.id.slice(1)} model` };
    });
    const covered = new Set(aliases.map((a) => a.name));
    const full = MODELS.filter((m) => m.id.startsWith('claude-') && !covered.has(nameOf(m.id))).map((m) => ({ ...m, name: nameOf(m.id) }));
    return withExtras([def, ...aliases, ...full], this.settings().extraModels.claude);
  }

  suggested(models: ModelOption[]): { model: string; effort: string } {
    const user = this.userModel();
    const model = user && models.some((m) => m.id === user) ? user : 'opus';
    return { model, effort: '' };
  }

  async runTurn(bin: string, req: TurnRequest): Promise<TurnResult> {
    const args = [
      '-p',
      '--output-format',
      'stream-json',
      '--verbose',
      '--include-partial-messages',
      '--no-session-persistence',
      '--disable-slash-commands',
      '--strict-mcp-config',
      '--system-prompt',
      req.systemPrompt,
      '--tools',
      req.folders.length ? 'Read,Grep,Glob' : '',
    ];
    // The working directory is the first folder; the others are added to the workspace.
    for (const dir of req.folders.slice(1)) args.push('--add-dir', dir);
    if (req.model) args.push('--model', req.model);
    if (req.effort) args.push('--effort', req.effort);

    let finalText: string | undefined;
    let failure: string | undefined;
    let model: string | undefined;
    let costUsd: number | undefined;
    let tokens: number | undefined;
    let messageStarts = 0;

    const useLogin = this.settings().claudeUseLogin;
    this.log.info(`claude turn: model=${req.model || 'default'} effort=${req.effort || 'default'} cwd=${req.cwd}`);
    const res = await runProcess({
      bin,
      args,
      cwd: req.cwd,
      stdin: req.prompt,
      // An API key in the environment would take precedence over the Claude Code login.
      env: childEnv(useLogin ? ['ANTHROPIC_API_KEY', 'ANTHROPIC_AUTH_TOKEN'] : []),
      signal: req.signal,
      timeoutMs: req.timeoutMs,
      onLine: (line) => {
        let o: any;
        try {
          o = JSON.parse(line);
        } catch {
          return;
        }
        switch (o?.type) {
          case 'system':
            if (o.subtype === 'init' && typeof o.model === 'string') model = o.model;
            break;
          case 'stream_event': {
            const ev = o.event;
            if (ev?.type === 'message_start') {
              if (messageStarts++ > 0) req.onReset?.();
            } else if (ev?.type === 'content_block_start' && ev.content_block?.type === 'thinking') {
              req.onActivity?.('thinking');
            } else if (ev?.type === 'content_block_delta' && ev.delta?.type === 'text_delta' && ev.delta.text) {
              req.onDelta?.(ev.delta.text);
            }
            break;
          }
          case 'assistant':
            for (const block of o.message?.content ?? []) {
              if (block?.type === 'tool_use') req.onActivity?.(describeTool(block.name, block.input));
            }
            break;
          case 'result': {
            const text = typeof o.result === 'string' ? o.result : '';
            if (o.is_error || (o.subtype && o.subtype !== 'success')) {
              failure = text || o.api_error_status || o.subtype || 'Claude Code reported an error.';
            } else {
              finalText = text;
            }
            if (typeof o.total_cost_usd === 'number') costUsd = o.total_cost_usd;
            const u = o.usage;
            if (u) {
              tokens =
                (u.input_tokens ?? 0) +
                (u.output_tokens ?? 0) +
                (u.cache_read_input_tokens ?? 0) +
                (u.cache_creation_input_tokens ?? 0);
            }
            break;
          }
        }
      },
    });

    if (res.aborted) throw new TurnAborted();
    if (res.timedOut) throw new TurnError(`Claude Code took longer than ${Math.round(req.timeoutMs / 1000)} s and was stopped.`);
    if (failure) {
      const authHint =
        /log ?in|auth|api key|credential|unauthori[sz]ed|401/i.test(failure)
          ? useLogin
            ? ' (Dilemma uses your Claude Code login and ignores ANTHROPIC_API_KEY. Sign in through the Claude Code extension, or turn off dilemma.claude.useLogin to use the key.)'
            : ' (dilemma.claude.useLogin is off, so ANTHROPIC_API_KEY from your environment was used.)'
          : '';
      throw new TurnError(failure + authHint, stderrTail(res.stderr));
    }
    if (finalText === undefined) {
      const tail = stderrTail(res.stderr);
      throw new TurnError(
        tail || (res.code ? `Claude Code exited with code ${res.code}.` : 'Claude Code returned no answer.'),
        tail,
      );
    }
    return { text: finalText, model, costUsd, tokens };
  }
}

function describeTool(name: string, input: any): string {
  const file = typeof input?.file_path === 'string' ? path.basename(input.file_path) : undefined;
  switch (name) {
    case 'Read':
      return file ? `reading ${file}` : 'reading a file';
    case 'Grep':
      return input?.pattern ? `searching for “${shorten(String(input.pattern), 30)}”` : 'searching';
    case 'Glob':
      return input?.pattern ? `looking for ${shorten(String(input.pattern), 30)}` : 'listing files';
    default:
      return `using ${name}`;
  }
}
