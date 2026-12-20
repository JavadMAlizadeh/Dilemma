// Types shared by the extension host and the webview. Keep this file free of
// Node and VS Code imports: the webview bundle includes it too.

/** The three providers Dilemma knows by itself. */
export type BuiltinProviderId = 'claude' | 'codex' | 'antigravity';

export const BUILTIN_PROVIDER_IDS: BuiltinProviderId[] = ['claude', 'codex', 'antigravity'];

/** A built-in provider, or one the user added ("vscode:copilot", "cli:ollama"). */
export type ProviderId = string;

/** How a provider the user added runs its turns. */
export type CustomProviderKind = 'vscode' | 'command' | 'ollama' | 'agent';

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
  /** kind "agent": which agent CLI, e.g. "grok" (see AGENT_PRESETS). */
  preset?: string;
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
  /** False when this model can't open files although its provider can (an open model without tool support). */
  fileAccess?: boolean;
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
  /** Sits out the rounds and closing statements until unmuted; still answers @mentions. */
  muted?: boolean;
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
  /**
   * Round 1 is blind: every member answers without seeing anyone else's answer, the human first
   * (when they take the floor between rounds). Off: members speak in turn and see earlier answers.
   * Optional so the frozen benchmark harness (scripts/bench.ts, which leaves it out) keeps the
   * in-turn behaviour of 1.0.x; new and stored meetings always have it (defaultSettings).
   */
  blindFirstRound?: boolean;
  /**
   * When everyone gave the same answer in the blind round (by the chair's map of round 1), the meeting
   * stops and offers to skip the discussion and go straight to the conclusion; the human can still
   * start the discussion. Needs blindFirstRound and trackAlignment. Optional for the same reason.
   */
  skipWhenAgreed?: boolean;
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
  /** Given in a blind round, without seeing anyone else's answer in it. */
  blind?: boolean;
  /** On error messages: the turn to run again when the user presses Retry. */
  retry?: { participantId: string; turnKind: TurnKind; blind?: boolean };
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
  /** Round 1 is blind and waits for the human's own answer (or Continue, to skip it). */
  blindAnswerDue: boolean;
  /**
   * Everyone answered the blind round alike: the meeting offers to skip the discussion. The position
   * they share, in the chair's words (its map of round 1, an estimate).
   */
  skipOffer?: { position: string; count: number };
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

// ---- Open models (Ollama) ----

/** Where the open models come from: Ollama's library, GGUF files on Hugging Face, or Ollama's cloud. */
export type CatalogSource = 'library' | 'hf' | 'cloud';

export interface OllamaStatus {
  /** The ollama program was found on this computer. */
  installed: boolean;
  /** Its server answers. */
  running: boolean;
  version?: string;
  url: string;
  /** The server is on this computer, so Dilemma can start it. */
  local: boolean;
  /** Why it isn't running, when Dilemma tried to start it. */
  error?: string;
}

/** A model Ollama has on disk. */
export interface LocalModel {
  /** Ollama's name for it, e.g. "qwen3:8b" or "hf.co/unsloth/Qwen3-8B-GGUF:Q4_K_M". */
  name: string;
  /** Short name, e.g. "Qwen3 8B". */
  label: string;
  sizeBytes: number;
  parameterSize?: string;
  quantization?: string;
  /** What Ollama says it can do: completion, tools, thinking, vision, embedding... */
  capabilities: string[];
  contextLength?: number;
}

export interface ModelDownload {
  name: string;
  /** Ollama's latest status line, e.g. "pulling manifest" or "verifying sha256 digest". */
  status: string;
  completed: number;
  total: number;
  error?: string;
}

export interface ModelsState {
  ollama: OllamaStatus;
  /** Memory of this computer, for telling which models fit. */
  memoryBytes: number;
  installed: LocalModel[];
  downloads: ModelDownload[];
  /** Ollama is one of Dilemma's providers. */
  providerAdded: boolean;
  cloud: CloudState;
}

