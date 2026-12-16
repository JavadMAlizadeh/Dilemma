// Types shared by the extension host and the webview. Keep this file free of
// Node and VS Code imports: the webview bundle includes it too.

/** The three providers Dilemma knows by itself. */
export type BuiltinProviderId = 'claude' | 'codex' | 'antigravity';

export const BUILTIN_PROVIDER_IDS: BuiltinProviderId[] = ['claude', 'codex', 'antigravity'];

/** A built-in provider, or one the user added ("vscode:copilot", "cli:ollama"). */
export type ProviderId = string;

/** How a provider the user added runs its turns. */
export type CustomProviderKind = 'vscode' | 'command';

/** A provider the user added, as stored in the dilemma.customProviders setting. */
export interface CustomProviderConfig {
  id: string;
  kind: CustomProviderKind;
  /** Name shown in Dilemma, e.g. "GitHub Copilot". */
  label: string;
  /** kind "vscode": the language-model vendor, e.g. "copilot". */
  vendor?: string;
  /** kind "command": the command line; {model} and {prompt} are filled in. */
  command?: string;
  /** kind "command": model ids to offer. */
  models?: string[];
  color?: string;
}

export interface ModelOption {
  /** Value passed to the CLI's model flag. Empty string means "the CLI's own default". */
  id: string;
  label: string;
  description?: string;
  /** Reasoning-effort levels this model supports, when the provider tells us. */
  efforts?: string[];
  /** Short name for an invitee's default name, e.g. "Opus 5.5" in "Claude - Opus 5.5". */
  name?: string;
}

export interface ProviderInfo {
  id: ProviderId;
  /** Product name, e.g. "Claude Code". */
  label: string;
  /** Who makes the models, e.g. "Anthropic". */
  vendor: string;
  /** Brand word that starts an invitee's default name, e.g. "Claude". */
  brand: string;
  color: string;
  /** Built in, or added by the user (and so removable). */
  kind: 'builtin' | CustomProviderKind;
  /** Invitees on this provider can open files in the meeting's folders. */
  fileAccess: boolean;
  /** Signed in to the provider's account; undefined when Dilemma can't tell. */
  signedIn?: boolean;
  /** How it is signed in, e.g. "ChatGPT" or "Claude Pro" (never the email). */
  account?: string;
  /** Dilemma can sign in and out through the provider's CLI. */
  canSignIn?: boolean;
  available: boolean;
  version?: string;
  binaryPath?: string;
  error?: string;
  models: ModelOption[];
  /** Reasoning-effort levels the CLI accepts. */
  efforts: string[];
  /** The model "Default" stands for, when its entry was dropped as a duplicate. */
  defaultModel?: string;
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
  /** After each round and the conclusion, have the chair's model map who agrees with whom. */
  trackAlignment: boolean;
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
  /** On the human's remarks: names of the files attached with it (their text is in Meeting.attachments). */
  attachments?: string[];
}

/** A folder the invitees may open and search, read-only. */
export type FolderPath = string;

export interface Attachment {
  name: string;
  path: string;
  content: string;
  truncated?: boolean;
}

export type MeetingStatus = 'draft' | 'active' | 'concluded';

/** A position several participants can share, e.g. "TypeScript now, Rust later". */
export interface AlignmentGroup {
  /** Stable across snapshots of one meeting ("G1", "G2", ...), so a position keeps its color. */
  key: string;
  label: string;
}

export interface AlignmentPosition {
  participantId: string;
  /** Group key, or null when the participant hasn't taken a position. */
  group: string | null;
  /** The participant's position in a few words. */
  stance: string;
  /** 0-100, stated or estimated. */
  confidence?: number;
}

/** Where everyone stood at the end of one round, or after the conclusion. */
export interface AlignmentSnapshot {
  /** "r1", "r2", ... or "final". */
  stage: string;
  /** Round number; for the final snapshot, the last round. */
  round: number;
  ts: number;
  /** Participant whose model did the analysis. */
  analystId: string;
  model?: string;
  /** Set when the analysis failed; the other fields are then empty. */
  error?: string;
  groups: AlignmentGroup[];
  positions: AlignmentPosition[];
  /** Pairwise agreement, 0-100, between participants who took a position. */
  agreement: { a: string; b: string; score: number }[];
  /** Final snapshot only: how closely each participant's position matches the decision, 0-100. */
  decision?: { participantId: string; score: number }[];
  /** Mean pairwise agreement, 0-100. */
  consensus?: number;
  /** One sentence: where they overlap and where they split. */
  summary: string;
}

export interface Meeting {
  id: string;
  title: string;
  /** The dilemma or question on the table. */
  agenda: string;
  /** Optional background the invitees should know. */
  context: string;
  attachments: Attachment[];
  /** Folders every invitee may open and search, read-only. */
  folders: FolderPath[];
  participants: Participant[];
  settings: MeetingSettings;
  messages: MeetingMessage[];
  status: MeetingStatus;
  /** Number of the current (or last started) discussion round. */
  round: number;
  conclusion?: string;
  /** One snapshot per round, plus "final" after the conclusion. */
  alignment?: AlignmentSnapshot[];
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
  /** Alignment snapshots being worked out ("r2", "final"). */
  analyzing: string[];
}

export interface LiveTurn {
  messageId: string;
  participantId: string;
  kind: TurnKind;
  text: string;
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
      /** The turn being spoken right now, so a reopened view can show it. */
      live?: LiveTurn;
    }
  | { type: 'meeting'; meeting: Meeting }
  | { type: 'state'; state: SessionState }
  | { type: 'providers'; providers: ProviderInfo[] }
  | { type: 'turnStart'; messageId: string; participantId: string; kind: TurnKind; round: number }
  | { type: 'delta'; messageId: string; text: string }
  | { type: 'reset'; messageId: string }
  | { type: 'turnEnd'; messageId: string }
  | { type: 'attachments'; attachments: Attachment[] }
  | { type: 'folders'; folders: FolderPath[] }
  | { type: 'toast'; level: 'info' | 'error'; text: string };

/** What can change in a meeting that has started. */
export interface MeetingPatch {
  title?: string;
  settings?: Partial<MeetingSettings>;
  folders?: FolderPath[];
}

export type WebviewToHost =
  | { type: 'ready' }
  | { type: 'updateDraft'; meeting: Meeting }
  | { type: 'start'; meeting: Meeting }
  /** A remark, with files to attach for everyone from now on. */
  | { type: 'send'; text: string; attachments?: Attachment[] }
  /** Change a meeting that has started: settings, title, folders. */
  | { type: 'configure'; patch: MeetingPatch }
  /** Files or folders dropped on the view (VS Code URIs): files are attached, folders shared. */
  | { type: 'attachUris'; uris: string[] }
  | { type: 'history' }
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
  | { type: 'addFolders' }
  | { type: 'addProvider' }
  | { type: 'removeProvider'; id: string }
  | { type: 'manageProvider'; id: string }
  | { type: 'refreshProviders' }
  | { type: 'testParticipant'; participant: Participant }
  | { type: 'analyze'; stage?: string }
  | { type: 'editSetup' }
  | { type: 'newMeeting' }
  | { type: 'duplicate' };
