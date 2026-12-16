// Helpers used by both the extension host and the webview (no Node or VS Code imports).
import type { Meeting, ProviderInfo } from './types';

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
