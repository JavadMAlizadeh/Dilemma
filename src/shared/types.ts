// Types shared by the extension host and the webview. Keep this file free of
// Node and VS Code imports: the webview bundle includes it too.

export type ProviderId = 'claude' | 'codex' | 'antigravity';

export const PROVIDER_IDS: ProviderId[] = ['claude', 'codex', 'antigravity'];

export interface ModelOption {
  /** Value passed to the CLI's model flag. Empty string means "the CLI's own default". */
  id: string;
  label: string;
  description?: string;
  /** Reasoning-effort levels this model supports, when the provider tells us. */
  efforts?: string[];
}

export interface ProviderInfo {
  id: ProviderId;
  /** Product name, e.g. "Claude Code". */
  label: string;
  /** Who makes the models, e.g. "Anthropic". */
  vendor: string;
  available: boolean;
  version?: string;
  binaryPath?: string;
  error?: string;
  models: ModelOption[];
  /** Reasoning-effort levels the CLI accepts. */
  efforts: string[];
  /** Model and effort a new invitee from this provider starts with. */
  suggestedModel: string;
  suggestedEffort: string;
}

export type ParticipantKind = 'ai' | 'human';

export interface Participant {
  id: string;
  kind: ParticipantKind;
  name: string;
  /** Short title shown next to the name, e.g. "The Skeptic" or "CTO". */
  role: string;
  /** The character: viewpoint, expertise, temperament. For the human, an optional note on their perspective. */
  persona: string;
  provider?: ProviderId;
  model?: string;
  effort?: string;
  color: string;
}

export type ResponseLength = 'brief' | 'standard' | 'detailed';
export type TurnOrder = 'fixed' | 'shuffle';

export interface MeetingSettings {
  /** Planned discussion rounds; in each round every AI invitee speaks once. */
  rounds: number;
  responseLength: ResponseLength;
  turnOrder: TurnOrder;
  /** Give the human the floor after every round instead of running on autopilot. */
  pauseAfterRound: boolean;
  /** Each AI invitee states a final position before the conclusion is written. */
  closingStatements: boolean;
  /** AI participant who writes the conclusion. Empty: the first AI invitee. */
  chairId: string;
  /** Let invitees read (never write) files in the current workspace. */
  workspaceAccess: boolean;
}

export type MessageKind = 'speech' | 'closing' | 'conclusion' | 'system' | 'error';

export type TurnKind = 'speech' | 'directed' | 'closing' | 'conclusion';

export interface MeetingMessage {
  id: string;
  /** Participant id, or "system". */
  speakerId: string;
  kind: MessageKind;
  text: string;
  round: number;
  ts: number;
  /** Model the CLI reports it actually used. */
  model?: string;
  durationMs?: number;
  tokens?: number;
  costUsd?: number;
  /** The turn was stopped before it finished. */
  interrupted?: boolean;
  /** On error messages: the turn to run again when the user presses Retry. */
  retry?: { participantId: string; turnKind: TurnKind };
}

export interface Attachment {
  name: string;
  path: string;
  content: string;
  truncated?: boolean;
}

export type MeetingStatus = 'draft' | 'active' | 'concluded';

export interface Meeting {
  id: string;
  title: string;
  /** The dilemma or question on the table. */
  agenda: string;
  /** Optional background the invitees should know. */
  context: string;
  attachments: Attachment[];
  participants: Participant[];
  settings: MeetingSettings;
  messages: MeetingMessage[];
  status: MeetingStatus;
  /** Number of the current (or last started) discussion round. */
  round: number;
  conclusion?: string;
  createdAt: number;
  updatedAt: number;
}

export type SessionPhase = 'setup' | 'discussion' | 'closing' | 'conclusion' | 'concluded';

export interface SessionState {
  phase: SessionPhase;
  /** A turn is in progress or about to start. */
  running: boolean;
  speakingId?: string;
  speakingKind?: TurnKind;
  /** What the current speaker is doing, e.g. "thinking" or "reading src/app.ts". */
  activity?: string;
  /** Upcoming speakers, in order. */
  queue: string[];
  /** The meeting is waiting for the human (they have the floor). */
  awaitingUser: boolean;
  /** Pause requested: stop after the current speaker. */
  pauseRequested: boolean;
  /** Human remarks waiting for the current speaker to finish. */
  pendingUser: string[];
  /** All planned rounds have been held. */
  plannedRoundsDone: boolean;
}

export interface PersonaPreset {
  id: string;
  name: string;
  role: string;
  persona: string;
}

// ---- Messages between the extension host and the webview ----

export type HostToWebview =
  | {
      type: 'init';
      meeting: Meeting;
      providers: ProviderInfo[];
      presets: PersonaPreset[];
      state: SessionState;
      hasWorkspace: boolean;
    }
  | { type: 'meeting'; meeting: Meeting }
  | { type: 'state'; state: SessionState }
  | { type: 'providers'; providers: ProviderInfo[] }
  | { type: 'turnStart'; messageId: string; participantId: string; kind: TurnKind; round: number }
  | { type: 'delta'; messageId: string; text: string }
  | { type: 'reset'; messageId: string }
  | { type: 'turnEnd'; messageId: string }
  | { type: 'attachments'; attachments: Attachment[] }
  | { type: 'toast'; level: 'info' | 'error'; text: string };

export type WebviewToHost =
  | { type: 'ready' }
  | { type: 'updateDraft'; meeting: Meeting }
  | { type: 'start'; meeting: Meeting }
  | { type: 'send'; text: string }
  | { type: 'continue' }
  | { type: 'pause' }
  | { type: 'stop' }
  | { type: 'conclude' }
  | { type: 'ask'; participantId: string }
  | { type: 'retry'; messageId: string }
  | { type: 'reopen' }
  | { type: 'exportMinutes' }
  | { type: 'copyText'; text: string }
  | { type: 'attachFiles' }
  | { type: 'attachSelection' }
  | { type: 'refreshProviders' }
  | { type: 'testParticipant'; participant: Participant }
  | { type: 'editSetup' }
  | { type: 'duplicate' };
