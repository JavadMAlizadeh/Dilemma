// One meeting turn with an Agent Client Protocol agent (https://agentclientprotocol.com):
// JSON-RPC 2.0, one message per line, over the agent's stdin and stdout.
//
// Dilemma offers the agent no file system or terminal of its own and answers every
// permission request itself: reading and searching are allowed, everything else
// (edits, deletes, commands, fetches) is refused.

import { runProcess, stderrTail, type ProcessIO } from '../process';
import { shorten, TurnAborted, TurnError, type TurnResult } from '../types';

export interface AcpTurn {
  bin: string;
  args: string[];
  cwd: string;
  env: NodeJS.ProcessEnv;
  /** The whole prompt; ACP has no separate system prompt. */
  text: string;
  model: string;
  /** Auth method that uses the CLI's own sign-in; skipped when the agent doesn't offer it. */
  authMethod?: string;
  label: string;
  signInHint: string;
  signal: AbortSignal;
  timeoutMs: number;
  onDelta?(text: string): void;
  onReset?(): void;
  onActivity?(label: string): void;
  log?(message: string): void;
}

/** Tool kinds a meeting allows: they only look at files. */
const ALLOWED_KINDS = new Set(['read', 'search', 'think']);

/** The option to pick for a permission request: allow once for reading, otherwise reject. */
export function permissionChoice(request: any): { outcome: 'selected'; optionId: string } | { outcome: 'cancelled' } {
  const options: any[] = Array.isArray(request?.options) ? request.options : [];
  const kind = request?.toolCall?.kind;
  const allow = ALLOWED_KINDS.has(kind);
  const wanted = allow ? ['allow_once'] : ['reject_once', 'reject_always'];
  const opt = options.find((o) => wanted.includes(o?.kind));
  return opt && typeof opt.optionId === 'string' ? { outcome: 'selected', optionId: opt.optionId } : { outcome: 'cancelled' };
}

export function describeAcpTool(update: any): string {
  const title = typeof update?.title === 'string' ? update.title.trim() : '';
  switch (update?.kind) {
    case 'read':
      return title ? shorten(title.replace(/^read\s+/i, 'reading '), 50) : 'reading a file';
    case 'search':
      return title ? shorten(title, 50) : 'searching';
    case 'think':
      return 'thinking';
    default:
      return title ? shorten(title, 50) : 'using a tool';
  }
}

/** A JSON-RPC error that means "sign in first". */
function isAuthError(err: any): boolean {
  return err?.code === -32000 || /auth|log ?in|sign ?in|credential|unauthori[sz]ed|401/i.test(String(err?.message ?? ''));
}

