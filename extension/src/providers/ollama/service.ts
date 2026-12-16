// Ollama on this computer: finding it, starting its server, the models it has, and downloads.

import { spawn, type ChildProcess } from 'node:child_process';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { isCloudName, prettyModelName } from '../../shared/models';
import type { LocalModel, ModelDownload, OllamaStatus } from '../../shared/types';
import { expandHome, which } from '../binaries';
import { childEnv } from '../process';
import type { Logger } from '../types';
import { contextLengthOf, isLocalUrl, OllamaClient, OllamaError, ollamaUrl, type OllamaShow } from './client';

export interface OllamaSettings {
  /** dilemma.ollama.url; empty for OLLAMA_HOST or the default. */
  url: string;
  /** dilemma.ollama.path; empty to look on PATH and in the usual places. */
  path: string;
  /** Context window for meeting turns; 0 picks one per turn. */
  contextLength: number;
  /** How long a model stays loaded after a turn, e.g. "10m". */
  keepAlive: string;
  /** Cloud models added to Dilemma, by their local name ("kimi-k3:cloud"). */
  cloudModels: string[];
}

/** What Dilemma needs to know about one model to run turns on it. */
export interface ModelInfo {
  capabilities: Set<string>;
  contextLength?: number;
  family?: string;
}

function isFile(p: string): boolean {
  try {
    return fs.statSync(p).isFile();
  } catch {
    return false;
  }
}

/** Where the Ollama installers put the program. */
function knownLocations(): string[] {
  const home = os.homedir();
  if (process.platform === 'darwin') {
    return ['/Applications/Ollama.app/Contents/Resources/ollama', path.join(home, 'Applications/Ollama.app/Contents/Resources/ollama'), '/opt/homebrew/bin/ollama', '/usr/local/bin/ollama'];
  }
  if (process.platform === 'win32') {
    const local = process.env.LOCALAPPDATA ?? path.join(home, 'AppData', 'Local');
    return [path.join(local, 'Programs', 'Ollama', 'ollama.exe')];
  }
  return ['/usr/local/bin/ollama', '/usr/bin/ollama', path.join(home, '.local/bin/ollama')];
}

export class OllamaService {
  private child?: ChildProcess;
  private starting?: Promise<OllamaClient>;
  private startError?: string;
  private readonly infos = new Map<string, ModelInfo>();
  private readonly downloads = new Map<string, ModelDownload & { abort: AbortController; layers: Map<string, { total: number; completed: number }> }>();
  private readonly listeners = new Set<(what: 'downloads' | 'models') => void>();
  private emitTimer?: NodeJS.Timeout;

  constructor(
    readonly settings: () => OllamaSettings,
    private readonly log: Logger,
  ) {}

  get url(): string {
    return ollamaUrl(this.settings().url);
  }

  client(): OllamaClient {
    return new OllamaClient(this.url);
  }

  /** The ollama program, if it is installed. */
  binary(): string | undefined {
    const configured = this.settings().path.trim();
    if (configured) {
      const p = path.resolve(expandHome(configured));
      return isFile(p) ? p : undefined;
    }
    return which('ollama') ?? knownLocations().find(isFile);
  }

  async status(): Promise<OllamaStatus> {
    const url = this.url;
    const version = await this.client().version();
    return {
      installed: version !== undefined || !!this.binary(),
      running: version !== undefined,
      version: version || undefined,
      url,
      local: isLocalUrl(url),
      error: version === undefined ? this.startError : undefined,
    };
  }

  /** A client for a server that answers: starts Ollama when it is installed here but not running. */
  ensureRunning(): Promise<OllamaClient> {
    this.starting ??= this.start().finally(() => (this.starting = undefined));
    return this.starting;
  }

