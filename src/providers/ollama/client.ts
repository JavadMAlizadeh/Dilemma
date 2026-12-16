// A small client for the Ollama server's HTTP API (https://github.com/ollama/ollama/blob/main/docs/api.md).

export interface OllamaTag {
  name: string;
  model?: string;
  size: number;
  digest: string;
  details?: {
    family?: string;
    families?: string[] | null;
    parameter_size?: string;
    quantization_level?: string;
    format?: string;
  };
}

export interface OllamaShow {
  capabilities?: string[];
  model_info?: Record<string, unknown>;
  details?: OllamaTag['details'];
}

export interface ToolCall {
  function: { name: string; arguments: Record<string, unknown> | string };
}

export interface ChatMessage {
  role: 'system' | 'user' | 'assistant' | 'tool';
  content: string;
  thinking?: string;
  tool_calls?: ToolCall[];
  tool_name?: string;
}

export interface ChatTool {
  type: 'function';
  function: { name: string; description: string; parameters: object };
}

export interface ChatRequest {
  model: string;
  messages: ChatMessage[];
  tools?: ChatTool[];
  options?: { num_ctx?: number };
  keep_alive?: string;
  think?: boolean | 'low' | 'medium' | 'high';
  /** "json", or a JSON Schema the answer must match. */
  format?: 'json' | object;
}

export interface ChatChunk {
  model?: string;
  message?: ChatMessage;
  done?: boolean;
  done_reason?: string;
  prompt_eval_count?: number;
  eval_count?: number;
  error?: string;
}

export interface PullProgress {
  status?: string;
  digest?: string;
  total?: number;
  completed?: number;
  error?: string;
}

export class OllamaError extends Error {
  constructor(
    message: string,
    readonly status?: number,
  ) {
    super(message);
    this.name = 'OllamaError';
  }
}

