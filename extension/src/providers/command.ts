import * as fs from 'node:fs';
import * as path from 'node:path';
import { CUSTOM_PROVIDER_COLORS } from '../shared/presets';
import type { CustomProviderConfig, ModelOption } from '../shared/types';
import { expandHome, which } from './binaries';
import { readVersion, runProcess, stderrTail } from './process';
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

/** Splits a command line into words, honouring single and double quotes. */
export function splitCommand(line: string): string[] {
  const words: string[] = [];
  let cur = '';
  let quote: '"' | "'" | null = null;
  let has = false;
  for (let i = 0; i < line.length; i++) {
    const c = line[i];
    if (quote) {
      if (c === quote) quote = null;
      else if (c === '\\' && quote === '"' && i + 1 < line.length) cur += line[++i];
      else cur += c;
    } else if (c === '"' || c === "'") {
      quote = c;
      has = true;
    } else if (/\s/.test(c)) {
      if (has || cur) words.push(cur);
      cur = '';
      has = false;
    } else if (c === '\\' && i + 1 < line.length) {
      cur += line[++i];
      has = true;
    } else {
      cur += c;
      has = true;
    }
  }
  if (quote) throw new Error('The command has an unclosed quote.');
  if (has || cur) words.push(cur);
  return words;
}

/**
 * The arguments for one turn. {model} becomes the model id; when there is none,
 * the {model} word goes, and so does the option before it ("--model {model}").
 * {prompt} becomes the whole prompt; without it the prompt goes to stdin.
 */
export function buildArgs(words: string[], model: string, prompt: string): { args: string[]; stdin: string | undefined } {
  const args: string[] = [];
  let usedPrompt = false;
  for (const w of words) {
    if (w.includes('{model}') && !model) {
      if (w === '{model}' && args.length && args[args.length - 1].startsWith('-')) args.pop();
      continue;
    }
    if (w.includes('{prompt}')) usedPrompt = true;
    args.push(w.split('{model}').join(model).split('{prompt}').join(prompt));
  }
  return { args, stdin: usedPrompt ? undefined : prompt };
}

const ANSI = /\x1b\[[0-9;?]*[ -/]*[@-~]|\x1b\][^\x07]*\x07/g;

/** The system prompt and the turn prompt as one text, for tools that take a single prompt. */
export function singlePrompt(system: string, prompt: string): string {
  return `${system}\n\n---\n\n${prompt}`;
}

/** Any command-line tool that takes a prompt and prints an answer (Ollama, Copilot CLI, Gemini CLI...). */
export class CommandAdapter implements ProviderAdapter {
  readonly efforts: string[] = [];
  readonly meta: ProviderMeta;

  constructor(
    private readonly cfg: CustomProviderConfig,
    index: number,
    private readonly log: Logger,
  ) {
    this.meta = {
      label: cfg.label,
      vendor: 'Command line',
      brand: cfg.label,
      color: cfg.color || CUSTOM_PROVIDER_COLORS[index % CUSTOM_PROVIDER_COLORS.length],
      kind: 'command',
      // The tool runs in the first folder and is told about the others; whether it reads them is up to the tool.
      fileAccess: false,
    };
  }

  get id(): string {
    return this.cfg.id;
  }

  private words(): string[] {
    return splitCommand(this.cfg.command ?? '');
  }

  private resolve(bin: string): string | undefined {
    if (!bin) return undefined;
    const p = expandHome(bin);
    if (path.isAbsolute(p) || p.includes('/') || p.includes('\\')) {
      try {
        return fs.statSync(p).isFile() ? path.resolve(p) : undefined;
      } catch {
        return undefined;
      }
    }
    return which(p);
  }

  async detect(): Promise<ProviderDetection> {
    let words: string[];
    try {
      words = this.words();
    } catch (err) {
      return { available: false, error: err instanceof Error ? err.message : String(err) };
    }
    if (!words.length) return { available: false, error: 'No command is set up for it.' };
    const bin = this.resolve(words[0]);
    if (!bin) return { available: false, error: `${words[0]} was not found.` };
    const v = await readVersion(bin);
    return { available: true, binaryPath: bin, version: v.version };
  }

  async listModels(): Promise<ModelOption[]> {
    const ids = (this.cfg.models ?? []).map((m) => m.trim()).filter(Boolean);
    const takesModel = (this.cfg.command ?? '').includes('{model}');
    const def: ModelOption = { id: '', label: 'Default', description: "The tool's own default model" };
    return [...(takesModel || !ids.length ? [def] : []), ...ids.map((id) => ({ id, label: id }))];
  }

  suggested(models: ModelOption[]): { model: string; effort: string } {
    return { model: models.find((m) => m.id)?.id ?? '', effort: '' };
  }

  async runTurn(bin: string, req: TurnRequest): Promise<TurnResult> {
    const words = this.words();
    const prompt = singlePrompt(req.systemPrompt, req.prompt);
    const { args, stdin } = buildArgs(words.slice(1), req.model, prompt);
    this.log.info(`${this.cfg.label} turn: ${path.basename(bin)} model=${req.model || 'default'} cwd=${req.cwd}`);
    let streamed = '';
    const res = await runProcess({
      bin,
      args,
      cwd: req.cwd,
      stdin,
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
    if (res.timedOut) throw new TurnError(`${this.cfg.label} took longer than ${Math.round(req.timeoutMs / 1000)} s and was stopped.`);
    const text = (res.stdout.replace(ANSI, '') || streamed).trim();
    if (res.code !== 0 && !text) {
      const tail = stderrTail(res.stderr);
      throw new TurnError(tail || `${this.cfg.label} exited with code ${res.code}.`, tail);
    }
    if (!text) throw new TurnError(`${this.cfg.label} printed no answer.`, stderrTail(res.stderr));
    return { text, model: req.model || undefined };
  }
}
