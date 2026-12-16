import * as os from 'node:os';
import type { ModelOption } from '../shared/types';
import { findAntigravity } from './binaries';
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

const FALLBACK_MODELS: ModelOption[] = [
  { id: 'gemini-4-hydrogen-high', label: 'Gemini 4 Hydrogen (High)' },
  { id: 'gemini-4-hydrogen-xhigh', label: 'Gemini 4 Hydrogen (XHigh)' },
  { id: 'gemini-4-hydrogen-medium', label: 'Gemini 4 Hydrogen (Medium)' },
  { id: 'gemini-4-hydrogen-low', label: 'Gemini 4 Hydrogen (Low)' },
];

const MODEL_CACHE_MS = 30 * 60 * 1000;

/**
 * Antigravity through the `agy` CLI in headless mode: the prompt goes in as a
 * stream-json `user` event on stdin, the answer streams back as `step_update` events.
 */
export class AntigravityAdapter implements ProviderAdapter {
  readonly id = 'antigravity' as const;
  readonly efforts = ['none', 'low', 'medium', 'high', 'xhigh', 'max'];
  private modelCache?: { at: number; bin: string; models: ModelOption[] };

  constructor(
    private readonly settings: () => ProviderSettings,
    private readonly log: Logger,
  ) {}

  readonly auth: ProviderAuth = {
    loginArgs: ['login'],
    logoutArgs: ['logout'],
    dropEnv: () => [],
    status: async (bin) => {
      const r = await runProcess({ bin, args: ['login', '--status'], cwd: os.tmpdir(), timeoutMs: 20000 });
      if (r.code !== 0) return { signedIn: false };
      // "Signed in as someone@example.com (Google OAuth)." -> "Google OAuth"
      const how = /\(([^)]+)\)/.exec(r.stdout)?.[1];
      return { signedIn: true, detail: how ? withoutEmail(how) : undefined };
    },
  };

  async detect(): Promise<ProviderDetection> {
    const s = this.settings();
    const bin = findAntigravity({ configured: s.paths.antigravity });
    if (!bin) {
      return {
        available: false,
        error: s.paths.antigravity
          ? `No executable at ${s.paths.antigravity} (dilemma.antigravity.path).`
          : 'Antigravity CLI (agy) not found in ~/.gemini/bin. Install the Antigravity extension and sign in once, or set dilemma.antigravity.path.',
      };
    }
    const v = await readVersion(bin);
    return { available: !v.error, binaryPath: bin, version: v.version, error: v.error };
  }

  async listModels(bin: string | undefined): Promise<ModelOption[]> {
    let models: ModelOption[] = [];
    if (bin) {
      const cached = this.modelCache;
      if (cached && cached.bin === bin && Date.now() - cached.at < MODEL_CACHE_MS) {
        models = cached.models;
      } else {
        try {
          const r = await runProcess({ bin, args: ['models'], cwd: os.tmpdir(), timeoutMs: 45000 });
          models = r.stdout
            .split(/\r?\n/)
            .map((l) => /^(\S+)\t+(.+)$/.exec(l.trim()))
            .filter((m): m is RegExpExecArray => !!m)
            .map((m) => ({ id: m[1], label: m[2].trim() }));
          if (models.length) this.modelCache = { at: Date.now(), bin, models };
          else this.log.warn(`agy models returned no models: ${shorten(stderrTail(r.stderr) || r.stdout, 200)}`);
        } catch (err) {
          this.log.warn(`agy models failed: ${err instanceof Error ? err.message : String(err)}`);
        }
      }
    }
    if (!models.length) models = FALLBACK_MODELS;
    const def: ModelOption = { id: '', label: 'Default', description: 'The model set in your Antigravity settings' };
    return withExtras([def, ...models], this.settings().extraModels.antigravity);
  }

  suggested(models: ModelOption[]): { model: string; effort: string } {
    return { model: models.find((m) => m.id)?.id ?? '', effort: '' };
  }

  async runTurn(bin: string, req: TurnRequest): Promise<TurnResult> {
    // Headless agy auto-approves file edits in its working folder. In plan mode it
    // auto-denies edits and commands but still lets the agent read, which is what
    // a meeting needs. (agy warns that plan mode "has no effect" without slash
    // commands; that refers to the planning workflow, not the permissions.)
    const args = [
      '--input-format',
      'stream-json',
      '--output-format',
      'stream-json',
      '--disable-slash-commands',
      '--mode',
      'plan',
    ];
    if (req.model) args.push('--model', req.model);
    if (req.effort) args.push('--effort', req.effort);
    for (const dir of req.folders.slice(1)) args.push('--add-dir', dir);

    // agy has no system-prompt flag, so the meeting instructions travel with the prompt.
    const content = `<meeting_instructions>\n${req.systemPrompt}\n</meeting_instructions>\n\n${req.prompt}`;
    const stdin = JSON.stringify({ event: 'user', message: { content } }) + '\n';

    let conversationId: string | undefined;
    let model: string | undefined;
    let status: string | undefined;
    let response: string | undefined;
    let failure: string | undefined;
    let tokens: number | undefined;
    let denied: string[] = [];
    let currentStep = -1;

    this.log.info(`antigravity turn: model=${req.model || 'default'} effort=${req.effort || 'default'} cwd=${req.cwd}`);
    req.onActivity?.('thinking');
    try {
      const res = await runProcess({
        bin,
        args,
        cwd: req.cwd,
        stdin,
        signal: req.signal,
        timeoutMs: req.timeoutMs,
        onLine: (line) => {
          let o: any;
          try {
            o = JSON.parse(line);
          } catch {
            return;
          }
          switch (o?.event) {
            case 'init':
              conversationId = o.conversation_id ?? conversationId;
              if (typeof o.init?.model === 'string') model = o.init.model;
              break;
            case 'step_update': {
              const su = o.step_update ?? {};
              conversationId ??= su.conversation_id;
              if (su.step_type === 'agent_response') {
                if (su.step_index !== currentStep) {
                  if (currentStep !== -1) req.onReset?.();
                  currentStep = su.step_index;
                }
                if (typeof su.text_delta === 'string' && su.text_delta) req.onDelta?.(su.text_delta);
              } else if (su.step_type === 'tool' && su.state === 'ACTIVE') {
                req.onActivity?.(describeTool(su.tool_name, su.tool_info));
              }
              break;
            }
            case 'result': {
              const r = o.result ?? {};
              conversationId ??= r.conversation_id;
              status = r.status;
              response = typeof r.response === 'string' ? r.response : undefined;
              if (r.error) failure = String(r.error);
              if (typeof r.usage?.total_tokens === 'number') tokens = r.usage.total_tokens;
              if (Array.isArray(r.denied_actions)) {
                denied = r.denied_actions.map((d: any) => String(d?.display_name || d?.action || 'a tool'));
              }
              break;
            }
          }
        },
      });

      if (res.aborted) throw new TurnAborted();
      if (res.timedOut) {
        throw new TurnError(`Antigravity took longer than ${Math.round(req.timeoutMs / 1000)} s and was stopped.`);
      }
      if (status === 'SUCCESS' && response?.trim()) return { text: response.trim(), model, tokens };
      const tail = stderrTail(res.stderr);
      let message: string;
      if (failure) message = failure;
      else if (denied.length) {
        const what = [...new Set(denied)].join(', ');
        message = `Antigravity tried to use a tool that meetings don't allow (${what}) and gave no answer. Retry the turn.`;
      } else if (status === 'SUCCESS') message = 'Antigravity finished without an answer. Retry the turn.';
      else if (status) message = `Antigravity finished with status ${status}.`;
      else message = tail || `Antigravity exited with code ${res.code}.`;
      throw new TurnError(message, tail);
    } finally {
      if (conversationId && this.settings().antigravityCleanUp) void this.cleanUp(bin, conversationId);
    }
  }

  /** Deletes the conversation agy saved for this turn, so meetings don't fill the Antigravity history. */
  private async cleanUp(bin: string, conversationId: string): Promise<void> {
    try {
      const r = await runProcess({
        bin,
        args: ['conversations', 'clean', '--yes', conversationId],
        cwd: os.tmpdir(),
        timeoutMs: 30000,
      });
      if (r.code !== 0) this.log.warn(`agy conversations clean ${conversationId} exited ${r.code}: ${stderrTail(r.stderr)}`);
    } catch (err) {
      this.log.warn(`agy conversations clean failed: ${err instanceof Error ? err.message : String(err)}`);
    }
  }
}

function describeTool(name: unknown, info: any): string {
  const tool = typeof name === 'string' ? name : typeof info?.name === 'string' ? info.name : 'a tool';
  if (/view|read/i.test(tool)) return 'reading files';
  if (/grep|search|find/i.test(tool)) return 'searching';
  if (/browser|web|url/i.test(tool)) return 'browsing';
  return `using ${tool.replace(/_/g, ' ')}`;
}
