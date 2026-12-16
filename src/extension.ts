import * as os from 'node:os';
import * as path from 'node:path';
import * as vscode from 'vscode';
import { createMeeting, duplicateMeeting, isBlankDraft } from './meeting/factory';
import { meetingToMarkdown } from './meeting/minutes';
import { displayTitle } from './meeting/prompts';
import { SessionManager } from './meeting/sessions';
import { MeetingStore } from './meeting/store';
import { splitCommand } from './providers/command';
import { expandHome, which } from './providers/binaries';
import { OLLAMA_PROVIDER_ID, OllamaAdapter, ollamaProviderConfig } from './providers/ollama/adapter';
import { OllamaService, type OllamaSettings } from './providers/ollama/service';
import { childEnv, runProcess } from './providers/process';
import { ProviderRegistry } from './providers/registry';
import type { Logger, ProviderSettings } from './providers/types';
import { languageModelVendors, vendorLabel, VsCodeLmAdapter } from './providers/vscodeLm';
import { BUILTIN_PROVIDER_IDS, type Attachment, type BuiltinProviderId, type CustomProviderConfig, type Meeting, type ProviderInfo } from './shared/types';
import { PROVIDER_META } from './shared/presets';
import { relativeTime, statusText } from './ui/format';
import { OpenModels } from './ui/openModels';
import { attachmentFromEditor, EditorTracker, MeetingView } from './ui/panel';

let sessionsRef: SessionManager | undefined;

/** The providers the user added, from the dilemma.customProviders setting; malformed entries are skipped. */
function readCustomProviders(): CustomProviderConfig[] {
  const raw = vscode.workspace.getConfiguration('dilemma').get<unknown[]>('customProviders') ?? [];
  const out: CustomProviderConfig[] = [];
  for (const r of raw) {
    const o = r as Partial<CustomProviderConfig> | null;
    if (!o || typeof o.id !== 'string' || !o.id || typeof o.label !== 'string' || !o.label.trim()) continue;
    if (o.kind === 'vscode' && typeof o.vendor === 'string' && o.vendor) {
      out.push({ id: o.id, kind: 'vscode', label: o.label.trim(), vendor: o.vendor, color: validColor(o.color) });
    } else if (o.kind === 'command' && typeof o.command === 'string' && o.command.trim()) {
      const models = Array.isArray(o.models) ? o.models.filter((m): m is string => typeof m === 'string' && m.trim() !== '') : [];
      out.push({ id: o.id, kind: 'command', label: o.label.trim(), command: o.command.trim(), models, color: validColor(o.color) });
    } else if (o.kind === 'ollama' && !out.some((c) => c.kind === 'ollama')) {
      out.push({ id: o.id, kind: 'ollama', label: o.label.trim(), color: validColor(o.color) });
    }
  }
  return out;
}

function readOllamaSettings(): OllamaSettings {
  const c = vscode.workspace.getConfiguration('dilemma');
  return {
    url: (c.get<string>('ollama.url') ?? '').trim(),
    path: (c.get<string>('ollama.path') ?? '').trim(),
    contextLength: Math.max(0, Math.round(c.get<number>('ollama.contextLength', 0) || 0)),
    keepAlive: (c.get<string>('ollama.keepAlive') ?? '10m').trim(),
  };
}

/** Built-in providers the user removed. */
function readHiddenProviders(): BuiltinProviderId[] {
  const raw = vscode.workspace.getConfiguration('dilemma').get<unknown[]>('hiddenProviders') ?? [];
  return BUILTIN_PROVIDER_IDS.filter((id) => raw.includes(id));
}

function validColor(c: unknown): string | undefined {
  return typeof c === 'string' && /^#[0-9a-f]{6}$/i.test(c) ? c : undefined;
}

