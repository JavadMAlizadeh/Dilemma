import { PROVIDER_META } from '../shared/presets';
import { BUILTIN_PROVIDER_IDS, type BuiltinProviderId, type ModelOption, type CustomProviderConfig, type CustomProviderKind, type ProviderInfo } from '../shared/types';
import { AgentCliAdapter } from './agents/adapter';
import { AntigravityAdapter } from './antigravity';
import { ClaudeAdapter } from './claude';
import { CodexAdapter } from './codex';
import { CommandAdapter } from './command';
import {
  TurnError,
  type Logger,
  type ProviderAdapter,
  type ProviderDetection,
  type ProviderMeta,
  type ProviderSettings,
  type TurnRequest,
  type TurnResult,
} from './types';

/**
 * A model list without repeats: "Default (gpt-6.3-astra)" goes when GPT-6.3-Astra is
 * listed too (defaultModel says which model it stood for), and so does any second
 * entry with the same label.
 */
export function withoutDuplicates(models: ModelOption[]): { models: ModelOption[]; defaultModel?: string } {
  const def = models.find((m) => m.id === '');
  const inner = def ? /^Default \((.+)\)$/.exec(def.label)?.[1] : undefined;
  const target = inner ? models.find((m) => m.id === inner && m !== def) : undefined;
  const seen = new Set<string>();
  const out = models.filter((m) => {
    if (target && m === def) return false;
    const key = m.label.trim().toLowerCase();
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });
  return { models: out, defaultModel: target?.id };
}

/** Makes the adapter for a provider the user added. */
export type AdapterFactory = (cfg: CustomProviderConfig, index: number, log: Logger) => ProviderAdapter;

/** Finds the providers (the three CLIs and any the user added), lists their models and runs meeting turns on them. */
export class ProviderRegistry {
  private readonly builtins: Record<BuiltinProviderId, ProviderAdapter>;
  private adapters = new Map<string, ProviderAdapter>();
  private readonly detections = new Map<string, ProviderDetection>();
  private loading?: Promise<ProviderInfo[]>;
  private readonly factories: Partial<Record<CustomProviderKind, AdapterFactory>>;

  constructor(
    private readonly settings: () => ProviderSettings,
    private readonly log: Logger,
    /** Adapters for kinds that need VS Code (the language model API); command-line tools are built in. */
    factories: Partial<Record<CustomProviderKind, AdapterFactory>> = {},
  ) {
    this.builtins = {
      claude: new ClaudeAdapter(settings, log),
      codex: new CodexAdapter(settings, log),
      antigravity: new AntigravityAdapter(settings, log),
    };
    this.factories = {
      command: (cfg, i, l) => new CommandAdapter(cfg, i, l),
      agent: (cfg, i, l) => new AgentCliAdapter(cfg, i, l),
      ...factories,
    };
  }

  /** Provider status and model lists. Cached; pass force to look again. */
  info(force = false): Promise<ProviderInfo[]> {
    if (!this.loading || force) {
      this.loading = this.load();
      // A failed lookup must not stick.
      this.loading.catch(() => (this.loading = undefined));
    }
    return this.loading;
  }

  invalidate(): void {
    this.loading = undefined;
  }

  private currentAdapters(): ProviderAdapter[] {
    const hidden = new Set(this.settings().hidden);
    const list: ProviderAdapter[] = BUILTIN_PROVIDER_IDS.filter((id) => !hidden.has(id)).map((id) => this.builtins[id]);
    const seen = new Set<string>(BUILTIN_PROVIDER_IDS);
    this.settings().custom.forEach((cfg, i) => {
      const make = this.factories[cfg.kind];
      if (!make || seen.has(cfg.id)) return;
      seen.add(cfg.id);
      list.push(make(cfg, i, this.log));
    });
    this.adapters = new Map(list.map((a) => [a.id, a]));
    return list;
  }

  private metaOf(adapter: ProviderAdapter): ProviderMeta {
    if (adapter.meta) return adapter.meta;
    const m = PROVIDER_META[adapter.id as BuiltinProviderId];
    return { label: m.label, vendor: m.vendor, brand: m.brand, color: m.color, kind: 'builtin', fileAccess: true };
  }

  private load(): Promise<ProviderInfo[]> {
    return Promise.all(
      this.currentAdapters().map(async (adapter): Promise<ProviderInfo> => {
        const det: ProviderDetection = await adapter
          .detect()
          .catch((err) => ({ available: false, error: err instanceof Error ? err.message : String(err) }));
        const meta = this.metaOf(adapter);
        // Signed out counts as unavailable, so a meeting can't seat it until you sign in.
        let auth: { signedIn: boolean; detail?: string } | undefined;
        if (det.available && det.binaryPath && adapter.auth?.status) {
          auth = await adapter.auth.status(det.binaryPath).catch((err) => {
            this.log.warn(`Could not check the ${meta.label} sign-in: ${err instanceof Error ? err.message : String(err)}`);
            return undefined;
          });
          if (auth && !auth.signedIn) {
            det.available = false;
            det.error = `You're signed out of ${meta.label}. Click ${meta.brand} at the top of the setup to sign in.`;
          }
        }
        this.detections.set(adapter.id, det);
        const { models, defaultModel } = withoutDuplicates(await adapter.listModels(det.binaryPath).catch(() => []));
        const sug = adapter.suggested(models);
        return {
          id: adapter.id,
          ...meta,
          available: det.available,
          version: det.version,
          binaryPath: det.binaryPath,
          error: det.error,
          signedIn: auth?.signedIn,
          account: auth?.detail,
          canSignIn: !!adapter.auth && !!det.binaryPath,
          defaultModel,
          models,
          efforts: adapter.efforts,
          suggestedModel: sug.model,
          suggestedEffort: sug.effort,
        };
      }),
    );
  }

  /** The CLI and arguments that sign in to or out of a provider, if it supports that. */
  authCommand(id: string, action: 'login' | 'logout'): { bin: string; args: string[]; dropEnv: string[] } | undefined {
    const adapter = this.adapters.get(id);
    const bin = this.detections.get(id)?.binaryPath;
    const args = action === 'login' ? adapter?.auth?.loginArgs : adapter?.auth?.logoutArgs;
    if (!adapter?.auth || !bin || !args) return undefined;
    return { bin, args, dropEnv: adapter.auth.dropEnv() };
  }

  /** Whether a provider is signed in right now (undefined if it can't tell). */
  async signedIn(id: string): Promise<boolean | undefined> {
    const adapter = this.adapters.get(id);
    const bin = this.detections.get(id)?.binaryPath;
    if (!adapter?.auth?.status || !bin) return undefined;
    return adapter.auth.status(bin).then((s) => s.signedIn, () => undefined);
  }

  async runTurn(id: string, req: TurnRequest): Promise<TurnResult> {
    if (!this.adapters.has(id) || !this.detections.has(id)) await this.info();
    const adapter = this.adapters.get(id);
    if (!adapter) throw new TurnError(`The provider "${id}" is no longer set up in Dilemma. Pick another provider for this invitee.`);
    const det = this.detections.get(id);
    const label = this.metaOf(adapter).label;
    if (!det?.available) throw new TurnError(`${label} isn't available: ${det?.error ?? 'it was not found.'}`);
    return adapter.runTurn(det.binaryPath ?? '', req);
  }
}