/** Ollama's cloud models: they run on ollama.com through the Ollama on this computer. */
export interface CloudState {
  /** Signed in to ollama.com; undefined while Ollama isn't running. */
  signedIn?: boolean;
  /** The ollama.com plan, e.g. "free" (never the account's name or email). */
  plan?: string;
  /** Cloud models added to Dilemma, by their local name ("kimi-k3:cloud"). */
  added: string[];
}

/** A model in a catalog: one Ollama library entry, or one Hugging Face repository. */
export interface CatalogModel {
  source: CatalogSource;
  /** Library name ("qwen3") or repository ("unsloth/Qwen3-8B-GGUF"). */
  id: string;
  description?: string;
  capabilities: string[];
  /** Library: the sizes it comes in ("8b", "32b"). */
  sizes: string[];
  /** Cloud: the size of its weights on Ollama's servers. */
  sizeBytes?: number;
  downloads?: number;
  likes?: number;
  /** When it was last updated, as the catalog words it ("2 months ago"). */
  updated?: string;
}

/** One download of a catalog model: a library tag or one quantization of a GGUF repository. */
export interface CatalogVariant {
  /** What Ollama pulls, e.g. "qwen3:8b" or "hf.co/unsloth/Qwen3-8B-GGUF:Q4_K_M". */
  pull: string;
  label: string;
  sizeBytes?: number;
  /** "256K context window", "Text, Image input"... */
  detail?: string;
  /** The variant the catalog points to by default (the library's "latest", or Q4_K_M). */
  recommended?: boolean;
  /** The file is split into this many parts. */
  parts?: number;
  /** The same model in another precision or format ("8b-q8_0"), shown on request. */
  more?: boolean;
}

/** A meeting in the Meetings window. */
export interface HistoryItem {
  id: string;
  title: string;
  /** A turn is running in it right now. */
  running: boolean;
  status: MeetingStatus;
  /** "concluded", "round 2", "draft"… */
  statusText: string;
  updatedAt: number;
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
      /** Leave the Meetings page open (a meeting deleted from it was replaced); otherwise showing a meeting closes it. */
      keepPage?: boolean;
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
  | { type: 'toast'; level: 'info' | 'error'; text: string }
  | { type: 'models'; state: ModelsState }
  | { type: 'catalog'; source: CatalogSource; query: string; items?: CatalogModel[]; error?: string }
  | { type: 'variants'; source: CatalogSource; id: string; items?: CatalogVariant[]; note?: string; error?: string }
  /** Open the Models window; from: what the back arrow returns to. */
  | { type: 'openModels'; from?: 'addProvider' }
  /** The meetings, newest first, for the Meetings window. */
  | { type: 'history'; items: HistoryItem[] }
  /** Open the Meetings window (the clock in the view's title bar). */
  | { type: 'openHistory' };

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
  /** Send the meetings for the Meetings window. */
  | { type: 'history' }
  | { type: 'openMeeting'; id: string }
  | { type: 'renameMeeting'; id: string }
  | { type: 'exportMeeting'; id: string }
  | { type: 'deleteMeeting'; id: string }
  | { type: 'deleteMeetings'; ids: string[] }
  | { type: 'continue' }
  | { type: 'pause' }
  | { type: 'stop' }
  | { type: 'conclude' }
  /** Take the offer to skip the discussion (everyone answered the blind round alike). */
  | { type: 'skipToConclusion' }
  | { type: 'ask'; participantId: string }
  | { type: 'mute'; participantId: string; muted: boolean }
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
  | { type: 'duplicate' }
  /** The Models window opened: send the models state. */
  | { type: 'modelsOpen' }
  | { type: 'modelSearch'; source: CatalogSource; query: string }
  | { type: 'modelVariants'; source: CatalogSource; id: string }
  | { type: 'modelPull'; name: string }
  | { type: 'modelCancel'; name: string }
  | { type: 'modelDelete'; name: string }
  | { type: 'ollamaInstall' }
  | { type: 'ollamaStart' }
  /** Ollama's cloud: sign in or out of ollama.com, add or remove a cloud model. */
  | { type: 'cloudSignIn' }
  | { type: 'cloudSignOut' }
  | { type: 'cloudAdd'; name: string }
  | { type: 'cloudRemove'; name: string }
  | { type: 'openUrl'; url: string };
