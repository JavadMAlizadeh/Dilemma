// Open models on this computer, through Ollama.

import { isCloudName, prettyCloudName, prettyModelName } from '../../shared/models';
import { CUSTOM_PROVIDER_COLORS } from '../../shared/presets';
import type { CustomProviderConfig, ModelOption } from '../../shared/types';
import { readOnlyFileTools } from '../fileTools';
import {
  TurnAborted,
  TurnError,
  type Logger,
  type ProviderAdapter,
  type ProviderDetection,
  type ProviderMeta,
  type TurnRequest,
  type TurnResult,
} from '../types';
import { OllamaError, type ChatMessage, type ChatRequest, type ToolCall } from './client';
import { isChat, type ModelInfo, type OllamaService } from './service';

/** Tool round-trips before the model has to answer. */
const MAX_TOOL_STEPS = 8;

export const OLLAMA_PROVIDER_ID = 'ollama';

export function ollamaProviderConfig(): CustomProviderConfig {
  return { id: OLLAMA_PROVIDER_ID, kind: 'ollama', label: 'Ollama' };
}

/** Models that take a thinking level rather than on or off. */
function thinkLevels(name: string, info: ModelInfo): boolean {
  return /^gpt-?oss/i.test(name) || /^gptoss$/i.test(info.family ?? '');
}

/** Effort levels an invitee on this model can pick: "none" turns thinking off. */
export function effortsFor(name: string, info: ModelInfo): string[] {
  if (!info.capabilities.has('thinking')) return [];
  return thinkLevels(name, info) ? ['low', 'medium', 'high'] : ['none', 'high'];
}

function thinkFor(effort: string, name: string, info: ModelInfo): ChatRequest['think'] {
  if (!effort || !info.capabilities.has('thinking')) return undefined;
  if (thinkLevels(name, info)) return effort === 'none' ? 'low' : (effort as 'low' | 'medium' | 'high');
  return effort !== 'none';
}

const CONTEXT_STEPS = [8192, 16384, 32768, 65536, 131072, 262144];

/**
 * The context window for a turn. Ollama's own default is small and silently drops
 * the start of a long prompt, so every turn asks for enough room: the prompt (about
 * three characters a token), the answer, and file contents the model may read. Steps
 * keep the size from changing every turn, which would reload the model.
 */
export function contextFor(promptChars: number, withTools: boolean, modelMax: number | undefined, configured: number): number {
  if (configured > 0) return modelMax ? Math.min(configured, modelMax) : configured;
  const need = Math.ceil(promptChars / 3) + 3000 + (withTools ? 12000 : 0);
  const step = CONTEXT_STEPS.find((s) => s >= need) ?? CONTEXT_STEPS[CONTEXT_STEPS.length - 1];
  return modelMax ? Math.min(step, modelMax) : step;
}

/**
 * Takes <think>…</think> sections out of streamed text, for models that write their
 * reasoning into the answer. A tag split across chunks is held back until it is whole.
 */
export class ThinkFilter {
  private inside = false;
  private pending = '';
  private started = false;

  constructor(private readonly onThinking?: () => void) {}

  push(chunk: string): string {
    let s = this.pending + chunk;
    this.pending = '';
    let out = '';
    while (s) {
      // Only a section at the very start of the answer is reasoning; later tags are text.
      if (!this.inside && this.started) {
        out += s;
        break;
      }
      if (!this.inside) {
        const lead = s.replace(/^\s+/, '');
        if (!lead) {
          this.pending = s;
          break;
        }
        if (lead.startsWith('<think>')) {
          this.inside = true;
          this.onThinking?.();
          s = lead.slice('<think>'.length);
          continue;
        }
        if ('<think>'.startsWith(lead)) {
          this.pending = s;
          break;
        }
        this.started = true;
        out += s;
        break;
      }
      const end = s.indexOf('</think>');
      if (end >= 0) {
        this.inside = false;
        s = s.slice(end + '</think>'.length).replace(/^\s+/, '');
        continue;
      }
      // Keep a possible start of "</think>" for the next chunk.
      for (let k = Math.min(s.length, '</think>'.length - 1); k > 0; k--) {
        if ('</think>'.startsWith(s.slice(-k))) {
          this.pending = s.slice(-k);
          break;
        }
      }
      break;
    }
    if (out) this.started = true;
    return out;
  }

  /** What is left at the end of the answer. */
  flush(): string {
    const rest = this.inside ? '' : this.pending;
    this.pending = '';
    return rest;
  }
}