  private async start(): Promise<OllamaClient> {
    const client = this.client();
    if ((await client.version()) !== undefined) {
      this.startError = undefined;
      return client;
    }
    const url = this.url;
    if (!isLocalUrl(url)) throw new OllamaError(`Ollama isn't answering at ${url}.`);
    const bin = this.binary();
    if (!bin) throw new OllamaError("Ollama isn't installed. Open Models (/models) to install it.");
    this.log.info(`Starting the Ollama server: ${bin} serve`);
    const host = new URL(url).host;
    const child = spawn(bin, ['serve'], {
      env: { ...childEnv(), OLLAMA_HOST: host },
      stdio: ['ignore', 'ignore', 'pipe'],
      windowsHide: true,
    });
    this.child = child;
    let stderr = '';
    let exited: number | null | undefined;
    child.stderr?.on('data', (d: Buffer) => (stderr = (stderr + d.toString()).slice(-4000)));
    child.on('exit', (code) => {
      exited = code;
      if (this.child === child) this.child = undefined;
    });
    child.on('error', (err) => {
      exited = -1;
      stderr += err.message;
    });
    for (let i = 0; i < 60; i++) {
      await new Promise((r) => setTimeout(r, 250));
      if ((await client.version(1000)) !== undefined) {
        this.startError = undefined;
        this.log.info('The Ollama server is running.');
        return client;
      }
      if (exited !== undefined) break;
    }
    const tail = stderr.trim().split('\n').slice(-3).join(' ').trim();
    this.startError = `Ollama didn't start${tail ? `: ${tail}` : '.'}`;
    if (exited === undefined) child.kill();
    this.log.warn(this.startError);
    throw new OllamaError(this.startError);
  }

  /** What one model can do and how much context it takes, from Ollama (cached per download). */
  async modelInfo(name: string, digest?: string): Promise<ModelInfo | undefined> {
    const key = `${name}@${digest ?? ''}`;
    const cached = this.infos.get(key);
    if (cached) return cached;
    let show: OllamaShow;
    try {
      show = await this.client().show(name);
    } catch (err) {
      if (err instanceof OllamaError && err.status === 404) return undefined;
      throw err;
    }
    const info: ModelInfo = {
      capabilities: new Set(show.capabilities ?? ['completion']),
      contextLength: contextLengthOf(show),
      family: show.details?.family,
    };
    if (digest) this.infos.set(key, info);
    return info;
  }

  /** Signed in to ollama.com, with the plan or the sign-in link; undefined when Ollama doesn't answer. */
  async cloudAccount(): Promise<Awaited<ReturnType<OllamaClient['account']>> | undefined> {
    try {
      return await this.client().account();
    } catch {
      return undefined;
    }
  }

  /** The models Ollama has on disk, chat models first. Cloud models (run by ollama.com) are left out. */
  async installed(): Promise<LocalModel[]> {
    const client = this.client();
    const tags = (await client.tags()).filter((t) => !isCloudName(t.name));
    const out = await Promise.all(
      tags.map(async (t): Promise<LocalModel> => {
        const info = await this.modelInfo(t.name, t.digest).catch(() => undefined);
        return {
          name: t.name,
          label: prettyModelName(t.name),
          sizeBytes: t.size,
          parameterSize: t.details?.parameter_size || undefined,
          quantization: t.details?.quantization_level || undefined,
          capabilities: info ? [...info.capabilities] : [],
          contextLength: info?.contextLength,
        };
      }),
    );
    return out.sort((a, b) => Number(isChat(b)) - Number(isChat(a)) || a.name.localeCompare(b.name));
  }

  downloadList(): ModelDownload[] {
    return [...this.downloads.values()].map(({ name, status, completed, total, error }) => ({ name, status, completed, total, error }));
  }

  onChange(fn: (what: 'downloads' | 'models') => void): () => void {
    this.listeners.add(fn);
    return () => this.listeners.delete(fn);
  }

  private emit(what: 'downloads' | 'models', now = false): void {
    if (what === 'downloads' && !now) {
      // Progress comes many times a second; four updates a second is plenty.
      this.emitTimer ??= setTimeout(() => {
        this.emitTimer = undefined;
        for (const fn of this.listeners) fn('downloads');
      }, 250);
      return;
    }
    for (const fn of this.listeners) fn(what);
  }

