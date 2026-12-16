import type { Meeting } from '../shared/types';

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

export function statusText(m: Meeting, running: boolean): string {
  if (running) return 'in session';
  if (m.status === 'concluded') return 'concluded';
  if (m.status === 'active') return m.round ? `round ${m.round}` : 'open';
  return 'draft';
}
