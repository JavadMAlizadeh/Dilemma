import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { augmentedPath } from './process';

const isWin = process.platform === 'win32';

export function expandHome(p: string): string {
  if (p === '~') return os.homedir();
  if (p.startsWith('~/') || p.startsWith('~\\')) return path.join(os.homedir(), p.slice(2));
  return p;
}

function isExecutable(p: string): boolean {
  try {
    if (!fs.statSync(p).isFile()) return false;
    if (!isWin) fs.accessSync(p, fs.constants.X_OK);
    return true;
  } catch {
    return false;
  }
}

export function which(name: string): string | undefined {
  const exts = isWin ? ['.exe', '.cmd', '.bat', ''] : [''];
  for (const dir of augmentedPath().split(path.delimiter)) {
    for (const ext of exts) {
      const candidate = path.join(dir, name + ext);
      if (isExecutable(candidate)) return candidate;
    }
  }
  return undefined;
}

function versionKey(dir: string): number[] {
  const m = /-(\d+(?:\.\d+)+)(?:-|$)/.exec(path.basename(dir));
  return m ? m[1].split('.').map(Number) : [];
}

function newerFirst(a: string, b: string): number {
  const va = versionKey(a);
  const vb = versionKey(b);
  for (let i = 0; i < Math.max(va.length, vb.length); i++) {
    const d = (vb[i] ?? 0) - (va[i] ?? 0);
    if (d) return d;
  }
  return 0;
}

/** Installed copies of an extension across VS Code flavours, newest first. */
function installedExtensionDirs(idPrefix: string): string[] {
  const roots = ['.vscode', '.vscode-insiders', '.vscode-oss', '.cursor', '.windsurf'].map((d) =>
    path.join(os.homedir(), d, 'extensions'),
  );
  const found: string[] = [];
  for (const root of roots) {
    let names: string[] = [];
    try {
      names = fs.readdirSync(root);
    } catch {
      continue;
    }
    for (const name of names) if (name.startsWith(idPrefix + '-')) found.push(path.join(root, name));
  }
  return found.sort(newerFirst);
}

function firstExisting(candidates: (string | undefined)[]): string | undefined {
  for (const c of candidates) if (c && isExecutable(c)) return c;
  return undefined;
}

export interface BinaryHints {
  /** Path from the user's settings. */
  configured?: string;
  /** Install folder of the matching VS Code extension, when VS Code reports it. */
  extensionPath?: string;
}

function claudeInExtension(extPath: string): string {
  return path.join(extPath, 'resources', 'native-binary', isWin ? 'claude.exe' : 'claude');
}

export function findClaude(h: BinaryHints): string | undefined {
  if (h.configured) return firstExisting([expandHome(h.configured)]);
  return firstExisting([
    h.extensionPath ? claudeInExtension(h.extensionPath) : undefined,
    ...installedExtensionDirs('anthropic.claude-code').map(claudeInExtension),
    which('claude'),
    path.join(os.homedir(), '.local', 'bin', isWin ? 'claude.exe' : 'claude'),
    path.join(os.homedir(), '.claude', 'local', 'claude'),
  ]);
}

function codexInExtension(extPath: string): string | undefined {
  const binDir = path.join(extPath, 'bin');
  let dirs: string[] = [];
  try {
    dirs = fs.readdirSync(binDir);
  } catch {
    return undefined;
  }
  const plat = process.platform === 'darwin' ? 'macos' : isWin ? 'windows' : 'linux';
  const arches = process.arch === 'arm64' ? ['aarch64', 'arm64'] : ['x86_64', 'x64', 'amd64'];
  const preferred = dirs.filter((d) => d.includes(plat) && arches.some((a) => d.includes(a)));
  const fallback = dirs.filter((d) => d.includes(plat) && !preferred.includes(d));
  for (const d of [...preferred, ...fallback]) {
    const hit = firstExisting([path.join(binDir, d, 'codex.exe'), path.join(binDir, d, 'codex')]);
    if (hit) return hit;
  }
  return undefined;
}

export function findCodex(h: BinaryHints): string | undefined {
  if (h.configured) return firstExisting([expandHome(h.configured)]);
  return firstExisting([
    h.extensionPath ? codexInExtension(h.extensionPath) : undefined,
    ...installedExtensionDirs('openai.chatgpt').map(codexInExtension),
    which('codex'),
  ]);
}

export function findAntigravity(h: BinaryHints): string | undefined {
  if (h.configured) return firstExisting([expandHome(h.configured)]);
  return firstExisting([path.join(os.homedir(), '.gemini', 'bin', isWin ? 'agy.exe' : 'agy'), which('agy')]);
}