function readProviderSettings(): ProviderSettings {
  const c = vscode.workspace.getConfiguration('dilemma');
  const text = (key: string) => (c.get<string>(key) ?? '').trim();
  const list = (key: string) => (c.get<unknown[]>(key) ?? []).filter((x): x is string => typeof x === 'string');
  return {
    paths: { claude: text('claude.path'), codex: text('codex.path'), antigravity: text('antigravity.path') },
    extraModels: {
      claude: list('claude.extraModels'),
      codex: list('codex.extraModels'),
      antigravity: list('antigravity.extraModels'),
    },
    claudeUseLogin: c.get<boolean>('claude.useLogin', true),
    codexIsolateUserConfig: c.get<boolean>('codex.isolateUserConfig', true),
    antigravityCleanUp: c.get<boolean>('antigravity.cleanUpConversations', true),
    extensionPaths: {
      claude: vscode.extensions.getExtension('anthropic.claude-code')?.extensionPath,
      codex: vscode.extensions.getExtension('openai.chatgpt')?.extensionPath,
    },
    custom: readCustomProviders(),
    hidden: readHiddenProviders(),
  };
}

function userName(): string {
  const configured = (vscode.workspace.getConfiguration('dilemma').get<string>('yourName') ?? '').trim();
  if (configured) return configured;
  try {
    const name = os.userInfo().username;
    if (name) return name.charAt(0).toUpperCase() + name.slice(1);
  } catch {
    /* fall through */
  }
  return 'You';
}

function slugify(s: string): string {
  return (
    s
      .toLowerCase()
      .replace(/[^\p{L}\p{N}]+/gu, '-')
      .replace(/^-+|-+$/g, '')
      .slice(0, 60) || 'meeting'
  );
}