function argsOf(call: ToolCall): unknown {
  const a = call.function.arguments;
  if (typeof a !== 'string') return a ?? {};
  try {
    return JSON.parse(a);
  } catch {
    return {};
  }
}

export class OllamaAdapter implements ProviderAdapter {
  readonly efforts: string[] = [];
  readonly meta: ProviderMeta;

  constructor(
    private readonly cfg: CustomProviderConfig,
    index: number,
    private readonly ollama: OllamaService,
    private readonly log: Logger,
  ) {
    this.meta = {
      label: cfg.label,
      vendor: 'Open models on this computer',
      brand: cfg.label,
      color: cfg.color || CUSTOM_PROVIDER_COLORS[index % CUSTOM_PROVIDER_COLORS.length],
      kind: 'ollama',
      fileAccess: true,
    };
  }

  get id(): string {
    return this.cfg.id;
  }

  async detect(): Promise<ProviderDetection> {
    let client;
    try {
      client = await this.ollama.ensureRunning();
    } catch (err) {
      return { available: false, error: err instanceof Error ? err.message : String(err) };
    }
    const version = await client.version();
    const models = await this.ollama.installed().catch(() => []);
    if (!models.some(isChat) && !this.ollama.settings().cloudModels.length) {
      return {
        available: false,
        version: version ? `Ollama ${version}` : undefined,
        error: 'No models downloaded yet. Open Models (/models) to download one, or add a cloud model.',
      };
    }
    return { available: true, version: version ? `Ollama ${version}` : undefined, binaryPath: this.ollama.binary() };
  }

  async listModels(): Promise<ModelOption[]> {
    const models = await this.ollama.installed().catch(() => []);
    const local = models.filter(isChat).map((m) => {
      const caps = new Set(m.capabilities);
      const info: ModelInfo = { capabilities: caps, contextLength: m.contextLength };
      const facts = [m.parameterSize, m.quantization, caps.has('tools') ? 'reads files' : "can't open files", caps.has('thinking') ? 'thinks' : '', caps.has('vision') ? 'vision' : '']
        .filter(Boolean)
        .join(' · ');
      return {
        id: m.name,
        label: m.name,
        name: prettyModelName(m.name),
        description: facts,
        efforts: effortsFor(m.name, info),
        fileAccess: caps.size ? caps.has('tools') : undefined,
      };
    });
    return [...local, ...(await this.cloudModels())];
  }

  /** The cloud models added to Dilemma: no download, they run on Ollama's servers. */
  private async cloudModels(): Promise<ModelOption[]> {
    const names = this.ollama.settings().cloudModels.filter(isCloudName);
    return Promise.all(
      names.map(async (name): Promise<ModelOption> => {
        // "cloud" stands in for a digest, so the lookup is cached like a download's.
        const info = await this.ollama.modelInfo(name, 'cloud').catch(() => undefined);
        const caps = info?.capabilities ?? new Set<string>();
        const facts = ["runs on Ollama's servers", caps.has('tools') ? 'reads files' : '', caps.has('thinking') ? 'thinks' : ''].filter(Boolean).join(' · ');
        return {
          id: name,
          label: name,
          name: prettyCloudName(name),
          description: facts,
          efforts: info ? effortsFor(name, info) : [],
          fileAccess: caps.size ? caps.has('tools') : undefined,
        };
      }),
    );
  }

  suggested(models: ModelOption[]): { model: string; effort: string } {
    const pick = models.find((m) => m.fileAccess !== false) ?? models[0];
    return { model: pick?.id ?? '', effort: '' };
  }

