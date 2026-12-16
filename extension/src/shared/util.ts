// Helpers used by both the extension host and the webview (no Node or VS Code imports).
import { PERSONA_PRESETS } from './presets';
import type { Meeting, Participant, ProviderInfo } from './types';

/** The meeting's title, short: its own, else the start of the dilemma. */
export function displayTitle(m: Pick<Meeting, 'title' | 'agenda'>): string {
  const first = m.title.trim() || (m.agenda.trim().split(/\r?\n/).find((l) => l.trim()) ?? '');
  return shortTitle(first) || 'Untitled meeting';
}

/**
 * A title of at most `max` characters, without Markdown. A longer one keeps the
 * subject before a colon or dash ("Relationship dilemma: …"), else its first
 * sentence, else as many whole words as fit.
 */
export function shortTitle(raw: string, max = 40): string {
  const s = raw
    .replace(/^[#>*_\s-]+/, '')
    .replace(/[*_`]+/g, '')
    .replace(/\s+/g, ' ')
    .trim();
  if (s.length <= max) return s;
  const head = /^(.{8,}?)\s*(?::|\s[—–-]\s)/.exec(s)?.[1]?.trim();
  if (head && head.length <= max) return head;
  const sentence = /^(.{8,}?)[.?!](?:\s|$)/.exec(s)?.[0]?.trim();
  if (sentence && sentence.length <= max) return sentence.replace(/\.$/, '');
  const cut = s.slice(0, max);
  const at = cut.lastIndexOf(' ');
  return (at > max / 2 ? cut.slice(0, at) : cut).replace(/[\s,;:.—–-]+$/, '') + '…';
}

/** Problems that keep a meeting from starting. */
export function validateMeeting(m: Meeting, providers: ProviderInfo[]): string[] {
  const errors: string[] = [];
  if (!m.agenda.trim()) errors.push('Describe the dilemma the meeting should decide.');
  const ais = m.participants.filter((p) => p.kind === 'ai');
  if (!ais.length) errors.push('Invite at least one AI participant.');
  const names = new Map<string, number>();
  for (const p of m.participants) {
    const key = p.name.trim().toLowerCase();
    if (!key) errors.push(p.kind === 'human' ? 'Enter your name.' : 'Every invitee needs a name.');
    else names.set(key, (names.get(key) ?? 0) + 1);
  }
  for (const [name, count] of names) {
    if (count > 1) errors.push(`Two participants are called "${name}". Names must be unique.`);
  }
  for (const p of ais) {
    const prov = providers.find((x) => x.id === p.provider);
    if (!prov) errors.push(`${p.name || 'An invitee'} has no provider.`);
    else if (!prov.available) {
      errors.push(`${p.name || 'An invitee'} uses ${prov.label}, which isn't available: ${prov.error ?? 'not found'}`);
    }
  }
  return [...new Set(errors)];
}

/** The model part of an invitee's default name: "Claude Opus 5.5" becomes "Opus 5.5". */
export function modelName(info: ProviderInfo | undefined, modelId: string | undefined): string {
  let option = info?.models.find((m) => m.id === (modelId ?? ''));
  // "Default (gpt-6.3-astra)": name it after the model the default stands for.
  const inner = !option?.name && option?.id === '' ? /^Default \((.+)\)$/.exec(option.label)?.[1] : undefined;
  if (inner) option = info?.models.find((m) => m.id === inner) ?? { id: inner, label: inner };
  let name = option?.name || option?.label || modelId || 'Default';
  // No trailing notes in names: "Gemini 4 Hydrogen (High)" is "Gemini 4 Hydrogen", "Opus (latest)" is "Opus".
  name = withoutNotes(name);
  const brand = info?.brand ?? '';
  if (brand && name.toLowerCase().startsWith(brand.toLowerCase() + ' ')) {
    const rest = name.slice(brand.length + 1).trim();
    if (/^\p{L}/u.test(rest)) name = rest;
  }
  return name || 'Default';
}

/** Drops trailing parenthesised notes: "Gemini 4 Hydrogen (High) (2)" becomes "Gemini 4 Hydrogen". */
function withoutNotes(s: string): string {
  return s.replace(/(\s*\([^()]*\))+$/, '').trim();
}

/** An invitee's default name: brand and model, e.g. "Claude - Opus 5.5". */
export function seatName(info: ProviderInfo | undefined, providerId: string | undefined, modelId: string | undefined): string {
  const brand = info?.brand || providerId || 'AI';
  return `${brand} - ${modelName(info, modelId)}`;
}

/** `base`, or `base (2)`, `base (3)`... whichever no one in `taken` uses. Case is ignored. */
export function uniqueName(base: string, taken: Iterable<string>): string {
  const used = new Set([...taken].map((n) => n.trim().toLowerCase()));
  if (!used.has(base.toLowerCase())) return base;
  for (let i = 2; ; i++) {
    const candidate = `${base} (${i})`;
    if (!used.has(candidate.toLowerCase())) return candidate;
  }
}

/** The name is one Dilemma gave the invitee (a seat name or an old preset name), so it may follow the seat. */
export function isAutoName(p: Participant, info: ProviderInfo | undefined): boolean {
  const name = p.name.trim();
  if (!name) return true;
  if (PERSONA_PRESETS.some((x) => x.name.toLowerCase() === name.toLowerCase())) return true;
  // Also matches older seat names that kept a note, like "Antigravity - Gemini 4 Hydrogen (High)".
  return withoutNotes(name) === withoutNotes(seatName(info, p.provider, p.model));
}

/** Avatar letters: "Claude - Opus 5.5" gives "CO", "Ada Lovelace" gives "AL". */
export function initials(name: string): string {
  const sides = name.split(/\s+-\s+/).map((s) => s.trim()).filter(Boolean);
  if (sides.length >= 2) return (sides[0].charAt(0) + sides[1].charAt(0)).toUpperCase();
  const parts = name.trim().split(/\s+/).filter(Boolean);
  if (!parts.length) return '?';
  if (parts.length === 1) return parts[0].charAt(0).toUpperCase();
  return (parts[0].charAt(0) + parts[parts.length - 1].charAt(0)).toUpperCase();
}

/** "just now", "5 min ago", "3 h ago", "2 d ago", then the date. */
export function relativeTime(ms: number): string {
  const s = Math.round((Date.now() - ms) / 1000);
  if (s < 45) return 'just now';
  const min = Math.round(s / 60);
  if (min < 60) return `${min} min ago`;
  const h = Math.round(min / 60);
  if (h < 24) return `${h} h ago`;
  const d = Math.round(h / 24);
  if (d < 7) return `${d} d ago`;
  return new Date(ms).toLocaleDateString();
}