export async function activate(context: vscode.ExtensionContext): Promise<void> {
  const channel = vscode.window.createOutputChannel('Dilemma', { log: true });
  const log: Logger = {
    info: (m) => channel.info(m),
    warn: (m) => channel.warn(m),
    error: (m) => channel.error(m),
  };

  const storageDir = context.globalStorageUri.fsPath;
  const store = new MeetingStore(path.join(storageDir, 'meetings'), log);
  await store.load();
  const ollama = new OllamaService(readOllamaSettings, log);
  const registry = new ProviderRegistry(readProviderSettings, log, {
    vscode: (cfg, i, l) => new VsCodeLmAdapter(cfg, i, l),
    ollama: (cfg, i, l) => new OllamaAdapter(cfg, i, ollama, l),
  });
  const openModels = new OpenModels(
    ollama,
    {
      providerAdded: () => readCustomProviders().some((c) => c.kind === 'ollama'),
      addProvider: async () => {
        const current = readCustomProviders();
        if (current.some((c) => c.kind === 'ollama')) return;
        log.info('Adding Ollama to the providers.');
        await saveCustomProviders([...current, ollamaProviderConfig()]);
      },
    },
    log,
  );
  /** The last provider list, for labels outside the view. */
  let knownProviders: ProviderInfo[] = [];
  const providerInfo = async (force = false) => (knownProviders = await registry.info(force));
  const sessions = new SessionManager(store, registry, log, storageDir);
  sessionsRef = sessions;
  const editors = new EditorTracker();

  /**
   * A new meeting's setup: you as host and no invitees yet, so the setup opens on
   * your card and the "Invite another" card. Reuses a draft nobody has written in.
   */
  async function newDraft(): Promise<Meeting> {
    const fresh = createMeeting({
      userName: userName(),
      providers: await providerInfo(),
      rounds: vscode.workspace.getConfiguration('dilemma').get<number>('defaultRounds', 3),
      seatInvitees: false,
    });
    const blank = store.list().find(isBlankDraft);
    if (blank) {
      // Start it over: seats picked in a draft nobody wrote in are not kept.
      blank.participants = fresh.participants;
      blank.settings = fresh.settings;
      blank.updatedAt = Date.now();
      await store.save(blank);
      return blank;
    }
    await store.save(fresh);
    return fresh;
  }

  const view = new MeetingView(context.extensionUri, store, sessions, registry, editors, log, context.globalState, newDraft, openModels);
  // A download finished or a model was deleted: the Ollama invitees' model lists change.
  const offModels = ollama.onChange((what) => {
    if (what !== 'models') return;
    registry.invalidate();
    void view.providersChanged();
  });

  context.subscriptions.push(
    channel,
    sessions,
    editors,
    view,
    openModels,
    { dispose: offModels },
    vscode.window.registerWebviewViewProvider(MeetingView.viewId, view, { webviewOptions: { retainContextWhenHidden: true } }),
    vscode.workspace.onDidChangeConfiguration((e) => {
      if (!e.affectsConfiguration('dilemma')) return;
      registry.invalidate();
      void view.providersChanged();
    }),
  );
  // Copilot and other extensions can offer or withdraw chat models at any time (e.g. on sign-in).
  if (vscode.lm?.onDidChangeChatModels) {
    context.subscriptions.push(
      vscode.lm.onDidChangeChatModels(() => {
        if (!readCustomProviders().some((p) => p.kind === 'vscode')) return;
        registry.invalidate();
        void view.providersChanged();
      }),
    );
  }

  /** Brand of a provider, for labels: "Claude", "Copilot". */
  const brandOf = (id: string | undefined) =>
    !id ? '' : (PROVIDER_META[id as keyof typeof PROVIDER_META]?.brand ?? knownProviders.find((p) => p.id === id)?.brand ?? id);

  /** Meetings worth listing: everything except blank drafts. */
  const pastMeetings = () => store.list().filter((m) => !isBlankDraft(m));

  async function pickMeeting(arg: unknown, placeHolder: string): Promise<Meeting | undefined> {
    if (typeof arg === 'string') return store.get(arg);
    const items = pastMeetings().map((m) => ({
      label: displayTitle(m),
      description: `${statusText(m, sessions.isRunning(m.id))} · ${relativeTime(m.updatedAt)}`,
      id: m.id,
    }));
    if (!items.length) {
      void vscode.window.showInformationMessage('There are no meetings yet.');
      return undefined;
    }
    const pick = await vscode.window.showQuickPick(items, { placeHolder });
    return pick ? store.get(pick.id) : undefined;
  }

  async function newMeeting(init: { attachments?: Attachment[] } = {}): Promise<void> {
    const providers = await vscode.window.withProgress(
      { location: vscode.ProgressLocation.Window, title: 'Dilemma: finding providers…' },
      () => providerInfo(),
    );
    const meeting = await newDraft();
    if (init.attachments?.length) {
      meeting.attachments.push(...init.attachments);
      meeting.updatedAt = Date.now();
      await store.save(meeting);
    }
    await view.show(meeting.id);
    if (!providers.some((p) => p.available)) {
      const choice = await vscode.window.showWarningMessage(
        "Dilemma couldn't find any provider. Install and sign in to Claude Code, Codex or Antigravity, download an open model (Dilemma: Open Models), or add another provider in the Dilemma view.",
        'Check Providers',
      );
      if (choice) await vscode.commands.executeCommand('dilemma.checkProviders');
    }
  }

  const register = (command: string, fn: (...args: any[]) => unknown) =>
    context.subscriptions.push(vscode.commands.registerCommand(command, fn));

  register('dilemma.newMeeting', () => newMeeting());

  register('dilemma.discussSelection', async () => {
    const editor = editors.editorWithSelection();
    if (!editor) {
      void vscode.window.showInformationMessage('Select the code or text you want the meeting to discuss first.');
      return;
    }
    await newMeeting({ attachments: [attachmentFromEditor(editor)] });
  });

  register('dilemma.openMeeting', async (arg?: unknown) => {
    const m = await pickMeeting(arg, 'Open which meeting?');
    if (m) await view.show(m.id);
  });

  register('dilemma.history', () => showHistory());

  /** Past meetings, newest first; pick one to open it in the Dilemma view. */
  async function showHistory(): Promise<void> {
    type Item = vscode.QuickPickItem & { id: string };
    const buttons = {
      rename: { iconPath: new vscode.ThemeIcon('edit'), tooltip: 'Rename' },
      export: { iconPath: new vscode.ThemeIcon('export'), tooltip: 'Export minutes' },
      remove: { iconPath: new vscode.ThemeIcon('trash'), tooltip: 'Delete' },
    };
    const qp = vscode.window.createQuickPick<Item>();
    qp.title = 'Meeting history';
    qp.placeholder = 'Search meetings by title, question or invitee';
    qp.matchOnDescription = true;
    qp.matchOnDetail = true;
    const fill = () => {
      const items = pastMeetings().map(
        (m): Item => ({
          id: m.id,
          label: `${m.id === view.current ? '$(eye) ' : ''}${displayTitle(m)}`,
          description: `${statusText(m, sessions.isRunning(m.id))} · ${relativeTime(m.updatedAt)}`,
          detail: m.participants
            .filter((p) => p.kind === 'ai')
            .map((p) => {
              const brand = brandOf(p.provider);
              return brand && !p.name.toLowerCase().includes(brand.toLowerCase()) ? `${p.name} (${brand})` : p.name;
            })
            .join(', '),
          buttons: [buttons.rename, buttons.export, buttons.remove],
        }),
      );
      qp.items = items;
      if (!items.length) qp.placeholder = 'No meetings yet. Press Escape and start one in the Dilemma view.';
    };
    fill();
    const stop = store.onDidChange(fill);
    qp.onDidAccept(() => {
      const pick = qp.selectedItems[0];
      qp.hide();
      if (pick) void view.show(pick.id);
    });
    qp.onDidTriggerItemButton(async (e) => {
      const id = e.item.id;
      if (e.button === buttons.rename) await vscode.commands.executeCommand('dilemma.renameMeeting', id);
      else if (e.button === buttons.export) await vscode.commands.executeCommand('dilemma.exportMinutes', id);
      else if (e.button === buttons.remove) await vscode.commands.executeCommand('dilemma.deleteMeeting', id);
      fill();
    });
    qp.onDidHide(() => {
      stop();
      qp.dispose();
    });
    qp.show();
  }

  register('dilemma.renameMeeting', async (arg?: unknown) => {
    const m = await pickMeeting(arg, 'Rename which meeting?');
    if (!m) return;
    const title = await vscode.window.showInputBox({ prompt: 'Meeting title', value: displayTitle(m) });
    if (title === undefined) return;
    m.title = title.trim();
    m.updatedAt = Date.now();
    await store.save(m);
    view.refresh(m.id);
  });

  register('dilemma.duplicateMeeting', async (arg?: unknown) => {
    const m = await pickMeeting(arg, 'Duplicate the setup of which meeting?');
    if (!m) return;
    const copy = duplicateMeeting(m);
    await store.save(copy);
    await view.show(copy.id);
  });

  register('dilemma.exportMinutes', async (arg?: unknown) => {
    const m = await pickMeeting(arg, 'Export the minutes of which meeting?');
    if (!m) return;
    const base = vscode.workspace.workspaceFolders?.[0]?.uri ?? vscode.Uri.file(os.homedir());
    const target = await vscode.window.showSaveDialog({
      defaultUri: vscode.Uri.joinPath(base, `${slugify(displayTitle(m))}-minutes.md`),
      filters: { Markdown: ['md'] },
      saveLabel: 'Export Minutes',
    });
    if (!target) return;
    await vscode.workspace.fs.writeFile(target, new TextEncoder().encode(meetingToMarkdown(m)));
    await vscode.window.showTextDocument(target, { preview: false });
  });

  register('dilemma.deleteMeeting', async (arg?: unknown) => {
    const m = await pickMeeting(arg, 'Delete which meeting?');
    if (!m) return;
    const answer = await vscode.window.showWarningMessage(
      `Delete the meeting "${displayTitle(m)}"? Its transcript will be lost.`,
      { modal: true },
      'Delete',
    );
    if (answer !== 'Delete') return;
    const wasShown = view.current === m.id;
    sessions.disposeSession(m.id);
    await store.delete(m.id);
    if (wasShown) await view.show((await newDraft()).id, false);
  });

  register('dilemma.checkProviders', async () => {
    const infos = await vscode.window.withProgress(
      { location: vscode.ProgressLocation.Notification, title: 'Dilemma: checking the providers…' },
      () => providerInfo(true),
    );
    for (const p of infos) {
      if (p.available) {
        log.info(`${p.label} ${p.version ?? ''}${p.binaryPath ? ` at ${p.binaryPath}` : ''} · models: ${p.models.map((x) => x.id || 'default').join(', ')}`);
      } else {
        log.warn(`${p.label} unavailable: ${p.error ?? 'not found'}`);
      }
    }
    const summary = infos.map((p) => `${p.available ? '✓' : '✗'} ${p.label}${p.version ? ` ${p.version}` : ''}`).join('    ');
    const show = infos.every((p) => p.available) ? vscode.window.showInformationMessage : vscode.window.showWarningMessage;
    if (await show(summary, 'Show Details')) channel.show();
  });

  register('dilemma.showLog', () => channel.show());

  register('dilemma.addProvider', () => addProvider());
  register('dilemma.openModels', () => view.openModels());
  register('dilemma.manageProvider', (arg?: unknown) => manageProvider(typeof arg === 'string' ? arg : undefined));
  register('dilemma.signIn', (arg?: unknown) => typeof arg === 'string' && signIn(arg));
  register('dilemma.signOut', (arg?: unknown) => typeof arg === 'string' && signOut(arg));

  async function recheckProviders(): Promise<void> {
    await providerInfo(true);
    await view.providersChanged();
  }

  /** What you can do with one provider: sign in or out, check it again, remove it. */
  async function manageProvider(id?: string): Promise<void> {
    const infos = await providerInfo();
    if (!id) {
      const pick = await vscode.window.showQuickPick(
        infos.map((p) => ({ label: p.label, description: providerState(p), id: p.id })),
        { title: 'Manage a provider' },
      );
      if (!pick) return;
      id = pick.id;
    }
    const p = infos.find((x) => x.id === id);
    if (!p) return;
    type Item = vscode.QuickPickItem & { run: () => unknown };
    const items: Item[] = [];
    if (p.canSignIn && p.signedIn === false) {
      items.push({ label: '$(sign-in) Sign in', detail: `Opens a terminal running the ${p.label} sign-in.`, run: () => signIn(p.id) });
    }
    if (p.canSignIn && p.signedIn) {
      items.push({
        label: '$(sign-out) Sign out',
        detail: `Signs the ${p.label} CLI out on this computer, which also signs out its VS Code extension.`,
        run: () => signOut(p.id),
      });
    }
    if (p.kind === 'vscode' && !p.available) {
      items.push({ label: '$(account) Sign in through VS Code', detail: 'Use the Accounts menu in the Activity Bar, then check again.', run: () =>
          vscode.commands.executeCommand('workbench.action.openAccountsMenu').then(undefined, () =>
            vscode.window.showInformationMessage('Sign in from the Accounts menu at the bottom of the Activity Bar, then check again.'),
          ) });
    }
    if (p.kind === 'ollama') {
      items.push({ label: '$(cloud-download) Models…', detail: 'Download, see or delete open models.', run: () => view.openModels() });
    }
    items.push(
      { label: '$(refresh) Check again', run: () => recheckProviders() },
      { label: '$(trash) Remove from Dilemma', run: () => removeProvider(p.id) },
    );
    const pick = await vscode.window.showQuickPick(items, { title: `${p.label}: ${providerState(p)}` });
    await pick?.run();
  }

  function providerState(p: ProviderInfo): string {
    if (p.signedIn === false) return 'signed out';
    if (!p.available) return p.error ?? 'not found';
    const parts = [p.signedIn ? `signed in${p.account ? ` (${p.account})` : ''}` : 'ready', p.version].filter(Boolean);
    return parts.join(' · ');
  }

  /** Runs the provider's sign-in in a terminal, and picks up the new state once it is done. */
  async function signIn(id: string): Promise<void> {
    await providerInfo();
    const cmd = registry.authCommand(id, 'login');
    const label = knownProviders.find((p) => p.id === id)?.label ?? id;
    if (!cmd) {
      void vscode.window.showErrorMessage(`Dilemma can't sign in to ${label} for you. Sign in through its own extension, then press Re-check.`);
      return;
    }
    const terminal = vscode.window.createTerminal({
      name: `Sign in to ${label}`,
      shellPath: cmd.bin,
      shellArgs: cmd.args,
      env: Object.fromEntries(cmd.dropEnv.map((k) => [k, null])),
      message: `Dilemma: signing in to ${label}. Follow the steps below; this terminal can be closed afterwards.`,
    });
    terminal.show();
    // Watch for the sign-in to land, for up to 10 minutes or until the terminal is closed.
    const started = Date.now();
    let closed = false;
    const sub = vscode.window.onDidCloseTerminal((t) => {
      if (t === terminal) closed = true;
    });
    const timer = setInterval(async () => {
      const done = (await registry.signedIn(id)) === true;
      if (done || closed || Date.now() - started > 10 * 60_000) {
        clearInterval(timer);
        sub.dispose();
        await recheckProviders();
        if (done) void vscode.window.showInformationMessage(`Signed in to ${label}.`);
      }
    }, 3000);
  }

  async function signOut(id: string): Promise<void> {
    await providerInfo();
    const cmd = registry.authCommand(id, 'logout');
    const label = knownProviders.find((p) => p.id === id)?.label ?? id;
    if (!cmd) return;
    const answer = await vscode.window.showWarningMessage(
      `Sign out of ${label}?`,
      { modal: true, detail: `This signs the ${label} CLI out on this computer, so its VS Code extension is signed out too. Invitees on ${label} can't speak until you sign in again.` },
      'Sign Out',
    );
    if (answer !== 'Sign Out') return;
    const r = await runProcess({ bin: cmd.bin, args: cmd.args, cwd: os.tmpdir(), env: childEnv(cmd.dropEnv), timeoutMs: 30_000 });
    if (r.code !== 0) log.warn(`${label} sign-out exited with code ${r.code}: ${r.stderr.trim()}`);
    await recheckProviders();
  }
  register('dilemma.removeProvider', (arg?: unknown) => removeProvider(typeof arg === 'string' ? arg : undefined));

  async function saveHiddenProviders(list: string[]): Promise<void> {
    await vscode.workspace.getConfiguration('dilemma').update('hiddenProviders', list, vscode.ConfigurationTarget.Global);
    registry.invalidate();
    await view.providersChanged();
  }

  async function saveCustomProviders(list: CustomProviderConfig[]): Promise<void> {
    await vscode.workspace.getConfiguration('dilemma').update('customProviders', list, vscode.ConfigurationTarget.Global);
    registry.invalidate();
    await view.providersChanged();
  }

  /** Adds a brand: chat models VS Code offers (GitHub Copilot...), or a command-line tool. */
  async function addProvider(): Promise<void> {
    const current = readCustomProviders();
    type Item = vscode.QuickPickItem & { action?: 'vendor' | 'command' | 'settings' | 'restore' | 'ollama'; vendor?: string };
    const vendors = await languageModelVendors().catch((err) => {
      log.warn(`Could not list VS Code language models: ${String(err)}`);
      return new Map<string, vscode.LanguageModelChat[]>();
    });
    const items: Item[] = [];
    const hidden = readHiddenProviders();
    if (hidden.length) {
      items.push({ label: 'Built in', kind: vscode.QuickPickItemKind.Separator });
      for (const id of hidden) {
        items.push({ label: `$(eye) ${PROVIDER_META[id].label}`, description: PROVIDER_META[id].vendor, detail: 'Removed earlier. Pick it to bring it back.', action: 'restore', vendor: id });
      }
    }
    const fresh = [...vendors].filter(([v]) => !current.some((c) => c.kind === 'vscode' && c.vendor === v));
    items.push({ label: 'Language models in VS Code', kind: vscode.QuickPickItemKind.Separator });
    for (const [vendor, models] of fresh) {
      const names = [...new Set(models.map((m) => m.name))];
      items.push({
        label: `$(sparkle) ${vendorLabel(vendor)}`,
        description: `${names.length} model${names.length === 1 ? '' : 's'}`,
        detail: names.slice(0, 6).join(', ') + (names.length > 6 ? ', …' : ''),
        action: 'vendor',
        vendor,
      });
    }
    if (!fresh.length) {
      items.push({
        label: vendors.size ? '$(check) All of them are added' : '$(info) None found',
        detail: vendors.size
          ? undefined
          : 'Sign in to GitHub Copilot (or install an extension that offers chat models, such as Ollama) and they show up here.',
      });
    }
    items.push(
      { label: 'Open models on this computer', kind: vscode.QuickPickItemKind.Separator },
      {
        label: '$(cloud-download) Open models (Ollama)…',
        description: current.some((c) => c.kind === 'ollama') ? 'added' : undefined,
        detail: 'Download Qwen, Llama, Gemma, Mistral, DeepSeek and thousands more from Ollama’s library or Hugging Face, and run them here. No account or key.',
        action: 'ollama',
      },
      { label: 'Anything else', kind: vscode.QuickPickItemKind.Separator },
      {
        label: '$(terminal) Command-line tool…',
        detail: 'Any CLI that takes a prompt and prints an answer, e.g. "ollama run {model}" or "copilot -p {prompt} --model {model}".',
        action: 'command',
      },
      { label: '$(settings-gear) Edit providers in settings', action: 'settings' },
    );
    const pick = await vscode.window.showQuickPick(items, {
      title: 'Add a provider to Dilemma',
      placeHolder: 'Which models should invitees be able to use?',
      matchOnDetail: true,
    });
    if (!pick?.action) return;
    if (pick.action === 'restore' && pick.vendor) {
      await saveHiddenProviders(hidden.filter((id) => id !== pick.vendor));
      return;
    }
    if (pick.action === 'ollama') {
      await view.openModels('addProvider');
      return;
    }
    if (pick.action === 'settings') {
      await vscode.commands.executeCommand('workbench.action.openSettings', 'dilemma.customProviders');
      return;
    }
    let cfg: CustomProviderConfig | undefined;
    if (pick.action === 'vendor' && pick.vendor) {
      cfg = { id: `vscode:${pick.vendor}`, kind: 'vscode', label: vendorLabel(pick.vendor), vendor: pick.vendor };
    } else {
      cfg = await askCommandProvider(current);
    }
    if (!cfg) return;
    await saveCustomProviders([...current, cfg]);
    void vscode.window.showInformationMessage(`${cfg.label} added. Pick it as an invitee's provider, or press + under Invitees.`);
  }

  async function askCommandProvider(current: CustomProviderConfig[]): Promise<CustomProviderConfig | undefined> {
    const title = 'Add a command-line tool';
    const label = (
      await vscode.window.showInputBox({
        title: `${title} (1/3)`,
        prompt: 'Name shown in Dilemma; new invitees are called "<name> - <model>".',
        placeHolder: 'e.g. Ollama, Copilot CLI, Gemini CLI',
        validateInput: (v) =>
          !v.trim() ? 'Enter a name.' : current.some((c) => c.label.toLowerCase() === v.trim().toLowerCase()) ? 'There is already a provider with that name.' : undefined,
      })
    )?.trim();
    if (!label) return undefined;
    const command = (
      await vscode.window.showInputBox({
        title: `${title} (2/3)`,
        prompt:
          "The command to run for each turn. {model} becomes the invitee's model and {prompt} the prompt; without {prompt} the prompt is sent on stdin. The answer is whatever it prints.",
        placeHolder: 'e.g. ollama run {model}',
        validateInput: (v) => {
          let words: string[];
          try {
            words = splitCommand(v);
          } catch (err) {
            return err instanceof Error ? err.message : String(err);
          }
          if (!words.length) return 'Enter a command.';
          const bin = expandHome(words[0]);
          const found = bin.includes('/') || bin.includes('\\') ? true : !!which(bin);
          return found
            ? undefined
            : { message: `${words[0]} isn't on your PATH. You can still add it; Dilemma shows it as not found until it is.`, severity: vscode.InputBoxValidationSeverity.Warning };
        },
      })
    )?.trim();
    if (!command) return undefined;
    const models = await vscode.window.showInputBox({
      title: `${title} (3/3)`,
      prompt: command.includes('{model}')
        ? 'Model ids to offer, separated by commas.'
        : 'Model ids to offer, separated by commas (optional: the command has no {model}, so they are labels only).',
      placeHolder: 'e.g. llama3.2, qwen3',
    });
    if (models === undefined) return undefined;
    const base = `cli:${slugify(label)}`;
    let id = base;
    for (let i = 2; current.some((c) => c.id === id) || (PROVIDER_META as Record<string, unknown>)[id]; i++) id = `${base}-${i}`;
    return {
      id,
      kind: 'command',
      label,
      command,
      models: models.split(',').map((m) => m.trim()).filter(Boolean),
    };
  }

  async function removeProvider(id?: string): Promise<void> {
    const current = readCustomProviders();
    const hidden = readHiddenProviders();
    const builtins = BUILTIN_PROVIDER_IDS.filter((b) => !hidden.includes(b));
    const all = [
      ...builtins.map((b) => ({ id: b as string, label: PROVIDER_META[b].label, description: 'Built in' })),
      ...current.map((c) => ({
        id: c.id,
        label: c.label,
        description: c.kind === 'vscode' ? 'VS Code language models' : c.kind === 'ollama' ? 'Open models on this computer' : c.command,
      })),
    ];
    if (!id) {
      const pick = await vscode.window.showQuickPick(all, { title: 'Remove a provider from Dilemma' });
      if (!pick) return;
      id = pick.id;
    }
    const target = all.find((x) => x.id === id);
    if (!target) return;
    const builtin = (BUILTIN_PROVIDER_IDS as string[]).includes(id);
    const answer = await vscode.window.showWarningMessage(
      `Remove ${target.label} from Dilemma?`,
      {
        modal: true,
        detail:
          'Invitees that use it will need another provider before their next meeting. Past meetings are kept.' +
          (builtin ? ' Add provider brings it back.' : '') +
          (id === OLLAMA_PROVIDER_ID ? ' The models stay downloaded in Ollama; opening Models adds it back.' : ''),
      },
      'Remove',
    );
    if (answer !== 'Remove') return;
    if (builtin) await saveHiddenProviders([...hidden, id]);
    else await saveCustomProviders(current.filter((c) => c.id !== id));
  }

  // Look for the CLIs in the background so the first meeting opens quickly.
  void providerInfo().then((infos) =>
    log.info(
      'Providers: ' + infos.map((p) => `${p.label} ${p.available ? p.version ?? 'found' : 'unavailable'}`).join(', '),
    ),
  );
}

export function deactivate(): void {
  sessionsRef?.dispose();
}
