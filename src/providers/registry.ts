import { PROVIDER_META } from '../shared/presets';
import { PROVIDER_IDS, type ProviderId, type ProviderInfo } from '../shared/types';
import { AntigravityAdapter } from './antigravity';
import { ClaudeAdapter } from './claude';
import { CodexAdapter } from './codex';
import {
  TurnError,
  type Logger,
  type ProviderAdapter,
  type ProviderDetection,
  type ProviderSettings,
  type TurnRequest,
  type TurnResult,
} from './types';

/** Finds the three CLIs, lists their models and runs meeting turns on them. */
export class ProviderRegistry {
  private readonly adapters: Record<ProviderId, ProviderAdapter>;
  private readonly detections = new Map<ProviderId, ProviderDetection>();
  private loading?: Promise<ProviderInfo[]>;

  constructor(settings: () => ProviderSettings, log: Logger) {
    this.adapters = {
      claude: new ClaudeAdapter(settings, log),
      codex: new CodexAdapter(settings, log),
      antigravity: new AntigravityAdapter(settings, log),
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

  private load(): Promise<ProviderInfo[]> {
    return Promise.all(
      PROVIDER_IDS.map(async (id): Promise<ProviderInfo> => {
        const adapter = this.adapters[id];
        const det: ProviderDetection = await adapter
          .detect()
          .catch((err) => ({ available: false, error: err instanceof Error ? err.message : String(err) }));
        this.detections.set(id, det);
        const models = await adapter.listModels(det.binaryPath).catch(() => []);
        const sug = adapter.suggested(models);
        return {
          id,
          label: PROVIDER_META[id].label,
          vendor: PROVIDER_META[id].vendor,
          available: det.available,
          version: det.version,
          binaryPath: det.binaryPath,
          error: det.error,
          models,
          efforts: adapter.efforts,
          suggestedModel: sug.model,
          suggestedEffort: sug.effort,
        };
      }),
    );
  }

  async runTurn(id: ProviderId, req: TurnRequest): Promise<TurnResult> {
    if (!this.detections.has(id)) await this.info();
    const det = this.detections.get(id);
    if (!det?.available || !det.binaryPath) {
      throw new TurnError(`${PROVIDER_META[id].label} isn't available: ${det?.error ?? 'its CLI was not found.'}`);
    }
    return this.adapters[id].runTurn(det.binaryPath, req);
  }
}