/** The server's address: the setting, else OLLAMA_HOST, else Ollama's default. */
export function ollamaUrl(setting: string, env: NodeJS.ProcessEnv = process.env): string {
  let raw = setting.trim() || (env.OLLAMA_HOST ?? '').trim() || '127.0.0.1:11434';
  if (!/^https?:\/\//i.test(raw)) raw = `http://${raw}`;
  try {
    const u = new URL(raw);
    // A server that listens everywhere is reached on this computer.
    if (u.hostname === '0.0.0.0' || u.hostname === '::' || u.hostname === '[::]') u.hostname = '127.0.0.1';
    if (!u.port && u.protocol === 'http:' && !/:\d+$/.test(raw)) u.port = '11434';
    return u.toString().replace(/\/+$/, '');
  } catch {
    return 'http://127.0.0.1:11434';
  }
}

export function isLocalUrl(url: string): boolean {
  try {
    const h = new URL(url).hostname;
    return h === 'localhost' || h === '127.0.0.1' || h === '::1' || h === '[::1]';
  } catch {
    return false;
  }
}

/** Reads a stream of JSON lines. */
export async function* jsonLines(body: ReadableStream<Uint8Array>): AsyncGenerator<unknown> {
  const decoder = new TextDecoder();
  let buf = '';
  for await (const chunk of body as unknown as AsyncIterable<Uint8Array>) {
    buf += decoder.decode(chunk, { stream: true });
    let nl: number;
    while ((nl = buf.indexOf('\n')) >= 0) {
      const line = buf.slice(0, nl).trim();
      buf = buf.slice(nl + 1);
      if (line) yield JSON.parse(line);
    }
  }
  buf += decoder.decode();
  if (buf.trim()) yield JSON.parse(buf.trim());
}

export class OllamaClient {
  constructor(readonly baseUrl: string) {}

  private async request(path: string, init: RequestInit & { timeoutMs?: number } = {}): Promise<Response> {
    const signals = [init.signal, init.timeoutMs ? AbortSignal.timeout(init.timeoutMs) : undefined].filter((s): s is AbortSignal => !!s);
    let res: Response;
    try {
      res = await fetch(this.baseUrl + path, {
        ...init,
        headers: init.body ? { 'Content-Type': 'application/json' } : undefined,
        signal: signals.length > 1 ? AbortSignal.any(signals) : signals[0],
      });
    } catch (err) {
      if (init.signal?.aborted) throw err;
      const cause = (err as { cause?: { code?: string } })?.cause?.code;
      throw new OllamaError(
        cause === 'ECONNREFUSED' ? `Ollama isn't running at ${this.baseUrl}.` : `Couldn't reach Ollama at ${this.baseUrl}: ${err instanceof Error ? err.message : String(err)}`,
      );
    }
    if (!res.ok) {
      let message = `Ollama answered ${res.status} ${res.statusText}`;
      try {
        const body = (await res.json()) as { error?: string };
        if (body?.error) message = body.error;
      } catch {
        /* not JSON */
      }
      throw new OllamaError(message, res.status);
    }
    return res;
  }

  private async json<T>(path: string, init: RequestInit & { timeoutMs?: number } = {}): Promise<T> {
    return (await (await this.request(path, init)).json()) as T;
  }

  /** The server's version, or undefined when it doesn't answer. */
  async version(timeoutMs = 2000): Promise<string | undefined> {
    try {
      return (await this.json<{ version?: string }>('/api/version', { timeoutMs })).version ?? '';
    } catch {
      return undefined;
    }
  }

  async tags(): Promise<OllamaTag[]> {
    return (await this.json<{ models?: OllamaTag[] }>('/api/tags', { timeoutMs: 10_000 })).models ?? [];
  }

  async show(model: string): Promise<OllamaShow> {
    return this.json<OllamaShow>('/api/show', { method: 'POST', body: JSON.stringify({ model }), timeoutMs: 15_000 });
  }

  /**
   * Whether this Ollama is signed in to ollama.com. Signed in: only the plan is kept,
   * never the account's name or email. Signed out: Ollama's link to the sign-in page.
   */
  async account(): Promise<{ signedIn: true; plan?: string } | { signedIn: false; signinUrl?: string }> {
    let res: Response;
    try {
      res = await fetch(this.baseUrl + '/api/me', { method: 'POST', signal: AbortSignal.timeout(8000) });
    } catch (err) {
      throw new OllamaError(`Couldn't reach Ollama at ${this.baseUrl}: ${err instanceof Error ? err.message : String(err)}`);
    }
    const body = (await res.json().catch(() => ({}))) as { id?: string; plan?: string; signin_url?: string };
    if (res.ok && body?.id) return { signedIn: true, plan: typeof body.plan === 'string' && body.plan ? body.plan : undefined };
    if (res.status >= 500) throw new OllamaError(`Ollama answered ${res.status} ${res.statusText}`, res.status);
    const url = typeof body?.signin_url === 'string' && body.signin_url.startsWith('https://') ? body.signin_url : undefined;
    return { signedIn: false, signinUrl: url };
  }

  /** Models loaded in memory right now. */
  async running(): Promise<string[]> {
    const res = await this.json<{ models?: { name: string; model?: string }[] }>('/api/ps', { timeoutMs: 5000 });
    return (res.models ?? []).flatMap((m) => [m.name, m.model ?? '']).filter(Boolean);
  }

  async delete(model: string): Promise<void> {
    await this.request('/api/delete', { method: 'DELETE', body: JSON.stringify({ model }), timeoutMs: 30_000 });
  }

  /** Downloads a model, reporting progress, until Ollama says it is done. */
  async pull(model: string, onProgress: (p: PullProgress) => void, signal: AbortSignal): Promise<void> {
    const res = await this.request('/api/pull', { method: 'POST', body: JSON.stringify({ model, stream: true }), signal });
    if (!res.body) throw new OllamaError('Ollama sent no progress.');
    let success = false;
    for await (const line of jsonLines(res.body)) {
      const p = line as PullProgress;
      if (p.error) throw new OllamaError(p.error);
      if (p.status === 'success') success = true;
      onProgress(p);
    }
    if (!success) throw new OllamaError('The download stopped before it finished.');
  }

  /** One chat request, streamed. */
  async chat(req: ChatRequest, onChunk: (c: ChatChunk) => void, signal: AbortSignal): Promise<void> {
    const res = await this.request('/api/chat', { method: 'POST', body: JSON.stringify({ ...req, stream: true }), signal });
    if (!res.body) throw new OllamaError('Ollama sent no answer.');
    for await (const line of jsonLines(res.body)) {
      const c = line as ChatChunk;
      if (c.error) throw new OllamaError(c.error);
      onChunk(c);
    }
  }
}

/** The model's context window, from /api/show ("qwen3.context_length": 40960). */
export function contextLengthOf(show: OllamaShow): number | undefined {
  for (const [k, v] of Object.entries(show.model_info ?? {})) {
    if (k.endsWith('.context_length') && typeof v === 'number' && v > 0) return v;
  }
  return undefined;
}