export async function runAcpTurn(t: AcpTurn): Promise<TurnResult> {
  let io: ProcessIO | undefined;
  let nextId = 1;
  const pending = new Map<number, { resolve(v: any): void; reject(e: any): void }>();
  let sessionId: string | undefined;
  let text = '';
  let sawTool = false;
  let model: string | undefined;
  let failure: Error | undefined;

  const send = (msg: object) => io?.write(JSON.stringify({ jsonrpc: '2.0', ...msg }) + '\n');
  const request = (method: string, params: object): Promise<any> =>
    new Promise((resolve, reject) => {
      const id = nextId++;
      pending.set(id, { resolve, reject });
      send({ id, method, params });
    });

  const onMessage = (o: any) => {
    if (o.id !== undefined && o.method === undefined) {
      // A response to one of ours.
      const p = pending.get(o.id);
      if (!p) return;
      pending.delete(o.id);
      if (o.error) p.reject(o.error);
      else p.resolve(o.result);
      return;
    }
    if (o.method === 'session/update') {
      const u = o.params?.update;
      switch (u?.sessionUpdate) {
        case 'agent_message_chunk':
          if (u.content?.type === 'text' && typeof u.content.text === 'string' && u.content.text) {
            // Text before a tool call was a preamble; the answer comes after the tools.
            if (sawTool && text) {
              text = '';
              t.onReset?.();
            }
            sawTool = false;
            text += u.content.text;
            t.onDelta?.(u.content.text);
          }
          break;
        case 'agent_thought_chunk':
          t.onActivity?.('thinking');
          break;
        case 'tool_call':
          sawTool = true;
          t.onActivity?.(describeAcpTool(u));
          break;
      }
      return;
    }
    if (o.id !== undefined && o.method) {
      // A request from the agent.
      if (o.method === 'session/request_permission') {
        const choice = permissionChoice(o.params);
        if (choice.outcome === 'selected' && !ALLOWED_KINDS.has(o.params?.toolCall?.kind)) {
          t.log?.(`${t.label}: refused ${o.params?.toolCall?.kind ?? 'a tool'} (${shorten(String(o.params?.toolCall?.title ?? ''), 60)})`);
        }
        send({ id: o.id, result: { outcome: choice } });
      } else {
        send({ id: o.id, error: { code: -32601, message: `Dilemma doesn't offer ${o.method}: meetings are read-only.` } });
      }
    }
  };

  const converse = async () => {
    const init = await request('initialize', {
      protocolVersion: 1,
      clientCapabilities: { fs: { readTextFile: false, writeTextFile: false }, terminal: false },
      clientInfo: { name: 'dilemma', title: 'Dilemma', version: '1' },
    });
    const methods: string[] = (Array.isArray(init?.authMethods) ? init.authMethods : []).map((m: any) => m?.id).filter((x: unknown) => typeof x === 'string');
    if (t.authMethod && methods.includes(t.authMethod)) {
      await request('authenticate', { methodId: t.authMethod, _meta: { headless: true } }).catch((err) => {
        throw new TurnError(`${t.label} isn't signed in. ${t.signInHint}`, String(err?.message ?? ''));
      });
    }
    let session: any;
    try {
      session = await request('session/new', { cwd: t.cwd, mcpServers: [] });
    } catch (err: any) {
      if (isAuthError(err)) throw new TurnError(`${t.label} isn't signed in. ${t.signInHint}`, String(err?.message ?? ''));
      throw new TurnError(`${t.label} couldn't start a session: ${err?.message ?? String(err)}`);
    }
    sessionId = session?.sessionId;
    if (!sessionId) throw new TurnError(`${t.label} didn't start a session.`);
    const current = session?.models?.currentModelId;
    if (typeof current === 'string') model = current;
    const available: any[] = Array.isArray(session?.models?.availableModels) ? session.models.availableModels : [];
    if (t.model && current !== t.model && available.some((m) => m?.modelId === t.model)) {
      await request('session/set_model', { sessionId, modelId: t.model }).then(
        () => (model = t.model),
        (err) => t.log?.(`${t.label}: couldn't switch to ${t.model}: ${err?.message ?? String(err)}`),
      );
    }
    t.onActivity?.('thinking');
    const res = await request('session/prompt', { sessionId, prompt: [{ type: 'text', text: t.text }] });
    const stop = res?.stopReason;
    if (stop === 'refusal') throw new TurnError(`${t.label} declined to answer.`);
    if (stop === 'cancelled') throw new TurnAborted();
    if (!text.trim()) throw new TurnError(stop === 'max_tokens' ? `${t.label} ran out of room before answering.` : `${t.label} finished without an answer. Retry the turn.`);
  };

  const res = await runProcess({
    bin: t.bin,
    args: t.args,
    cwd: t.cwd,
    env: t.env,
    signal: t.signal,
    timeoutMs: t.timeoutMs,
    interactive: (x) => {
      io = x;
      converse().then(
        () => {
          x.end();
          // An agent that keeps running after its stdin closes is ended.
          setTimeout(() => x.kill(), 3000).unref?.();
        },
        (err) => {
          failure = err instanceof TurnError || err instanceof TurnAborted ? err : new TurnError(err?.message ?? String(err));
          if (sessionId) send({ method: 'session/cancel', params: { sessionId } });
          x.kill();
        },
      );
    },
    onLine: (line) => {
      let o: any;
      try {
        o = JSON.parse(line);
      } catch {
        return;
      }
      if (o && typeof o === 'object') onMessage(o);
    },
  });
  for (const p of pending.values()) p.reject(new Error('The agent exited.'));
  pending.clear();

  if (res.aborted) throw new TurnAborted();
  if (res.timedOut) throw new TurnError(`${t.label} took longer than ${Math.round(t.timeoutMs / 1000)} s and was stopped.`);
  if (failure) throw failure;
  if (!text.trim()) {
    const tail = stderrTail(res.stderr);
    const auth = /log ?in|sign ?in|auth|unauthori[sz]ed|401/i.test(tail);
    throw new TurnError(auth ? `${t.label} isn't signed in. ${t.signInHint}` : tail || `${t.label} exited with code ${res.code} without an answer.`, tail);
  }
  return { text: text.trim(), model: model || t.model || undefined };
}
