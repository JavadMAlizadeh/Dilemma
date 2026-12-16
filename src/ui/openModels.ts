// The Models window's side in the extension host: Ollama's state, the catalogs,
// downloads, and installing Ollama.

import * as os from 'node:os';
import * as vscode from 'vscode';
import { formatBytes } from '../shared/models';
import type { CatalogModel, CatalogSource, CatalogVariant, ModelsState } from '../shared/types';
import { which } from '../providers/binaries';
import { huggingFaceVariants, libraryVariants, searchHuggingFace, searchLibrary } from '../providers/ollama/catalog';
import type { OllamaService } from '../providers/ollama/service';
import type { Logger } from '../providers/types';

export interface OpenModelsDeps {
  /** Ollama is one of Dilemma's providers. */
  providerAdded(): boolean;
  /** Adds Ollama to the providers. */
  addProvider(): Promise<void>;
}

export class OpenModels implements vscode.Disposable {
  private last?: ModelsState;
  private readonly listeners = new Set<(state: ModelsState) => void>();
  private readonly off: () => void;
  private installWatch?: NodeJS.Timeout;

  constructor(
    readonly service: OllamaService,
    private readonly deps: OpenModelsDeps,
    private readonly log: Logger,
  ) {
    this.off = service.onChange((what) => {
      if (what === 'downloads' && this.last) {
        this.last = { ...this.last, downloads: service.downloadList() };
        this.emit(this.last);
      } else void this.refresh();
    });
  }

  onChange(fn: (state: ModelsState) => void): () => void {
    this.listeners.add(fn);
    return () => this.listeners.delete(fn);
  }

  private emit(state: ModelsState): void {
    for (const fn of this.listeners) fn(state);
  }

  /** Ollama's state and models, looked up again. Ollama becomes a provider once it has a model. */
  async state(): Promise<ModelsState> {
    const ollama = await this.service.status();
    const installed = ollama.running ? await this.service.installed().catch(() => []) : [];
    if (installed.length && !this.deps.providerAdded()) await this.deps.addProvider();
    this.last = {
      ollama,
      memoryBytes: os.totalmem(),
      installed,
      downloads: this.service.downloadList(),
      providerAdded: this.deps.providerAdded(),
    };
    return this.last;
  }

  async refresh(): Promise<void> {
    this.emit(await this.state());
  }

  search(source: CatalogSource, query: string): Promise<CatalogModel[]> {
    return source === 'library' ? searchLibrary(query) : searchHuggingFace(query);
  }

  async variants(source: CatalogSource, id: string): Promise<{ items: CatalogVariant[]; note?: string }> {
    return source === 'library' ? { items: await libraryVariants(id) } : huggingFaceVariants(id);
  }

  pull(name: string): void {
    this.service.pull(name);
  }

  cancel(name: string): void {
    this.service.cancel(name);
  }

  async remove(name: string): Promise<void> {
    const size = this.last?.installed.find((m) => m.name === name)?.sizeBytes;
    const answer = await vscode.window.showWarningMessage(
      `Delete ${name}?`,
      { modal: true, detail: `This removes it from Ollama on this computer${size ? ` and frees ${formatBytes(size)}` : ''}. Invitees that use it will need another model.` },
      'Delete',
    );
    if (answer !== 'Delete') return;
    await this.service.remove(name);
  }

  async start(): Promise<void> {
    try {
      await this.service.ensureRunning();
    } catch (err) {
      void vscode.window.showErrorMessage(err instanceof Error ? err.message : String(err));
    }
    await this.refresh();
  }

  /** Installs Ollama in a terminal you can watch (or opens its download page), then picks it up. */
  async install(): Promise<void> {
    const platform = process.platform;
    type Choice = vscode.MessageItem & { run: () => void };
    const choices: Choice[] = [];
    const terminal = (name: string, command: string) => () => {
      const t = vscode.window.createTerminal({ name, message: 'Dilemma: installing Ollama. Dilemma notices when it is done; this terminal can be closed afterwards.' });
      t.show();
      t.sendText(command);
      this.watchInstall();
    };
    if (platform === 'darwin' && which('brew')) choices.push({ title: 'Install with Homebrew', run: terminal('Install Ollama', 'brew install ollama') });
    if (platform === 'linux') choices.push({ title: 'Run the install script', run: terminal('Install Ollama', 'curl -fsSL https://ollama.com/install.sh | sh') });
    if (platform === 'win32' && which('winget')) {
      choices.push({ title: 'Install with winget', run: terminal('Install Ollama', 'winget install --id Ollama.Ollama -e --accept-source-agreements --accept-package-agreements') });
    }
    choices.push({
      title: 'Open the download page',
      run: () => {
        void vscode.env.openExternal(vscode.Uri.parse('https://ollama.com/download'));
        this.watchInstall();
      },
    });
    const how =
      platform === 'linux'
        ? 'The script is Ollama’s official installer (ollama.com/install.sh); it asks for your password to install system-wide.'
        : platform === 'darwin' && which('brew')
          ? 'Homebrew installs the ollama command; Dilemma starts its server when a meeting needs it. Or get the Ollama app from its download page.'
          : 'Get the installer from ollama.com, run it, and come back.';
    const pick = await vscode.window.showInformationMessage(
      'Install Ollama?',
      { modal: true, detail: `Dilemma runs open models through Ollama, a free program that downloads and runs them on this computer. ${how}` },
      ...choices,
    );
    pick?.run();
  }

  /** Looks for Ollama every few seconds for 15 minutes after an install began. */
  private watchInstall(): void {
    if (this.installWatch) clearInterval(this.installWatch);
    const started = Date.now();
    this.installWatch = setInterval(async () => {
      const found = !!this.service.binary() || (await this.service.client().version()) !== undefined;
      if (found || Date.now() - started > 15 * 60_000) {
        clearInterval(this.installWatch);
        this.installWatch = undefined;
        if (found) {
          this.log.info('Ollama is installed.');
          await this.service.ensureRunning().catch(() => undefined);
          void vscode.window.showInformationMessage('Ollama is installed. Pick a model to download in the Models window.');
        }
        await this.refresh();
      }
    }, 3000);
  }

  dispose(): void {
    this.off();
    if (this.installWatch) clearInterval(this.installWatch);
    this.service.dispose();
  }
}
