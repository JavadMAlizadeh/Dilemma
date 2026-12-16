import * as vscode from 'vscode';
import { CUSTOM_PROVIDER_COLORS } from '../shared/presets';
import type { CustomProviderConfig, ModelOption } from '../shared/types';
import { singlePrompt } from './command';
import { readOnlyFileTools } from './fileTools';
import {
  TurnAborted,
  TurnError,
  type Logger,
  type ProviderAdapter,
  type ProviderDetection,
  type ProviderMeta,
  type TurnRequest,
  type TurnResult,
} from './types';

/** Tool round-trips before the model has to answer. */
const MAX_TOOL_STEPS = 8;

const VENDOR_NAMES: Record<string, string> = { copilot: 'GitHub Copilot' };

export function vendorLabel(vendor: string): string {
  return VENDOR_NAMES[vendor] ?? vendor.charAt(0).toUpperCase() + vendor.slice(1);
}

/** Chat models other extensions offer through VS Code (GitHub Copilot, Ollama...), grouped by vendor. */
export async function languageModelVendors(): Promise<Map<string, vscode.LanguageModelChat[]>> {
  const byVendor = new Map<string, vscode.LanguageModelChat[]>();
  if (!vscode.lm?.selectChatModels) return byVendor;
  for (const m of await vscode.lm.selectChatModels()) {
    const list = byVendor.get(m.vendor) ?? [];
    list.push(m);
    byVendor.set(m.vendor, list);
  }
  return byVendor;
}

/** A provider made of the chat models one vendor offers through VS Code's language model API. */
export class VsCodeLmAdapter implements ProviderAdapter {
  readonly efforts: string[] = [];
  readonly meta: ProviderMeta;

  constructor(
    private readonly cfg: CustomProviderConfig,
    index: number,
    private readonly log: Logger,
  ) {
    const brand = cfg.vendor === 'copilot' ? 'Copilot' : cfg.label;
    this.meta = {
      label: cfg.label,
      vendor: 'VS Code language models',
      brand,
      color: cfg.color || CUSTOM_PROVIDER_COLORS[index % CUSTOM_PROVIDER_COLORS.length],
      kind: 'vscode',
      fileAccess: true,
    };
  }

  get id(): string {
    return this.cfg.id;
  }

  private async chatModels(): Promise<vscode.LanguageModelChat[]> {
    if (!vscode.lm?.selectChatModels || !this.cfg.vendor) return [];
    return vscode.lm.selectChatModels({ vendor: this.cfg.vendor });
  }

  async detect(): Promise<ProviderDetection> {
    const models = await this.chatModels();
    if (!models.length) {
      return {
        available: false,
        error: `VS Code offers no ${this.cfg.label} models right now. Sign in to ${this.cfg.label} in VS Code, then press Re-check.`,
      };
    }
    return { available: true, version: `${models.length} model${models.length === 1 ? '' : 's'}` };
  }

  async listModels(): Promise<ModelOption[]> {
    const seen = new Set<string>();
    const out: ModelOption[] = [];
    for (const m of await this.chatModels()) {
      if (seen.has(m.id)) continue;
      seen.add(m.id);
      out.push({ id: m.id, label: m.name, name: m.name, description: `${m.family} · up to ${m.maxInputTokens.toLocaleString()} input tokens` });
    }
    return out;
  }

  suggested(models: ModelOption[]): { model: string; effort: string } {
    return { model: models[0]?.id ?? '', effort: '' };
  }

  async runTurn(_bin: string, req: TurnRequest): Promise<TurnResult> {
    const models = await this.chatModels();
    const model = models.find((m) => m.id === req.model) ?? (req.model ? undefined : models[0]);
    if (!model) throw new TurnError(`${this.cfg.label} no longer offers the model ${req.model || '(default)'}.`);

    const cts = new vscode.CancellationTokenSource();
    const onAbort = () => cts.cancel();
    req.signal.addEventListener('abort', onAbort, { once: true });
    let timedOut = false;
    const timer = setTimeout(() => {
      timedOut = true;
      cts.cancel();
    }, req.timeoutMs);

    const tools = req.folders.length ? readOnlyFileTools(req.folders) : [];
    const messages = [vscode.LanguageModelChatMessage.User(singlePrompt(req.systemPrompt, req.prompt))];
    this.log.info(`${this.cfg.label} turn: model=${model.id} folders=${req.folders.length}`);
    try {
      for (let step = 0; ; step++) {
        const offerTools = tools.length > 0 && step < MAX_TOOL_STEPS;
        const res = await model.sendRequest(
          messages,
          {
            justification: 'Dilemma uses this model for an invitee in a meeting you started.',
            tools: offerTools ? tools.map((t) => ({ name: t.name, description: t.description, inputSchema: t.inputSchema })) : undefined,
          },
          cts.token,
        );
        let text = '';
        const calls: vscode.LanguageModelToolCallPart[] = [];
        for await (const part of res.stream) {
          if (part instanceof vscode.LanguageModelTextPart) {
            text += part.value;
            req.onDelta?.(part.value);
          } else if (part instanceof vscode.LanguageModelToolCallPart) {
            calls.push(part);
          }
        }
        if (!calls.length) {
          if (!text.trim()) throw new TurnError(`${this.cfg.label} finished without an answer. Retry the turn.`);
          return { text, model: model.name };
        }
        // What came before the tool calls was a preamble.
        if (text) req.onReset?.();
        messages.push(
          vscode.LanguageModelChatMessage.Assistant([...(text ? [new vscode.LanguageModelTextPart(text)] : []), ...calls]),
        );
        const results: vscode.LanguageModelToolResultPart[] = [];
        for (const call of calls) {
          const tool = tools.find((t) => t.name === call.name);
          let out: string;
          if (!tool) out = `There is no tool called ${call.name}.`;
          else {
            req.onActivity?.(tool.describe(call.input));
            out = await tool.run(call.input).catch((err) => `Error: ${err instanceof Error ? err.message : String(err)}`);
          }
          results.push(new vscode.LanguageModelToolResultPart(call.callId, [new vscode.LanguageModelTextPart(out)]));
        }
        messages.push(vscode.LanguageModelChatMessage.User(results));
      }
    } catch (err) {
      if (req.signal.aborted) throw new TurnAborted();
      if (timedOut) throw new TurnError(`${this.cfg.label} took longer than ${Math.round(req.timeoutMs / 1000)} s and was stopped.`);
      if (err instanceof TurnError) throw err;
      if (err instanceof vscode.LanguageModelError) {
        if (err.code === vscode.LanguageModelError.NoPermissions.name) {
          throw new TurnError(`VS Code didn't let Dilemma use ${this.cfg.label}'s models. Allow it when VS Code asks, then retry the turn.`);
        }
        if (err.code === vscode.LanguageModelError.Blocked.name) {
          throw new TurnError(`${this.cfg.label} refused the request (quota or rate limit): ${err.message}`);
        }
      }
      throw new TurnError(err instanceof Error ? err.message : String(err));
    } finally {
      clearTimeout(timer);
      req.signal.removeEventListener('abort', onAbort);
      cts.dispose();
    }
  }
}
