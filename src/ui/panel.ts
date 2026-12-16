import * as vscode from 'vscode';
import { validateMeeting } from '../meeting/factory';
import { displayTitle } from '../meeting/prompts';
import type { SessionManager } from '../meeting/sessions';
import type { MeetingStore } from '../meeting/store';
import type { ProviderRegistry } from '../providers/registry';
import type { Logger } from '../providers/types';
import { PERSONA_PRESETS, PROVIDER_META } from '../shared/presets';
import type { Attachment, HostToWebview, Meeting, Participant, WebviewToHost } from '../shared/types';
import { webviewHtml } from './html';

const MAX_ATTACHMENT_CHARS = 40_000;

/** Remembers the last text editor, since focusing a webview clears activeTextEditor. */
export class EditorTracker implements vscode.Disposable {
  private last?: vscode.TextEditor;
  private readonly sub: vscode.Disposable;

  constructor() {
    this.last = vscode.window.activeTextEditor;
    this.sub = vscode.window.onDidChangeActiveTextEditor((e) => {
      if (e) this.last = e;
    });
  }

  /** The editor with a non-empty selection the user most likely means. */
  editorWithSelection(): vscode.TextEditor | undefined {
    const candidates = [vscode.window.activeTextEditor, this.last, ...vscode.window.visibleTextEditors];
    return candidates.find((e) => e && !e.selection.isEmpty && !e.document.isClosed);
  }

  dispose(): void {
    this.sub.dispose();
  }
}

export function attachmentFromEditor(editor: vscode.TextEditor): Attachment {
  const text = editor.document.getText(editor.selection);
  const start = editor.selection.start.line + 1;
  const end = editor.selection.end.line + 1;
  const where = vscode.workspace.asRelativePath(editor.document.uri);
  return {
    name: start === end ? `${where}:${start}` : `${where}:${start}-${end}`,
    path: editor.document.uri.fsPath,
    content: text.slice(0, MAX_ATTACHMENT_CHARS),
    truncated: text.length > MAX_ATTACHMENT_CHARS || undefined,
  };
}

async function pickFiles(): Promise<{ attachments: Attachment[]; skipped: string[] }> {
  const uris = await vscode.window.showOpenDialog({
    canSelectMany: true,
    openLabel: 'Attach',
    defaultUri: vscode.workspace.workspaceFolders?.[0]?.uri,
  });
  const attachments: Attachment[] = [];
  const skipped: string[] = [];
  for (const uri of uris ?? []) {
    const name = vscode.workspace.asRelativePath(uri);
    try {
      const bytes = await vscode.workspace.fs.readFile(uri);
      if (bytes.subarray(0, 8000).includes(0)) {
        skipped.push(`${name} (binary)`);
        continue;
      }
      const text = new TextDecoder().decode(bytes);
      attachments.push({
        name,
        path: uri.fsPath,
        content: text.slice(0, MAX_ATTACHMENT_CHARS),
        truncated: text.length > MAX_ATTACHMENT_CHARS || undefined,
      });
    } catch (err) {
      skipped.push(`${name} (${err instanceof Error ? err.message : String(err)})`);
    }
  }
  return { attachments, skipped };
}

function str(v: unknown, fallback = ''): string {
  return typeof v === 'string' ? v : fallback;
}

/** Copies the editable setup from the webview's copy of a draft meeting. */
function applyDraft(target: Meeting, src: Meeting): void {
  target.title = str(src.title).slice(0, 200);
  target.agenda = str(src.agenda);
  target.context = str(src.context);
  if (Array.isArray(src.attachments)) {
    target.attachments = src.attachments
      .filter((a) => a && typeof a.content === 'string')
      .map((a) => ({ name: str(a.name, 'attachment'), path: str(a.path), content: a.content, truncated: a.truncated || undefined }));
  }
  if (Array.isArray(src.participants) && src.participants.some((p) => p?.kind === 'human')) {
    target.participants = src.participants.map(
      (p): Participant => ({
        id: str(p.id) || `p-${Math.random().toString(36).slice(2, 10)}`,
        kind: p.kind === 'human' ? 'human' : 'ai',
        name: str(p.name).trim().slice(0, 60),
        role: str(p.role).trim().slice(0, 80),
        persona: str(p.persona).slice(0, 4000),
        provider: p.kind === 'human' ? undefined : p.provider,
        model: p.kind === 'human' ? undefined : str(p.model),
        effort: p.kind === 'human' ? undefined : str(p.effort),
        color: /^#[0-9a-f]{6}$/i.test(str(p.color)) ? p.color : '#888888',
      }),
    );
  }
  if (src.settings && typeof src.settings === 'object') {
    const s = src.settings;
    target.settings = {
      rounds: Math.max(1, Math.min(12, Math.round(Number(s.rounds)) || 3)),
      responseLength: ['brief', 'standard', 'detailed'].includes(s.responseLength) ? s.responseLength : 'standard',
      turnOrder: s.turnOrder === 'shuffle' ? 'shuffle' : 'fixed',
      pauseAfterRound: !!s.pauseAfterRound,
      closingStatements: !!s.closingStatements,
      chairId: str(s.chairId),
      workspaceAccess: !!s.workspaceAccess,
    };
  }
}

