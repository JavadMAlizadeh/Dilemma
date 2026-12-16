import { randomUUID } from 'node:crypto';
import { DEFAULT_PRESET_BY_PROVIDER, HUMAN_COLOR, PARTICIPANT_COLORS, PERSONA_PRESETS } from '../shared/presets';
import type { Attachment, Meeting, MeetingSettings, Participant, ProviderInfo } from '../shared/types';

export function defaultSettings(rounds: number): MeetingSettings {
  return {
    rounds: Math.max(1, Math.min(12, Math.round(rounds) || 3)),
    responseLength: 'standard',
    turnOrder: 'fixed',
    pauseAfterRound: true,
    closingStatements: true,
    chairId: '',
    workspaceAccess: false,
  };
}

export function newParticipantId(): string {
  return 'p-' + randomUUID().slice(0, 8);
}

/** A draft meeting with you as host and one invitee per available provider. */
export function createMeeting(opts: {
  userName: string;
  providers: ProviderInfo[];
  rounds: number;
  title?: string;
  agenda?: string;
  context?: string;
  attachments?: Attachment[];
}): Meeting {
  const human: Participant = {
    id: 'you',
    kind: 'human',
    name: opts.userName,
    role: 'Host',
    persona: '',
    color: HUMAN_COLOR,
  };
  const available = opts.providers.filter((p) => p.available);
  const seats = available.length ? available : opts.providers;
  const invitees = seats.map((prov, i): Participant => {
    const preset = PERSONA_PRESETS.find((x) => x.id === DEFAULT_PRESET_BY_PROVIDER[prov.id]) ?? PERSONA_PRESETS[i];
    return {
      id: newParticipantId(),
      kind: 'ai',
      name: preset.name,
      role: preset.role,
      persona: preset.persona,
      provider: prov.id,
      model: prov.suggestedModel,
      effort: prov.suggestedEffort,
      color: PARTICIPANT_COLORS[i % PARTICIPANT_COLORS.length],
    };
  });
  const now = Date.now();
  return {
    id: randomUUID(),
    title: opts.title ?? '',
    agenda: opts.agenda ?? '',
    context: opts.context ?? '',
    attachments: opts.attachments ?? [],
    participants: [human, ...invitees],
    settings: { ...defaultSettings(opts.rounds), chairId: invitees[0]?.id ?? '' },
    messages: [],
    status: 'draft',
    round: 0,
    createdAt: now,
    updatedAt: now,
  };
}

/** A new draft with the same setup (dilemma, invitees, settings) and no transcript. */
export function duplicateMeeting(m: Meeting): Meeting {
  const now = Date.now();
  const copy: Meeting = JSON.parse(JSON.stringify(m));
  return {
    ...copy,
    id: randomUUID(),
    title: m.title ? `${m.title} (copy)` : '',
    messages: [],
    status: 'draft',
    round: 0,
    conclusion: undefined,
    createdAt: now,
    updatedAt: now,
  };
}

/** Fills in anything missing from a meeting file written by an older version. */
export function normalizeMeeting(raw: any): Meeting {
  if (!raw || typeof raw.id !== 'string') throw new Error('not a meeting');
  const now = Date.now();
  const settings = { ...defaultSettings(3), ...(raw.settings ?? {}) };
  return {
    id: raw.id,
    title: typeof raw.title === 'string' ? raw.title : '',
    agenda: typeof raw.agenda === 'string' ? raw.agenda : '',
    context: typeof raw.context === 'string' ? raw.context : '',
    attachments: Array.isArray(raw.attachments) ? raw.attachments : [],
    participants: Array.isArray(raw.participants) ? raw.participants : [],
    settings,
    messages: Array.isArray(raw.messages) ? raw.messages : [],
    status: raw.status === 'active' || raw.status === 'concluded' ? raw.status : 'draft',
    round: typeof raw.round === 'number' ? raw.round : 0,
    conclusion: typeof raw.conclusion === 'string' ? raw.conclusion : undefined,
    createdAt: typeof raw.createdAt === 'number' ? raw.createdAt : now,
    updatedAt: typeof raw.updatedAt === 'number' ? raw.updatedAt : now,
  };
}

export { validateMeeting } from '../shared/util';