  async runTurn(_bin: string, req: TurnRequest): Promise<TurnResult> {
    if (!req.model) throw new TurnError('Pick an Ollama model for this invitee.');
    const cloud = isCloudName(req.model);
    const missing = (model: string) =>
      cloud
        ? `Ollama's cloud no longer offers ${model}. Remove it in Models (/models) → Cloud, and pick another model.`
        : `${model} isn't downloaded. Open Models (/models) to download it, or pick another model.`;
    const abort = new AbortController();
    const onAbort = () => abort.abort();
    req.signal.addEventListener('abort', onAbort, { once: true });
    let timedOut = false;
    const timer = setTimeout(() => {
      timedOut = true;
      abort.abort();
    }, req.timeoutMs);
    try {
      const client = await this.ollama.ensureRunning();
      const info = await this.ollama.modelInfo(req.model, cloud ? 'cloud' : undefined);
      if (!info) throw new TurnError(missing(req.model));
      const tools = req.folders.length && info.capabilities.has('tools') ? readOnlyFileTools(req.folders) : [];
      // A cloud model runs with its full context on Ollama's servers; there is nothing to load here.
      const numCtx = cloud ? undefined : contextFor(req.systemPrompt.length + req.prompt.length, tools.length > 0, info.contextLength, this.ollama.settings().contextLength);
      const think = thinkFor(req.effort, req.model, info);
      if (!cloud) {
        const loaded = await client.running().catch(() => [] as string[]);
        if (!loaded.includes(req.model)) req.onActivity?.('loading the model');
      }
      this.log.info(`Ollama turn: model=${req.model} ctx=${numCtx ?? 'cloud'} think=${think ?? 'default'} tools=${tools.length > 0}`);

      const messages: ChatMessage[] = [
        { role: 'system', content: req.systemPrompt },
        { role: 'user', content: req.prompt },
      ];
      let tokens = 0;
      for (let step = 0; ; step++) {
        const offerTools = tools.length > 0 && step < MAX_TOOL_STEPS;
        let text = '';
        let thinking = '';
        const calls: ToolCall[] = [];
        const filter = new ThinkFilter(() => req.onActivity?.('thinking'));
        let first = true;
        await client.chat(
          {
            model: req.model,
            messages,
            tools: offerTools ? tools.map((t) => ({ type: 'function', function: { name: t.name, description: t.description, parameters: t.inputSchema } })) : undefined,
            options: numCtx ? { num_ctx: numCtx } : undefined,
            keep_alive: cloud ? undefined : this.ollama.settings().keepAlive || undefined,
            think,
            format: req.jsonSchema,
          },
          (c) => {
            if (first) {
              first = false;
              req.onActivity?.('thinking');
            }
            const m = c.message;
            if (m?.thinking) thinking += m.thinking;
            if (m?.content) {
              const out = filter.push(m.content);
              if (out) {
                text += out;
                req.onDelta?.(out);
              }
            }
            if (m?.tool_calls?.length) calls.push(...m.tool_calls);
            if (c.done) tokens += (c.prompt_eval_count ?? 0) + (c.eval_count ?? 0);
          },
          abort.signal,
        );
        const rest = filter.flush();
        if (rest) {
          text += rest;
          req.onDelta?.(rest);
        }
        if (!calls.length) {
          if (!text.trim()) {
            throw new TurnError(
              thinking
                ? `${req.model} spent the turn thinking and gave no answer. Retry the turn, or set its effort to none.`
                : `${req.model} finished without an answer. Retry the turn.`,
            );
          }
          return { text: text.trim(), model: req.model, tokens: tokens || undefined };
        }
        // What came before the tool calls was a preamble.
        if (text) req.onReset?.();
        messages.push({ role: 'assistant', content: text, tool_calls: calls });
        for (const call of calls) {
          const tool = tools.find((t) => t.name === call.function.name);
          let out: string;
          if (!tool) out = `There is no tool called ${call.function.name}.`;
          else {
            const input = argsOf(call);
            req.onActivity?.(tool.describe(input));
            out = await tool.run(input).catch((err) => `Error: ${err instanceof Error ? err.message : String(err)}`);
          }
          messages.push({ role: 'tool', content: out, tool_name: call.function.name });
        }
      }
    } catch (err) {
      if (req.signal.aborted) throw new TurnAborted();
      if (timedOut) throw new TurnError(`${req.model} took longer than ${Math.round(req.timeoutMs / 1000)} s and was stopped.`);
      if (err instanceof TurnError) throw err;
      if (err instanceof OllamaError) {
        if (err.status === 404) throw new TurnError(missing(req.model));
        if (/does not support tools/i.test(err.message)) throw new TurnError(`${req.model} can't use tools: ${err.message}`);
        if (cloud && (err.status === 401 || /unauthori[sz]ed|sign ?in/i.test(err.message))) {
          throw new TurnError(`You're signed out of Ollama, so its cloud models can't answer. Open Models (/models) → Cloud and sign in.`, err.message);
        }
        throw new TurnError(`${cloud ? 'Ollama Cloud' : 'Ollama'}: ${err.message}`);
      }
      throw new TurnError(err instanceof Error ? err.message : String(err));
    } finally {
      clearTimeout(timer);
      req.signal.removeEventListener('abort', onAbort);
    }
  }
}