/** One webview panel per open meeting. */
export class MeetingPanels implements vscode.Disposable {
  private readonly panels = new Map<string, vscode.WebviewPanel>();

  constructor(
    private readonly extensionUri: vscode.Uri,
    private readonly store: MeetingStore,
    private readonly sessions: SessionManager,
    private readonly registry: ProviderRegistry,
    private readonly editors: EditorTracker,
    private readonly log: Logger,
  ) {}

  open(id: string): void {
    const existing = this.panels.get(id);
    if (existing) {
      existing.reveal();
      return;
    }
    const meeting = this.store.get(id);
    const session = this.sessions.get(id);
    if (!meeting || !session) {
      void vscode.window.showErrorMessage('That meeting no longer exists.');
      return;
    }
    const panel = vscode.window.createWebviewPanel('dilemma.meeting', displayTitle(meeting), vscode.ViewColumn.Active, {
      enableScripts: true,
      retainContextWhenHidden: true,
      localResourceRoots: [vscode.Uri.joinPath(this.extensionUri, 'dist'), vscode.Uri.joinPath(this.extensionUri, 'media')],
    });
    panel.iconPath = {
      light: vscode.Uri.joinPath(this.extensionUri, 'media', 'dilemma-light.svg'),
      dark: vscode.Uri.joinPath(this.extensionUri, 'media', 'dilemma-dark.svg'),
    };
    panel.webview.html = webviewHtml(panel.webview, this.extensionUri);

    const post = (msg: HostToWebview) => void panel.webview.postMessage(msg);
    const offs = [
      session.on('state', (state) => post({ type: 'state', state })),
      session.on('meeting', (m) => {
        panel.title = displayTitle(m);
        post({ type: 'meeting', meeting: m });
      }),
      session.on('turnStart', (e) => post({ type: 'turnStart', ...e })),
      session.on('delta', (e) => post({ type: 'delta', ...e })),
      session.on('reset', (e) => post({ type: 'reset', ...e })),
      session.on('turnEnd', (e) => post({ type: 'turnEnd', ...e })),
    ];
    const messages = panel.webview.onDidReceiveMessage((msg: WebviewToHost) => {
      this.handle(id, panel, msg).catch((err) => {
        const text = err instanceof Error ? err.message : String(err);
        this.log.error(`Webview request ${msg?.type} failed: ${text}`);
        post({ type: 'toast', level: 'error', text });
      });
    });
    panel.onDidDispose(() => {
      for (const off of offs) off();
      messages.dispose();
      this.panels.delete(id);
    });
    this.panels.set(id, panel);
  }

  /** Tell an open panel that its meeting changed outside the panel (e.g. renamed). */
  refresh(id: string): void {
    const panel = this.panels.get(id);
    const m = this.store.get(id);
    if (!panel || !m) return;
    panel.title = displayTitle(m);
    void panel.webview.postMessage({ type: 'meeting', meeting: m } satisfies HostToWebview);
  }

  close(id: string): void {
    this.panels.get(id)?.dispose();
  }

  dispose(): void {
    for (const panel of [...this.panels.values()]) panel.dispose();
    this.panels.clear();
  }

