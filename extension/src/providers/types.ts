import type { BuiltinProviderId, CustomProviderConfig, ModelOption, ProviderInfo } from '../shared/types';

export interface Logger {
  info(message: string): void;
  warn(message: string): void;
  error(message: string): void;
}

export interface TurnRequest {
  systemPrompt: string;
  prompt: string;
  /** Model id; empty for the CLI's default. */
  model: string;
  /** Reasoning effort; empty for the default. */
  effort: string;
  /** Working directory: the first readable folder, or an empty room folder. */
  cwd: string;
  /** Folders the invitee may open and search, read-only. Empty: no file access at all. */
  folders: string[];
  signal: AbortSignal;
  timeoutMs: number;
  /**
   * The answer must be one JSON value of this shape (a JSON Schema). Providers that can
   * hold a model to a schema do (Ollama); the others go by the prompt alone.
   */
  jsonSchema?: object;
  onDelta?(text: string): void;
  /** The text streamed so far was a preamble; start over. */
  onReset?(): void;
  onActivity?(label: string): void;
}

export interface TurnResult {
  text: string;
  model?: string;
  tokens?: number;
  costUsd?: number;
}

export interface ProviderDetection {
  available: boolean;
  binaryPath?: string;
  version?: string;
  error?: string;
}

export interface ProviderSettings {
  paths: Record<BuiltinProviderId, string>;
  extraModels: Record<BuiltinProviderId, string[]>;
  /** Run Claude turns on the Claude Code login, ignoring ANTHROPIC_API_KEY / ANTHROPIC_AUTH_TOKEN. */
  claudeUseLogin: boolean;
  codexIsolateUserConfig: boolean;
  antigravityCleanUp: boolean;
  /** Install folders of the provider extensions, as VS Code reports them. */
  extensionPaths: Partial<Record<BuiltinProviderId, string>>;
  /** Providers the user added. */
  custom: CustomProviderConfig[];
  /** Built-in providers the user removed from Dilemma. */
  hidden: string[];
}

/** How a provider presents itself in Dilemma. */
export type ProviderMeta = Pick<ProviderInfo, 'label' | 'vendor' | 'brand' | 'color' | 'kind' | 'fileAccess'>;

export interface AuthState {
  signedIn: boolean;
  /** How it is signed in, without the email address. */
  detail?: string;
}

/** Sign-in support through the provider's CLI. */
export interface ProviderAuth {
  /** Absent when the CLI can't tell; Dilemma then doesn't know whether it is signed in. */
  status?(bin: string): Promise<AuthState>;
  /** Arguments that start an interactive sign-in (run in a terminal). */
  loginArgs: string[];
  /** Absent when the CLI has no sign-out command. */
  logoutArgs?: string[];
  /** Environment variables to remove for these commands. */
  dropEnv(): string[];
}

/** Removes email addresses from a status line. */
export function withoutEmail(s: string): string {
  return s.replace(/\s*\S+@\S+/g, '').replace(/\s+/g, ' ').trim();
}

export interface ProviderAdapter {
  readonly id: string;
  readonly efforts: string[];
  /** Set for providers the user added; built-ins take theirs from PROVIDER_META. */
  readonly meta?: ProviderMeta;
  readonly auth?: ProviderAuth;
  detect(): Promise<ProviderDetection>;
  listModels(binaryPath: string | undefined): Promise<ModelOption[]>;
  suggested(models: ModelOption[]): { model: string; effort: string };
  runTurn(binaryPath: string, req: TurnRequest): Promise<TurnResult>;
}

export class TurnError extends Error {
  constructor(
    message: string,
    readonly detail?: string,
  ) {
    super(message);
    this.name = 'TurnError';
  }
}

export class TurnAborted extends Error {
  constructor() {
    super('The turn was stopped.');
    this.name = 'TurnAborted';
  }
}

export function withExtras(models: ModelOption[], extras: string[]): ModelOption[] {
  const seen = new Set(models.map((m) => m.id));
  const out = [...models];
  for (const raw of extras) {
    const id = raw.trim();
    if (id && !seen.has(id)) {
      seen.add(id);
      out.push({ id, label: id, description: 'From your Dilemma settings' });
    }
  }
  return out;
}

export function shorten(s: string, max = 60): string {
  const one = s.replace(/\s+/g, ' ').trim();
  return one.length > max ? one.slice(0, max - 1) + '…' : one;
}
