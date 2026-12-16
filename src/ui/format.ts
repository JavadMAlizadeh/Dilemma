import type { Meeting } from '../shared/types';

export { relativeTime } from '../shared/util';

export function statusText(m: Meeting, running: boolean): string {
  if (running) return 'in session';
  if (m.status === 'concluded') return 'concluded';
  if (m.status === 'active') return m.round ? `round ${m.round}` : 'open';
  return 'draft';
}
