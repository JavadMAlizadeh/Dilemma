import { PROVIDER_META } from '../shared/presets';
import { countText, participantName, positionRecord, recordStageName, sourceText, switchText } from '../shared/record';
import { RELIABILITY_CAVEAT, RELIABILITY_TESTED, reliabilityLabel, reliabilityText } from '../shared/reliability';
import type { AlignmentSnapshot, Meeting, Participant } from '../shared/types';
import { chairOf, displayTitle } from './prompts';

function seat(p: Participant): string {
  if (p.kind === 'human') return 'Human (host)';
  const provider = p.provider ? (PROVIDER_META[p.provider as keyof typeof PROVIDER_META]?.label ?? p.provider.replace(/^(vscode|cli):/, '')) : 'AI';
  return [provider, p.model || 'default model', p.effort ? `${p.effort} effort` : ''].filter(Boolean).join(' · ');
}

function cell(s: string): string {
  return s.replace(/\|/g, '\\|').replace(/\s+/g, ' ').trim();
}

function formatDate(ms: number): string {
  return new Date(ms).toLocaleString(undefined, { dateStyle: 'long', timeStyle: 'short' });
}

function stageName(s: AlignmentSnapshot): string {
  return s.stage === 'final' ? 'Final' : `Round ${s.round}`;
}

/** Alignment: consensus per stage, then who held which position at each stage. */
function alignmentSection(m: Meeting, byId: Map<string, Participant>): string[] {
  const snaps = (m.alignment ?? []).filter((s) => !s.error);
  if (!snaps.length) return [];
  const out: string[] = ['## Alignment', ''];
  out.push(
    '*Mapped after each stage by the chair\'s model. Consensus is the mean agreement between every pair of participants who took a position, 0–100.*',
    '',
    '| Stage | Consensus | Positions | Summary |',
    '|---|---|---|---|',
  );
  for (const s of snaps) {
    const groups = s.groups
      .map((g) => {
        const names = s.positions.filter((x) => x.group === g.key).map((x) => byId.get(x.participantId)?.name ?? '?');
        return `${g.label} (${names.join(', ')})`;
      })
      .join('; ');
    out.push(`| ${stageName(s)} | ${s.consensus ?? '—'} | ${cell(groups || '—')} | ${cell(s.summary || '—')} |`);
  }
  out.push('');
  const people = m.participants.filter((p) => snaps.some((s) => s.positions.some((x) => x.participantId === p.id && x.group)));
  out.push(`| Participant | ${snaps.map(stageName).join(' | ')} |`, `|---|${snaps.map(() => '---').join('|')}|`);
  for (const p of people) {
    const cells = snaps.map((s) => {
      const pos = s.positions.find((x) => x.participantId === p.id);
      if (!pos?.group) return '—';
      const label = s.groups.find((g) => g.key === pos.group)?.label ?? pos.group;
      return `${label}${pos.confidence !== undefined ? ` (${pos.confidence}%)` : ''}`;
    });
    out.push(`| ${cell(p.name)} | ${cells.map(cell).join(' | ')} |`);
  }
  out.push('');
  const final = snaps.find((s) => s.stage === 'final');
  if (final?.decision?.length) {
    out.push('**Agreement with the decision:** ' + final.decision.map((d) => `${byId.get(d.participantId)?.name ?? '?'} ${d.score}`).join(', '), '');
  }
  return out;
}

