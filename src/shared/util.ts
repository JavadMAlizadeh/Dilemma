// Helpers used by both the extension host and the webview (no Node or VS Code imports).
import { PERSONA_PRESETS } from './presets';
import type { Meeting, Participant, ProviderInfo } from './types';

export function displayTitle(m: Pick<Meeting, 'title' | 'agenda'>): string {
  if (m.title.trim()) return m.title.trim();
  const first = m.agenda.trim().split(/\r?\n/)[0] ?? '';
  if (!first) return 'Untitled meeting';
  return first.length > 60 ? first.slice(0, 59) + '…' : first;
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
