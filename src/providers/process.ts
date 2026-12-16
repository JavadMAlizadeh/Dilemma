import { spawn, type ChildProcess } from 'node:child_process';
import * as os from 'node:os';
import * as path from 'node:path';

/** PATH with the usual install locations appended: VS Code launched from the Dock often has a minimal PATH. */
export function augmentedPath(): string {
  const home = os.homedir();
  const extra =
    process.platform === 'win32'
      ? [path.join(home, '.gemini', 'bin'), path.join(home, 'AppData', 'Roaming', 'npm'), path.join(home, '.local', 'bin')]
      : [
          '/opt/homebrew/bin',
          '/usr/local/bin',
          '/usr/bin',
          '/bin',
          '/usr/sbin',
          '/sbin',
          path.join(home, '.local', 'bin'),
          path.join(home, '.gemini', 'bin'),
          path.join(home, '.claude', 'local'),
          path.join(home, '.npm-global', 'bin'),
          path.join(home, '.bun', 'bin'),
          path.join(home, '.volta', 'bin'),
        ];
  const parts = (process.env.PATH ?? '').split(path.delimiter).filter(Boolean);
  for (const dir of extra) if (!parts.includes(dir)) parts.push(dir);
  return parts.join(path.delimiter);
}

/** Variables that mark a process as running inside another Claude Code session. */
const NESTED_SESSION_VAR =
  /^(CLAUDECODE|CLAUDE_PID|CLAUDE_EFFORT|CLAUDE_AGENT_SDK_VERSION|CLAUDE_CODE_(ENTRYPOINT|SSE_PORT|EXECPATH|SESSION_\w+|CHILD_\w+|MESSAGING_\w+))$/;

/** Environment for a provider CLI, without the variables named in `drop`. */
export function childEnv(drop: string[] = []): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = { ...process.env, PATH: augmentedPath() };
  // The extension host runs Electron as Node; children that start Electron apps must not inherit that.
  delete env.ELECTRON_RUN_AS_NODE;
  // A meeting turn is never a nested Claude Code session, whatever launched VS Code.
  for (const key of Object.keys(env)) if (NESTED_SESSION_VAR.test(key)) delete env[key];
  for (const key of drop) delete env[key];
  return env;
}

export interface RunOptions {
  bin: string;
  args: string[];
  cwd: string;
  /** Written to stdin, which is then closed. */
  stdin?: string;
  /** Defaults to childEnv(). */
  env?: NodeJS.ProcessEnv;
  signal?: AbortSignal;
  timeoutMs?: number;
  /** Called for every non-empty stdout line. When absent, stdout is collected into the result. */
  onLine?: (line: string) => void;
  /** Called with stdout as it arrives (stdout is still collected unless onLine is set). */
  onData?: (chunk: string) => void;
  /**
   * For a conversation over stdin (a JSON-RPC agent): stdin stays open and this gets
   * a way to write to it, close it, and end the process. `stdin` is ignored.
   */
  interactive?: (io: ProcessIO) => void;
}

export interface ProcessIO {
  write(text: string): void;
  /** Closes stdin; the process is expected to exit. */
  end(): void;
  /** Ends the process (and what it started). */
  kill(): void;
}

export interface RunResult {
  code: number | null;
  stdout: string;
  stderr: string;
  timedOut: boolean;
  aborted: boolean;
}

const MAX_CAPTURE = 256 * 1024;

