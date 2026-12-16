// The Models window's side in the extension host: Ollama's state, the catalogs,
// downloads, and installing Ollama.

import * as os from 'node:os';
import * as vscode from 'vscode';
import { formatBytes, isCloudName } from '../shared/models';
import type { CatalogModel, CatalogSource, CatalogVariant, ModelsState } from '../shared/types';
import { which } from '../providers/binaries';
import { huggingFaceVariants, libraryVariants, searchCloud, searchHuggingFace, searchLibrary } from '../providers/ollama/catalog';
import { childEnv, runProcess } from '../providers/process';
import { browserSignIn } from './signIn';
import type { OllamaService } from '../providers/ollama/service';
import type { Logger } from '../providers/types';

export interface OpenModelsDeps {
  /** Ollama is one of Dilemma's providers. */
  providerAdded(): boolean;
  /** Adds Ollama to the providers. */
  addProvider(): Promise<void>;
  /** Saves the cloud models added to Dilemma (dilemma.ollama.cloudModels). */
  setCloudModels(names: string[]): Promise<void>;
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
    const added = this.service.settings().cloudModels;
    if ((installed.length || added.length) && !this.deps.providerAdded()) await this.deps.addProvider();
    const account = ollama.running ? await this.service.cloudAccount() : undefined;
    this.last = {
      ollama,
      memoryBytes: os.totalmem(),
      installed,
      downloads: this.service.downloadList(),
      providerAdded: this.deps.providerAdded(),
      cloud: { signedIn: account?.signedIn, plan: account?.signedIn ? account.plan : undefined, added },
    };
    return this.last;
  }

  async refresh(): Promise<void> {
    this.emit(await this.state());
  }

  search(source: CatalogSource, query: string): Promise<CatalogModel[]> {
    return source === 'library' ? searchLibrary(query) : source === 'cloud' ? searchCloud(query) : searchHuggingFace(query);
  }

  /** Adds a cloud model to Dilemma's list, or takes it off. Nothing is downloaded or deleted. */
  async setCloud(name: string, add: boolean): Promise<void> {
    if (!isCloudName(name)) return;
    const current = this.service.settings().cloudModels;
    const next = add ? [...current.filter((n) => n !== name), name] : current.filter((n) => n !== name);
    await this.deps.setCloudModels(next);
    if (add && !this.deps.providerAdded()) await this.deps.addProvider();
    await this.refresh();
  }

  /**
   * Signs this Ollama in to ollama.com in the browser: Ollama gives the sign-in page,
   * Dilemma asks before opening it, and Ollama keeps the sign-in. Dilemma stores nothing.
   */
  async signIn(): Promise<void> {
    const bin = this.service.binary();
    await this.service.ensureRunning().catch(() => undefined);
    const account = await this.service.cloudAccount();
    if (account?.signedIn) {
      await this.refresh();
      return;
    }
    if (!account && !bin) {
      void vscode.window.showErrorMessage('Install Ollama first: its cloud models run through the Ollama on this computer.');
      return;
    }
    const done = await browserSignIn(
      {
        label: 'Ollama',
        account: 'your ollama.com account',
        url: account?.signedIn === false ? account.signinUrl : undefined,
        command: bin ? { bin, args: ['signin'], dropEnv: [] } : undefined,
        check: async () => (await this.service.cloudAccount())?.signedIn,
      },
      this.log,
    );
    if (done) void vscode.window.showInformationMessage('Signed in to Ollama. Its cloud models are ready to add.');
    await this.refresh();
  }

  async signOut(): Promise<void> {
    const bin = this.service.binary();
    if (!bin) return;
    const answer = await vscode.window.showWarningMessage(
      'Sign out of Ollama?',
      { modal: true, detail: "This signs the Ollama on this computer out of ollama.com. Invitees on cloud models can't speak until you sign in again; models on this computer keep working." },
      'Sign Out',
    );
    if (answer !== 'Sign Out') return;
    const r = await runProcess({ bin, args: ['signout'], cwd: os.tmpdir(), env: childEnv(), timeoutMs: 30_000 });
    if (r.code !== 0) this.log.warn(`ollama signout exited with code ${r.code}.`);
    await this.refresh();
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
