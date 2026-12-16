import * as os from 'node:os';
import * as path from 'node:path';
import * as vscode from 'vscode';
import { createMeeting, duplicateMeeting } from './meeting/factory';
import { meetingToMarkdown } from './meeting/minutes';
import { displayTitle } from './meeting/prompts';
import { SessionManager } from './meeting/sessions';
import { MeetingStore } from './meeting/store';
import { ProviderRegistry } from './providers/registry';
import type { Logger, ProviderSettings } from './providers/types';
import type { Attachment, Meeting } from './shared/types';
import { attachmentFromEditor, EditorTracker, MeetingPanels } from './ui/panel';
import { MeetingsTree, relativeTime, statusText } from './ui/tree';

let sessionsRef: SessionManager | undefined;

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
  const registry = new ProviderRegistry(readProviderSettings, log);
  const sessions = new SessionManager(store, registry, log, storageDir);
  sessionsRef = sessions;
  const editors = new EditorTracker();
  const tree = new MeetingsTree(store, sessions);
  const panels = new MeetingPanels(context.extensionUri, store, sessions, registry, editors, log);

  context.subscriptions.push(
    channel,
    sessions,
    editors,
    tree,
    panels,
    vscode.window.createTreeView('dilemma.meetings', { treeDataProvider: tree }),
    vscode.workspace.onDidChangeConfiguration((e) => {
      if (e.affectsConfiguration('dilemma')) registry.invalidate();
    }),
  );

  async function pickMeeting(arg: unknown, placeHolder: string): Promise<Meeting | undefined> {
    if (typeof arg === 'string') return store.get(arg);
    const items = store.list().map((m) => ({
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
      { location: vscode.ProgressLocation.Window, title: 'Dilemma: finding Claude Code, Codex and Antigravity…' },
      () => registry.info(),
    );
    const meeting = createMeeting({
      userName: userName(),
      providers,
      rounds: vscode.workspace.getConfiguration('dilemma').get<number>('defaultRounds', 3),
      attachments: init.attachments,
    });
    await store.save(meeting);
    panels.open(meeting.id);
    if (!providers.some((p) => p.available)) {
      const choice = await vscode.window.showWarningMessage(
        "Dilemma couldn't find Claude Code, Codex or Antigravity. Install and sign in to at least one of their VS Code extensions.",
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
    if (m) panels.open(m.id);
  });

  register('dilemma.renameMeeting', async (arg?: unknown) => {
    const m = await pickMeeting(arg, 'Rename which meeting?');
    if (!m) return;
    const title = await vscode.window.showInputBox({ prompt: 'Meeting title', value: displayTitle(m) });
    if (title === undefined) return;
    m.title = title.trim();
    m.updatedAt = Date.now();
    await store.save(m);
    panels.refresh(m.id);
  });

  register('dilemma.duplicateMeeting', async (arg?: unknown) => {
    const m = await pickMeeting(arg, 'Duplicate the setup of which meeting?');
    if (!m) return;
    const copy = duplicateMeeting(m);
    await store.save(copy);
    panels.open(copy.id);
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
    sessions.disposeSession(m.id);
    panels.close(m.id);
    await store.delete(m.id);
  });

  register('dilemma.checkProviders', async () => {
    const infos = await vscode.window.withProgress(
      { location: vscode.ProgressLocation.Notification, title: 'Dilemma: checking Claude Code, Codex and Antigravity…' },
      () => registry.info(true),
    );
    for (const p of infos) {
      if (p.available) {
        log.info(`${p.label} ${p.version ?? ''} at ${p.binaryPath} · models: ${p.models.map((x) => x.id || 'default').join(', ')}`);
      } else {
        log.warn(`${p.label} unavailable: ${p.error ?? 'not found'}`);
      }
    }
    const summary = infos.map((p) => `${p.available ? '✓' : '✗'} ${p.label}${p.version ? ` ${p.version}` : ''}`).join('    ');
    const show = infos.every((p) => p.available) ? vscode.window.showInformationMessage : vscode.window.showWarningMessage;
    if (await show(summary, 'Show Details')) channel.show();
  });

  register('dilemma.showLog', () => channel.show());
  register('dilemma.refresh', () => tree.refresh());

  // Look for the CLIs in the background so the first meeting opens quickly.
  void registry.info().then((infos) =>
    log.info(
      'Providers: ' + infos.map((p) => `${p.label} ${p.available ? p.version ?? 'found' : 'unavailable'}`).join(', '),
    ),
  );
}

export function deactivate(): void {
  sessionsRef?.dispose();
}