  private async handle(id: string, panel: vscode.WebviewPanel, msg: WebviewToHost): Promise<void> {
    const m = this.store.get(id);
    const session = this.sessions.get(id);
    if (!m || !session) return;
    const post = (out: HostToWebview) => void panel.webview.postMessage(out);
    switch (msg.type) {
      case 'ready':
        post({
          type: 'init',
          meeting: m,
          providers: await this.registry.info(),
          presets: PERSONA_PRESETS,
          state: session.state,
          hasWorkspace: !!vscode.workspace.workspaceFolders?.length,
        });
        return;
      case 'updateDraft':
        if (m.status !== 'draft') return;
        applyDraft(m, msg.meeting);
        m.updatedAt = Date.now();
        panel.title = displayTitle(m);
        await this.store.save(m);
        return;
      case 'start': {
        if (m.status !== 'draft') return;
        applyDraft(m, msg.meeting);
        const errors = validateMeeting(m, await this.registry.info());
        if (errors.length) {
          await this.store.save(m);
          post({ type: 'toast', level: 'error', text: errors.join(' ') });
          return;
        }
        if (!m.title.trim()) m.title = displayTitle(m);
        session.start();
        return;
      }
      case 'send':
        session.say(msg.text);
        return;
      case 'continue':
        session.continue();
        return;
      case 'pause':
        session.pause();
        return;
      case 'stop':
        session.stop();
        return;
      case 'conclude':
        session.conclude();
        return;
      case 'ask':
        session.ask(msg.participantId);
        return;
      case 'retry':
        session.retry(msg.messageId);
        return;
      case 'reopen':
        session.reopen();
        return;
      case 'editSetup':
        if (!session.resetToDraft()) {
          post({ type: 'toast', level: 'error', text: 'The setup can only be changed before anyone has spoken.' });
        }
        return;
      case 'exportMinutes':
        await vscode.commands.executeCommand('dilemma.exportMinutes', id);
        return;
      case 'duplicate':
        await vscode.commands.executeCommand('dilemma.duplicateMeeting', id);
        return;
      case 'copyText':
        await vscode.env.clipboard.writeText(msg.text);
        post({ type: 'toast', level: 'info', text: 'Copied to the clipboard.' });
        return;
      case 'attachFiles': {
        const { attachments, skipped } = await pickFiles();
        if (attachments.length) post({ type: 'attachments', attachments });
        if (skipped.length) post({ type: 'toast', level: 'error', text: `Not attached: ${skipped.join(', ')}` });
        return;
      }
      case 'attachSelection': {
        const editor = this.editors.editorWithSelection();
        if (editor) post({ type: 'attachments', attachments: [attachmentFromEditor(editor)] });
        else post({ type: 'toast', level: 'error', text: 'Select some text in an editor first.' });
        return;
      }
      case 'refreshProviders': {
        const providers = await this.registry.info(true);
        post({ type: 'providers', providers });
        const missing = providers.filter((p) => !p.available).map((p) => p.label);
        post({
          type: 'toast',
          level: missing.length ? 'error' : 'info',
          text: missing.length ? `Not available: ${missing.join(', ')}. See Dilemma: Show Log.` : 'All three providers are ready.',
        });
        return;
      }
      case 'testParticipant':
        await this.testParticipant(msg.participant, post);
        return;
    }
  }

  private async testParticipant(p: Participant, post: (msg: HostToWebview) => void): Promise<void> {
    if (p.kind !== 'ai' || !p.provider) return;
    const provider = p.provider;
    const who = `${p.name || 'Invitee'} (${PROVIDER_META[provider].label}${p.model ? ` · ${p.model}` : ''})`;
    await vscode.window.withProgress(
      { location: vscode.ProgressLocation.Notification, title: `Dilemma: testing ${who}…`, cancellable: true },
      async (_progress, token) => {
        const abort = new AbortController();
        token.onCancellationRequested(() => abort.abort());
        const started = Date.now();
        try {
          const res = await this.registry.runTurn(provider, {
            systemPrompt: `You are ${p.name || 'an invitee'}${p.role ? `, ${p.role}` : ''}, about to join a meeting. Your character: ${p.persona.trim() || 'an independent-minded expert'}. Stay in character and do not use tools.`,
            prompt: 'In one short sentence, introduce yourself to the meeting, in character.',
            model: p.model ?? '',
            effort: p.effort ?? '',
            cwd: this.sessions.neutralCwd(),
            workspaceAccess: false,
            signal: abort.signal,
            timeoutMs: 180_000,
          });
          const secs = ((Date.now() - started) / 1000).toFixed(1);
          post({
            type: 'toast',
            level: 'info',
            text: `${p.name || 'Invitee'} answered in ${secs} s${res.model ? ` (${res.model})` : ''}: “${res.text.trim()}”`,
          });
        } catch (err) {
          if (abort.signal.aborted) return;
          post({ type: 'toast', level: 'error', text: `${who} couldn't answer: ${err instanceof Error ? err.message : String(err)}` });
        }
      },
    );
  }
}