export function runProcess(o: RunOptions): Promise<RunResult> {
  return new Promise((resolve, reject) => {
    if (o.signal?.aborted) {
      resolve({ code: null, stdout: '', stderr: '', timedOut: false, aborted: true });
      return;
    }
    const isWin = process.platform === 'win32';
    let child: ChildProcess;
    try {
      child = spawn(o.bin, o.args, {
        cwd: o.cwd,
        env: o.env ?? childEnv(),
        // npm-style .cmd shims need a shell on Windows.
        shell: isWin && /\.(cmd|bat)$/i.test(o.bin),
        windowsHide: true,
        // Own process group, so Stop also ends anything the CLI started.
        detached: !isWin,
        stdio: ['pipe', 'pipe', 'pipe'],
      });
    } catch (err) {
      reject(err);
      return;
    }

    let settled = false;
    let lineBuf = '';
    let stdout = '';
    let stderr = '';
    let timedOut = false;
    let aborted = false;
    let killTimer: NodeJS.Timeout | undefined;

    const signalTree = (sig: NodeJS.Signals) => {
      if (child.exitCode !== null || child.signalCode !== null) return;
      try {
        if (!isWin && child.pid) process.kill(-child.pid, sig);
        else child.kill(sig);
      } catch {
        try {
          child.kill(sig);
        } catch {
          /* already gone */
        }
      }
    };
    const kill = () => {
      signalTree('SIGTERM');
      killTimer = setTimeout(() => signalTree('SIGKILL'), 2500);
    };
    const onAbort = () => {
      aborted = true;
      kill();
    };
    o.signal?.addEventListener('abort', onAbort, { once: true });
    const timer = o.timeoutMs
      ? setTimeout(() => {
          timedOut = true;
          kill();
        }, o.timeoutMs)
      : undefined;

    const emitLine = (line: string) => {
      if (!line.trim() || !o.onLine) return;
      try {
        o.onLine(line);
      } catch {
        /* a bad line must not kill the turn */
      }
    };

    child.stdout!.setEncoding('utf8');
    child.stdout!.on('data', (chunk: string) => {
      if (o.onData) {
        try {
          o.onData(chunk);
        } catch {
          /* a bad chunk must not kill the turn */
        }
      }
      if (!o.onLine) {
        if (stdout.length < MAX_CAPTURE) stdout += chunk;
        return;
      }
      lineBuf += chunk;
      let idx: number;
      while ((idx = lineBuf.indexOf('\n')) >= 0) {
        const line = lineBuf.slice(0, idx).replace(/\r$/, '');
        lineBuf = lineBuf.slice(idx + 1);
        emitLine(line);
      }
    });
    child.stderr!.setEncoding('utf8');
    child.stderr!.on('data', (chunk: string) => {
      if (stderr.length < MAX_CAPTURE) stderr += chunk;
    });
    // The CLI may exit before reading all of stdin; that is reported through the exit code instead.
    child.stdin!.on('error', () => undefined);
    if (o.interactive) {
      const stdin = child.stdin!;
      o.interactive({
        write: (text) => {
          if (!stdin.destroyed && stdin.writable) stdin.write(text);
        },
        end: () => {
          if (!stdin.destroyed) stdin.end();
        },
        kill: () => kill(),
      });
    } else child.stdin!.end(o.stdin ?? '');

    const cleanup = () => {
      if (timer) clearTimeout(timer);
      if (killTimer) clearTimeout(killTimer);
      o.signal?.removeEventListener('abort', onAbort);
    };
    child.on('error', (err) => {
      cleanup();
      if (settled) return;
      settled = true;
      reject(err);
    });
    child.on('close', (code) => {
      cleanup();
      if (lineBuf) emitLine(lineBuf);
      if (settled) return;
      settled = true;
      resolve({ code, stdout, stderr, timedOut, aborted });
    });
  });
}

/** The last meaningful lines of a CLI's stderr, for error messages. */
export function stderrTail(stderr: string, lines = 6): string {
  return stderr
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter((l) => l && !/^warning:/i.test(l))
    .slice(-lines)
    .join('\n');
}

export async function readVersion(bin: string): Promise<{ version?: string; error?: string }> {
  try {
    const r = await runProcess({ bin, args: ['--version'], cwd: os.tmpdir(), timeoutMs: 20000 });
    const first = `${r.stdout}\n${r.stderr}`.split(/\r?\n/).map((l) => l.trim()).find(Boolean) ?? '';
    const m = /(\d+\.\d+(?:\.\d+)?(?:[-.][0-9A-Za-z.]+)?)/.exec(first);
    if (r.code !== 0 && !m) return { error: stderrTail(r.stderr) || `exited with code ${r.code}` };
    return { version: m?.[1] ?? first };
  } catch (err) {
    return { error: err instanceof Error ? err.message : String(err) };
  }
}
