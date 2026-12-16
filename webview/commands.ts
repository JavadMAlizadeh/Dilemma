// Slash commands typed in the composer: parsing what was typed, and what to
// suggest for the word being typed. The commands themselves live in main.ts.

export interface Opt {
  value: string;
  label?: string;
  detail?: string;
  /** A color dot before the label (an invitee or a provider). */
  color?: string;
}

export interface ArgSpec {
  name: string;
  /**
   * word: one word, e.g. a model id or "on".
   * invitee: an invitee's name, which may contain spaces; the longest name that fits wins.
   * text: the rest of the line.
   */
  kind: 'word' | 'invitee' | 'text';
  optional?: boolean;
  /** Suggestions, given the values before this one. For invitee args, also the names to match. */
  options?: (prev: string[]) => Opt[];
}

export type CommandResult = string | { error: string } | void;

export interface Command {
  name: string;
  aliases?: string[];
  args?: ArgSpec[];
  desc: string;
  group: string;
  /** Hidden from the menu (and refused) when this returns false. */
  available?: () => boolean;
  run(args: string[]): CommandResult;
}

export interface Parsed {
  cmd?: Command;
  /** The command name as typed, without the slash. */
  name: string;
  /** A space follows the name: we are on the arguments. */
  nameDone: boolean;
  /** Finished arguments. */
  values: string[];
  /** Index of the argument being typed. */
  index: number;
  /** What has been typed of that argument. */
  partial: string;
  /** Where that argument starts in the text. */
  partialStart: number;
}

export function usage(cmd: Command): string {
  const args = (cmd.args ?? []).map((a) => (a.optional ? `[${a.name}]` : `<${a.name}>`)).join(' ');
  return `/${cmd.name}${args ? ' ' + args : ''}`;
}

export function findCommand(commands: Command[], name: string): Command | undefined {
  const n = name.toLowerCase();
  return commands.find((c) => c.name === n || c.aliases?.includes(n));
}

export function parse(commands: Command[], text: string): Parsed {
  const m = /^\/(\S*)(\s*)/.exec(text);
  const name = m?.[1] ?? '';
  const nameDone = !!m?.[2];
  const out: Parsed = { name, nameDone, values: [], index: 0, partial: '', partialStart: m ? m[0].length : text.length };
  out.cmd = findCommand(commands, name);
  if (!out.cmd || !nameDone) return out;
  const specs = out.cmd.args ?? [];
  let pos = m![0].length;
  for (let i = 0; i < specs.length; i++) {
    const spec = specs[i];
    const rest = text.slice(pos);
    out.index = i;
    out.partialStart = pos;
    if (spec.kind === 'text') {
      out.partial = rest;
      return out;
    }
    if (spec.kind === 'invitee') {
      const lower = rest.replace(/^@/, '').toLowerCase();
      const at = rest.startsWith('@') ? 1 : 0;
      const names = (spec.options?.(out.values) ?? []).map((o) => o.value).sort((a, b) => b.length - a.length);
      const hit = names.find((n) => lower.startsWith(n.toLowerCase()) && /^\s/.test(lower.slice(n.length)));
      if (hit) {
        out.values.push(hit);
        pos += at + hit.length;
        pos += /^\s*/.exec(text.slice(pos))![0].length;
        continue;
      }
      // A number ("2") or a name that isn't finished yet.
      const word = /^(\d+)\s+/.exec(rest);
      if (word) {
        out.values.push(word[1]);
        pos += word[0].length;
        continue;
      }
      out.partial = rest;
      return out;
    }
    const word = /^(\S+)(\s+)?/.exec(rest);
    if (word?.[2]) {
      out.values.push(word[1]);
      pos += word[0].length;
      continue;
    }
    out.partial = word?.[1] ?? '';
    return out;
  }
  out.index = specs.length;
  out.partialStart = pos;
  out.partial = text.slice(pos);
  return out;
}

/** The arguments to run a command with: finished ones, then whatever is typed of the next. */
export function argsOf(p: Parsed): string[] {
  const args = [...p.values];
  const last = p.partial.trim().replace(/^@/, '');
  if (last && p.cmd && p.index < (p.cmd.args?.length ?? 0)) args.push(last);
  return args;
}

/** Missing required arguments, as a usage error; undefined when the command can run. */
export function missingArg(cmd: Command, args: string[]): string | undefined {
  const specs = cmd.args ?? [];
  for (let i = 0; i < specs.length; i++) {
    if (!specs[i].optional && !args[i]?.trim()) return `/${cmd.name} needs ${specs[i].name}. Usage: ${usage(cmd)}`;
  }
  return undefined;
}

function matches(o: Opt, q: string): number {
  if (!q) return 1;
  const v = o.value.toLowerCase();
  const l = (o.label ?? '').toLowerCase();
  if (v.startsWith(q) || l.startsWith(q)) return 2;
  if (v.includes(q) || l.includes(q) || (o.detail ?? '').toLowerCase().includes(q)) return 1;
  return 0;
}

export interface MenuItem {
  /** Insert this command name, or this argument value. */
  kind: 'command' | 'arg' | 'run';
  value: string;
  label: string;
  detail?: string;
  color?: string;
  cmd?: Command;
}

/** What the menu shows for the text typed so far. */
export function suggestions(commands: Command[], text: string): { parsed: Parsed; items: MenuItem[] } {
  const parsed = parse(commands, text);
  if (!parsed.nameDone) {
    const q = parsed.name.toLowerCase();
    const items = commands
      .filter((c) => c.available?.() !== false)
      .map((c) => {
        const names = [c.name, ...(c.aliases ?? [])];
        const score = !q
          ? 1
          : names.some((n) => n.startsWith(q))
            ? 3
            : names.some((n) => n.includes(q))
              ? 2
              : c.desc.toLowerCase().includes(q)
                ? 1
                : 0;
        return { c, score };
      })
      .filter((x) => x.score > 0)
      .sort((a, b) => b.score - a.score)
      .map(({ c }): MenuItem => ({ kind: 'command', value: c.name, label: usage(c), detail: c.desc, cmd: c }));
    return { parsed, items };
  }
  const cmd = parsed.cmd;
  const spec = cmd?.args?.[parsed.index];
  if (!cmd || !spec?.options) return { parsed, items: [] };
  const q = parsed.partial.trim().replace(/^@/, '').toLowerCase();
  const items: MenuItem[] = spec
    .options(parsed.values)
    .map((o) => ({ o, score: matches(o, q) }))
    .filter((x) => x.score > 0)
    .sort((a, b) => b.score - a.score)
    .map(({ o }) => ({ kind: 'arg', value: o.value, label: o.label ?? o.value, detail: o.detail, color: o.color }));
  if (spec.optional && !q) items.unshift({ kind: 'run', value: '', label: `Run ${usage(cmd).split(' [')[0]}`, detail: `without ${spec.name}` });
  return { parsed, items };
}