/** Position record: how many held the same position at each stage, and who switched. */
function recordSection(m: Meeting): string[] {
  const rec = positionRecord(m);
  if (!rec) return [];
  const name = participantName(m);
  const out: string[] = ['## Position record', ''];
  out.push(
    `*${sourceText(rec.source).replace(/^./, (c) => c.toUpperCase())}.${rec.source === 'map' ? ' Check it against the turns.' : ''}*`,
    '',
    '| Stage | Held | Switched |',
    '|---|---|---|',
  );
  for (const s of rec.stages) {
    const stage = `${recordStageName(s.stage)}${s.blind ? ' (blind)' : ''}`;
    const switched = s.switches.map((x) => switchText(x, rec, name)).join(' ');
    out.push(`| ${cell(stage)} | ${cell(countText(s, rec.source))} | ${cell(switched || '—')} |`);
  }
  out.push('');
  if (rec.source === 'letters') {
    const people = m.participants.filter((p) => rec.stages.some((s) => s.positions.some((x) => x.participantId === p.id)));
    out.push(`| Participant | ${rec.stages.map((s) => recordStageName(s.stage)).join(' | ')} |`, `|---|${rec.stages.map(() => '---').join('|')}|`);
    for (const p of people) {
      const cells = rec.stages.map((s) => s.positions.find((x) => x.participantId === p.id)?.label ?? '—');
      out.push(`| ${cell(p.name)} | ${cells.join(' | ')} |`);
    }
    out.push('');
  }
  return out;
}

/** The meeting as a Markdown document: setup, conclusion and full transcript. */
export function meetingToMarkdown(m: Meeting): string {
  const out: string[] = [];
  const byId = new Map(m.participants.map((p) => [p.id, p]));
  const status = m.status === 'concluded' ? 'Concluded' : m.status === 'active' ? 'In progress' : 'Not started';
  out.push(`# ${displayTitle(m)}`, '', `*Dilemma meeting · ${formatDate(m.createdAt)} · ${status}*`, '');
  out.push('## The dilemma', '', m.agenda.trim() || '_(none)_', '');
  if (m.context.trim()) out.push('## Background', '', m.context.trim(), '');
  if (m.folders?.length) {
    out.push('**Folders the invitees could read:** ' + m.folders.map((f) => `\`${f}\``).join(', '), '');
  }
  if (m.attachments.length) {
    out.push('**Attached:** ' + m.attachments.map((a) => `\`${a.name}\``).join(', '), '');
  }
  out.push('## Participants', '', '| Name | Role | Seat |', '|---|---|---|');
  for (const p of m.participants) out.push(`| ${cell(p.name)} | ${cell(p.role || '—')} | ${cell(seat(p))} |`);
  out.push('');

  if (m.conclusion) {
    const chair = chairOf(m);
    out.push('## Conclusion', '', chair ? `*Written by ${chair.name}.*` : '', '', m.conclusion.trim(), '');
    const label = reliabilityLabel(m);
    if (label) {
      out.push(
        `**Reliability label.** The chair rated the group's final consensus ${label.consensus}. ${reliabilityText(label)}`,
        '',
        `*${RELIABILITY_TESTED} ${RELIABILITY_CAVEAT}*`,
        '',
      );
    }
  }

  out.push(...alignmentSection(m, byId));
  out.push(...recordSection(m));

  out.push('## Transcript', '');
  for (const msg of m.messages) {
    if (msg.kind === 'system') {
      out.push(`### ${msg.text}`, '');
      if (msg.text.startsWith('Conclusion') && m.conclusion) out.push('_See the Conclusion section above._', '');
      continue;
    }
    if (msg.kind === 'error' || msg.kind === 'conclusion') continue;
    const p = byId.get(msg.speakerId);
    const who = p ? `**${p.name}**${p.role ? ` (${p.role})` : ''}` : '**Unknown**';
    const tag = msg.kind === 'closing' ? ' — closing statement' : msg.blind ? ' — answered blind' : '';
    const cut = msg.interrupted ? ' _(cut off)_' : '';
    const files = msg.attachments?.length ? `_Attached: ${msg.attachments.map((n) => `\`${n}\``).join(', ')}_` : '';
    out.push(`${who}${tag}${cut}:`, '', msg.text.trim(), '', ...(files ? [files, ''] : []));
  }
  return out.join('\n').replace(/\n{3,}/g, '\n\n');
}