  /** Starts downloading a model; progress and the outcome come through onChange. */
  pull(name: string): void {
    const existing = this.downloads.get(name);
    if (existing && !existing.error) return;
    const d: ModelDownload & { abort: AbortController; layers: Map<string, { total: number; completed: number }> } = {
      name,
      status: 'starting',
      completed: 0,
      total: 0,
      abort: new AbortController(),
      layers: new Map(),
    };
    this.downloads.set(name, d);
    this.emit('downloads', true);
    void (async () => {
      try {
        const client = await this.ensureRunning();
        this.log.info(`Downloading ${name} with Ollama.`);
        await client.pull(
          name,
          (p) => {
            if (p.status) d.status = p.status;
            if (p.digest && p.total) {
              d.layers.set(p.digest, { total: p.total, completed: p.completed ?? 0 });
              let total = 0;
              let completed = 0;
              for (const l of d.layers.values()) {
                total += l.total;
                completed += l.completed;
              }
              d.total = total;
              d.completed = completed;
            }
            this.emit('downloads');
          },
          d.abort.signal,
        );
        this.log.info(`Downloaded ${name}.`);
        this.downloads.delete(name);
        this.emit('downloads', true);
        this.emit('models', true);
      } catch (err) {
        if (d.abort.signal.aborted) {
          this.downloads.delete(name);
          this.log.info(`Stopped downloading ${name}.`);
        } else {
          d.error = friendlyPullError(name, err instanceof Error ? err.message : String(err));
          this.log.warn(`Downloading ${name} failed: ${d.error}`);
        }
        this.emit('downloads', true);
      }
    })();
  }

  /** Stops a download, or forgets a failed one. Ollama keeps what it has, so a new download resumes. */
  cancel(name: string): void {
    const d = this.downloads.get(name);
    if (!d) return;
    if (d.error) {
      this.downloads.delete(name);
      this.emit('downloads', true);
    } else d.abort.abort();
  }

  async remove(name: string): Promise<void> {
    await (await this.ensureRunning()).delete(name);
    for (const k of this.infos.keys()) if (k.startsWith(`${name}@`)) this.infos.delete(k);
    this.log.info(`Deleted ${name}.`);
    this.emit('models', true);
  }

  /** Stops downloads, and the server if Dilemma started it. */
  dispose(): void {
    for (const d of this.downloads.values()) d.abort.abort();
    if (this.emitTimer) clearTimeout(this.emitTimer);
    this.child?.kill();
    this.child = undefined;
  }
}

/** A model you can hold a meeting with (not an embedding model). */
export function isChat(m: Pick<LocalModel, 'capabilities'>): boolean {
  return !m.capabilities.length || m.capabilities.includes('completion');
}

export function friendlyPullError(name: string, message: string): string {
  // Registry errors come wrapped: 'pull model manifest: 400: {"error":"…"}'.
  const inner = /\{"error":\s*"((?:[^"\\]|\\.)*)"\}/.exec(message)?.[1];
  if (inner) {
    try {
      message = JSON.parse(`"${inner}"`);
    } catch {
      message = inner;
    }
  }
  if (/sharded GGUF/i.test(message)) return 'This quantization is split into several files, which Ollama can’t download. Pick a single-file one.';
  if (/file does not exist|not found|manifest unknown/i.test(message)) {
    return name.startsWith('hf.co/')
      ? `Hugging Face has no GGUF file that matches ${name}. Pick a quantization from the list.`
      : `Ollama's library has no model called ${name}.`;
  }
  if (/401|403|unauthori[sz]ed|gated|access/i.test(message) && name.startsWith('hf.co/')) {
    return `${message}. This repository is gated or private: accept its terms on Hugging Face, and add your Ollama key (the text of ~/.ollama/id_ed25519.pub) at huggingface.co/settings/keys.`;
  }
  if (/no space left/i.test(message)) return 'The disk is full.';
  return message;
}
