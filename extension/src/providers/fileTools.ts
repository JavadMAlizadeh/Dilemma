import * as fs from 'node:fs/promises';
import * as path from 'node:path';

/**
 * Read-only file tools for providers that have no tools of their own (VS Code
 * language models). Every path must stay inside one of the meeting's folders.
 */
export interface FileTool {
  name: string;
  description: string;
  inputSchema: object;
  run(input: any): Promise<string>;
  /** What the invitee is doing, e.g. "reading src/app.ts". */
  describe(input: any): string;
}

const SKIP_DIRS = new Set(['.git', 'node_modules', '.hg', '.svn', 'dist', 'out', 'build', '.next', '.venv', 'venv', '__pycache__', '.cache']);
const MAX_READ_CHARS = 40_000;
const MAX_LIST = 400;
const MAX_HITS = 60;
const MAX_SCAN_FILES = 4000;
const MAX_SCAN_BYTES = 1_000_000;

export function readOnlyFileTools(folders: string[]): FileTool[] {
  const roots = folders.map((f) => path.resolve(f));

  /** The real path of `p` (relative paths start at the first folder), if it lies inside a folder. */
  async function resolveInside(p: unknown): Promise<string> {
    const raw = typeof p === 'string' && p.trim() ? p.trim() : '.';
    const abs = path.isAbsolute(raw) ? path.resolve(raw) : path.resolve(roots[0], raw);
    let real: string;
    try {
      real = await fs.realpath(abs);
    } catch {
      throw new Error(`${raw} does not exist.`);
    }
    for (const root of roots) {
      const r = await fs.realpath(root).catch(() => root);
      if (real === r || real.startsWith(r + path.sep)) return real;
    }
    throw new Error(`${raw} is outside the folders you may read: ${roots.join(', ')}`);
  }

  function shown(abs: string): string {
    for (const root of roots) {
      if (abs === root) return roots.length > 1 ? root : '.';
      if (abs.startsWith(root + path.sep)) {
        const rel = path.relative(root, abs);
        return roots.length > 1 ? path.join(path.basename(root), rel) : rel;
      }
    }
    return abs;
  }

  async function* walk(dir: string, depth: number): AsyncGenerator<{ file: string; isDir: boolean }> {
    let entries: import('node:fs').Dirent[];
    try {
      entries = await fs.readdir(dir, { withFileTypes: true });
    } catch {
      return;
    }
    entries.sort((a, b) => a.name.localeCompare(b.name));
    for (const e of entries) {
      const full = path.join(dir, e.name);
      if (e.isDirectory()) {
        if (SKIP_DIRS.has(e.name)) continue;
        yield { file: full, isDir: true };
        if (depth > 0) yield* walk(full, depth - 1);
      } else if (e.isFile()) {
        yield { file: full, isDir: false };
      }
    }
  }

  const listFiles: FileTool = {
    name: 'list_files',
    description:
      'List the files and folders in a folder you may read. Paths are relative to the first folder unless absolute. Set recursive to list sub-folders too.',
    inputSchema: {
      type: 'object',
      properties: {
        path: { type: 'string', description: 'Folder to list; "." for the first folder.' },
        recursive: { type: 'boolean', description: 'Include sub-folders (skips node_modules, .git and build output).' },
      },
    },
    describe: (i) => `listing ${typeof i?.path === 'string' && i.path !== '.' ? i.path : 'files'}`,
    async run(input) {
      const dir = await resolveInside(input?.path);
      const out: string[] = [];
      for await (const e of walk(dir, input?.recursive ? 6 : 0)) {
        out.push(shown(e.file) + (e.isDir ? '/' : ''));
        if (out.length >= MAX_LIST) {
          out.push(`… stopped after ${MAX_LIST} entries`);
          break;
        }
      }
      return out.length ? out.join('\n') : '(empty folder)';
    },
  };

  const readFile: FileTool = {
    name: 'read_file',
    description: 'Read a text file you may read. Returns numbered lines. Use start_line to read further into long files.',
    inputSchema: {
      type: 'object',
      properties: {
        path: { type: 'string', description: 'File to read.' },
        start_line: { type: 'number', description: 'First line, counted from 1.' },
      },
      required: ['path'],
    },
    describe: (i) => `reading ${typeof i?.path === 'string' ? path.basename(i.path) : 'a file'}`,
    async run(input) {
      const file = await resolveInside(input?.path);
      const stat = await fs.stat(file);
      if (stat.isDirectory()) return `${shown(file)} is a folder. Use list_files.`;
      const buf = await fs.readFile(file);
      if (buf.subarray(0, 8000).includes(0)) return `${shown(file)} is a binary file.`;
      const lines = buf.toString('utf8').split(/\r?\n/);
      const start = Math.max(1, Math.floor(Number(input?.start_line) || 1));
      let out = '';
      let i = start - 1;
      for (; i < lines.length; i++) {
        const line = `${i + 1}\t${lines[i]}\n`;
        if (out.length + line.length > MAX_READ_CHARS) break;
        out += line;
      }
      if (i < lines.length) out += `… ${lines.length - i} more lines; call read_file with start_line ${i + 1}`;
      return out || '(empty file)';
    },
  };

  const searchFiles: FileTool = {
    name: 'search_files',
    description: 'Search the text of every file in a folder you may read (case-insensitive). Returns file:line: text for each match.',
    inputSchema: {
      type: 'object',
      properties: {
        query: { type: 'string', description: 'Text to look for.' },
        path: { type: 'string', description: 'Folder to search; defaults to the first folder.' },
      },
      required: ['query'],
    },
    describe: (i) => `searching for “${String(i?.query ?? '').slice(0, 30)}”`,
    async run(input) {
      const q = String(input?.query ?? '').toLowerCase();
      if (!q) return 'Give a query.';
      const dirs = input?.path ? [await resolveInside(input.path)] : roots;
      const hits: string[] = [];
      let scanned = 0;
      for (const dir of dirs) {
        for await (const e of walk(dir, 12)) {
          if (e.isDir) continue;
          if (++scanned > MAX_SCAN_FILES) break;
          let buf: Buffer;
          try {
            const st = await fs.stat(e.file);
            if (st.size > MAX_SCAN_BYTES) continue;
            buf = await fs.readFile(e.file);
          } catch {
            continue;
          }
          if (buf.subarray(0, 8000).includes(0)) continue;
          const lines = buf.toString('utf8').split(/\r?\n/);
          for (let n = 0; n < lines.length; n++) {
            if (!lines[n].toLowerCase().includes(q)) continue;
            hits.push(`${shown(e.file)}:${n + 1}: ${lines[n].trim().slice(0, 200)}`);
            if (hits.length >= MAX_HITS) return hits.join('\n') + `\n… stopped after ${MAX_HITS} matches`;
          }
        }
      }
      return hits.length ? hits.join('\n') : 'No matches.';
    },
  };

  return [listFiles, readFile, searchFiles];
}
