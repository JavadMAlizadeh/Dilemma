import * as vscode from 'vscode';
import { isBlankDraft, renameAutoSeats, validateMeeting } from '../meeting/factory';
import { displayTitle } from '../meeting/prompts';
import type { SessionManager } from '../meeting/sessions';
import type { MeetingStore } from '../meeting/store';
import type { ProviderRegistry } from '../providers/registry';
import type { Logger } from '../providers/types';
import { parsePullName } from '../shared/models';
import { PERSONA_PRESETS } from '../shared/presets';
import type { Attachment, HistoryItem, HostToWebview, Meeting, Participant, WebviewToHost } from '../shared/types';
import { statusText } from './format';
import { webviewHtml } from './html';
import type { OpenModels } from './openModels';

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
  const { attachments, skipped } = await readUris(uris ?? []);
  return { attachments, skipped };
}

/** Reads files as text attachments; folders are returned as folders to share. */
async function readUris(uris: vscode.Uri[]): Promise<{ attachments: Attachment[]; folders: string[]; skipped: string[] }> {
  const attachments: Attachment[] = [];
  const folders: string[] = [];
  const skipped: string[] = [];
  for (const uri of uris) {
    const name = vscode.workspace.asRelativePath(uri);
    try {
      const stat = await vscode.workspace.fs.stat(uri);
      if (stat.type & vscode.FileType.Directory) {
        if (uri.scheme === 'file') folders.push(uri.fsPath);
        else skipped.push(`${name} (not a local folder)`);
        continue;
      }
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
  return { attachments, folders, skipped };
}

/** Attachments as the webview sent them, checked and capped. */
function cleanAttachments(list: unknown): Attachment[] {
  if (!Array.isArray(list)) return [];
  return list
    .filter((a): a is Attachment => !!a && typeof a.content === 'string')
    .slice(0, 50)
    .map((a) => ({
      name: str(a.name, 'attachment').slice(0, 200),
      path: str(a.path),
      content: a.content.slice(0, MAX_ATTACHMENT_CHARS),
      truncated: a.truncated || a.content.length > MAX_ATTACHMENT_CHARS || undefined,
    }));
}

function str(v: unknown, fallback = ''): string {
  return typeof v === 'string' ? v : fallback;
}

/** Copies the editable setup from the webview's copy of a draft meeting. */
function applyDraft(target: Meeting, src: Meeting): void {
  target.title = str(src.title).slice(0, 200);
  target.agenda = str(src.agenda);
  target.context = str(src.context);
  if (Array.isArray(src.attachments)) target.attachments = cleanAttachments(src.attachments);
  if (Array.isArray(src.folders)) {
    target.folders = [...new Set(src.folders.filter((f): f is string => typeof f === 'string' && f.trim() !== ''))];
  }
  if (Array.isArray(src.participants) && src.participants.some((p) => p?.kind === 'human')) {
    target.participants = src.participants.map(
      (p): Participant => ({
        id: str(p.id) || `p-${Math.random().toString(36).slice(2, 10)}`,
        kind: p.kind === 'human' ? 'human' : 'ai',
        name: str(p.name).trim().slice(0, 60),
        role: str(p.role).trim().slice(0, 80),
        persona: str(p.persona).slice(0, 4000),
        provider: p.kind === 'human' ? undefined : str(p.provider),
        model: p.kind === 'human' ? undefined : str(p.model),
        effort: p.kind === 'human' ? undefined : str(p.effort),
        color: /^#[0-9a-f]{6}$/i.test(str(p.color)) ? p.color : '#888888',
        muted: p.kind !== 'human' && p.muted === true ? true : undefined,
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
      trackAlignment: s.trackAlignment !== false,
      blindFirstRound: s.blindFirstRound !== false,
      skipWhenAgreed: s.skipWhenAgreed !== false,
    };
  }
}

/**
 * The Dilemma view: one webview, in whichever sidebar the user keeps it, that
 * shows one meeting at a time. It opens on a new meeting's setup; History
 * switches it to an older one. Sessions keep running when it shows another.
 */
export class MeetingView implements vscode.WebviewViewProvider, vscode.Disposable {
  static readonly viewId = 'dilemma.meetings';
  private static readonly currentKey = 'dilemma.currentMeeting';

  private view?: vscode.WebviewView;
  private ready = false;
  private currentId?: string;
  private unbind: (() => void)[] = [];
  private readonly subs: vscode.Disposable[] = [];

  constructor(
    private readonly extensionUri: vscode.Uri,
    private readonly store: MeetingStore,
    private readonly sessions: SessionManager,
    private readonly registry: ProviderRegistry,
    private readonly editors: EditorTracker,
    private readonly log: Logger,
    private readonly memento: vscode.Memento,
    /** Makes (or reuses) a blank draft for a new meeting. */
    private readonly newDraft: () => Promise<Meeting>,
    private readonly models: OpenModels,
  ) {
    const off = models.onChange((state) => this.post({ type: 'models', state }));
    this.subs.push({ dispose: off });
    // Keep the Meetings window current: renames, deletions, new meetings.
    const offStore = store.onDidChange(() => this.postHistory());
    this.subs.push({ dispose: offStore });
  }

  /** Opens the Meetings window in the view. */
  async openHistory(): Promise<void> {
    await vscode.commands.executeCommand(`${MeetingView.viewId}.focus`);
    for (let i = 0; i < 40 && !this.ready; i++) await new Promise((r) => setTimeout(r, 100));
    this.post({ type: 'openHistory' });
  }

  private historyTimer?: NodeJS.Timeout;

  /** Sends the meeting list (at most a few times a second: drafts save as you type). */
  private postHistory(): void {
    if (!this.ready || this.historyTimer) return;
    this.historyTimer = setTimeout(() => {
      this.historyTimer = undefined;
      this.post({ type: 'history', items: this.historyItems() });
    }, 300);
  }

  private historyItems(): HistoryItem[] {
    return this.store
      .list()
      .filter((m) => !isBlankDraft(m))
      .map((m) => {
        const running = this.sessions.isRunning(m.id);
        return { id: m.id, title: displayTitle(m), running, status: m.status, statusText: statusText(m, running), updatedAt: m.updatedAt };
      });
  }

  /** Opens the Models window, where open models are downloaded. */
  async openModels(from?: 'addProvider'): Promise<void> {
    await vscode.commands.executeCommand(`${MeetingView.viewId}.focus`);
    for (let i = 0; i < 40 && !this.ready; i++) await new Promise((r) => setTimeout(r, 100));
    this.post({ type: 'openModels', from });
  }

  resolveWebviewView(view: vscode.WebviewView): void {
    this.view = view;
    this.ready = false;
    view.webview.options = {
      enableScripts: true,
      localResourceRoots: [vscode.Uri.joinPath(this.extensionUri, 'dist'), vscode.Uri.joinPath(this.extensionUri, 'media')],
    };
    view.webview.html = webviewHtml(view.webview, this.extensionUri);
    const messages = view.webview.onDidReceiveMessage((msg: WebviewToHost) => {
      this.handle(msg).catch((err) => {
        const text = err instanceof Error ? err.message : String(err);
        this.log.error(`Webview request ${msg?.type} failed: ${text}`);
        this.post({ type: 'toast', level: 'error', text });
      });
    });
    // You may have signed in or out elsewhere (in the provider's own extension): look again.
    const visible = view.onDidChangeVisibility(() => {
      if (view.visible) void this.recheck();
    });
    const focus = vscode.window.onDidChangeWindowState((s) => {
      if (s.focused && view.visible) void this.recheck();
    });
    view.onDidDispose(() => {
      visible.dispose();
      focus.dispose();
      messages.dispose();
      this.view = undefined;
      this.ready = false;
    });
    this.updateDescription();
  }

  /** The meeting the view shows. */
  get current(): string | undefined {
    return this.currentId;
  }

  /** Shows a meeting in the view, and brings the view forward. */
  async show(id: string, reveal = true, keepPage = false): Promise<void> {
    if (!this.store.get(id)) {
      void vscode.window.showErrorMessage('That meeting no longer exists.');
      return;
    }
    this.select(id);
    if (reveal) await vscode.commands.executeCommand(`${MeetingView.viewId}.focus`);
    if (this.ready) await this.sendInit(keepPage);
  }

  private lastCheck = 0;

  /** Looks for the providers again (at most every 15 s) and tells the view if anything changed. */
  private async recheck(): Promise<void> {
    if (!this.ready || Date.now() - this.lastCheck < 15_000) return;
    this.lastCheck = Date.now();
    const key = (list: { id: string; available: boolean; signedIn?: boolean }[]) =>
      list.map((p) => `${p.id}:${p.available}:${p.signedIn}`).join(',');
    const before = key(await this.registry.info());
    const after = await this.registry.info(true);
    if (key(after) !== before) this.post({ type: 'providers', providers: after });
  }

  /** Sends the provider list again, after providers were added, removed or re-checked. */
  async providersChanged(): Promise<void> {
    if (!this.ready) return;
    this.post({ type: 'providers', providers: await this.registry.info() });
  }

  /** Tells the view that its meeting changed outside it (e.g. renamed). */
  refresh(id: string): void {
    const m = this.store.get(id);
    if (id !== this.currentId || !m) return;
    this.updateDescription();
    this.post({ type: 'meeting', meeting: m });
  }

  dispose(): void {
    for (const off of this.unbind) off();
    for (const s of this.subs) s.dispose();
  }

  private post(msg: HostToWebview): void {
    if (this.view && this.ready) void this.view.webview.postMessage(msg);
  }

  /** Points the view at a meeting and forwards that meeting's session events. */
  private select(id: string): void {
    for (const off of this.unbind) off();
    this.unbind = [];
    this.currentId = id;
    void this.memento.update(MeetingView.currentKey, id);
    const session = this.sessions.get(id);
    if (session) {
      this.unbind.push(
        session.on('state', (state) => this.post({ type: 'state', state })),
        session.on('meeting', (m) => {
          this.updateDescription();
          this.post({ type: 'meeting', meeting: m });
        }),
        session.on('turnStart', (e) => this.post({ type: 'turnStart', ...e })),
        session.on('delta', (e) => this.post({ type: 'delta', ...e })),
        session.on('reset', (e) => this.post({ type: 'reset', ...e })),
        session.on('turnEnd', (e) => this.post({ type: 'turnEnd', ...e })),
      );
      // Maps cut off before they finished (a reload mid-map) start again on their own.
      session.resumeAlignment();
    }
    this.updateDescription();
  }

  /** First load: the unfinished meeting the view showed last, else a new meeting's setup. */
  private async ensureSelected(): Promise<void> {
    if (this.currentId && this.store.get(this.currentId)) return;
    const last = this.store.get(this.memento.get<string>(MeetingView.currentKey) ?? '');
    // A blank draft (nothing written yet) starts over as a fresh setup.
    if (last && last.status !== 'concluded' && !isBlankDraft(last)) this.select(last.id);
    else this.select((await this.newDraft()).id);
  }

  private async sendInit(keepPage = false): Promise<void> {
    const id = this.currentId;
    const m = id ? this.store.get(id) : undefined;
    const session = id ? this.sessions.get(id) : undefined;
    if (!m || !session) return;
    const providers = await this.registry.info();
    // A draft from before seat names (Ada, Max...) gets "Claude - Opus 5.5" names; started meetings keep theirs.
    if (m.status === 'draft') {
      const before = m.participants.map((p) => p.name).join('\n');
      renameAutoSeats(m, providers);
      if (m.participants.map((p) => p.name).join('\n') !== before) {
        m.updatedAt = Date.now();
        await this.store.save(m);
      }
    }
    this.post({
      type: 'init',
      meeting: m,
      providers,
      presets: PERSONA_PRESETS,
      state: session.state,
      hasWorkspace: !!vscode.workspace.workspaceFolders?.length,
      live: session.liveTurn,
      keepPage: keepPage || undefined,
    });
  }

  private updateDescription(): void {
    if (!this.view) return;
    const m = this.currentId ? this.store.get(this.currentId) : undefined;
    this.view.description = !m || m.status === 'draft' ? (m?.title.trim() || 'New meeting') : displayTitle(m);
  }

  private async handle(msg: WebviewToHost): Promise<void> {
    if (msg.type === 'ready') {
      this.ready = true;
      await this.ensureSelected();
      await this.sendInit();
      return;
    }
    const id = this.currentId;
    const m = id ? this.store.get(id) : undefined;
    const session = id ? this.sessions.get(id) : undefined;
    if (!id || !m || !session) return;
    const post = (out: HostToWebview) => this.post(out);
    switch (msg.type) {
      case 'updateDraft':
        if (m.status !== 'draft') return;
        applyDraft(m, msg.meeting);
        m.updatedAt = Date.now();
        this.updateDescription();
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
        session.say(str(msg.text), cleanAttachments(msg.attachments));
        return;
      case 'configure':
        if (m.status === 'draft' || !msg.patch || typeof msg.patch !== 'object') return;
        session.configure(msg.patch);
        return;
      case 'history':
        post({ type: 'history', items: this.historyItems() });
        return;
      case 'openMeeting':
        if (str(msg.id) !== id) await this.show(str(msg.id), false);
        return;
      case 'renameMeeting':
        await vscode.commands.executeCommand('dilemma.renameMeeting', str(msg.id));
        return;
      case 'exportMeeting':
        await vscode.commands.executeCommand('dilemma.exportMinutes', str(msg.id));
        return;
      case 'deleteMeeting':
        await vscode.commands.executeCommand('dilemma.deleteMeeting', str(msg.id));
        return;
      case 'deleteMeetings':
        if (Array.isArray(msg.ids)) await vscode.commands.executeCommand('dilemma.deleteMeeting', msg.ids.map((x) => str(x)).filter(Boolean));
        return;
      case 'attachUris': {
        const uris: vscode.Uri[] = [];
        for (const raw of Array.isArray(msg.uris) ? msg.uris : []) {
          try {
            if (typeof raw === 'string' && raw.trim()) uris.push(vscode.Uri.parse(raw.trim(), true));
          } catch {
            /* not a URI */
          }
        }
        const { attachments, folders, skipped } = await readUris(uris);
        if (attachments.length) post({ type: 'attachments', attachments });
        if (folders.length) post({ type: 'folders', folders });
        if (skipped.length) post({ type: 'toast', level: 'error', text: `Not attached: ${skipped.join(', ')}` });
        return;
      }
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
      case 'skipToConclusion':
        session.skipToConclusion();
        return;
      case 'ask':
        session.ask(msg.participantId);
        return;
      case 'mute':
        session.setMuted(msg.participantId, msg.muted);
        return;
      case 'retry':
        session.retry(msg.messageId);
        return;
      case 'reopen':
        session.reopen();
        return;
      case 'analyze':
        session.analyze(msg.stage);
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
      case 'newMeeting':
        await vscode.commands.executeCommand('dilemma.newMeeting');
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
      case 'addFolders': {
        const uris = await vscode.window.showOpenDialog({
          canSelectFiles: false,
          canSelectFolders: true,
          canSelectMany: true,
          openLabel: 'Let invitees read',
          title: 'Folders the invitees may open and search (read-only)',
          defaultUri: vscode.workspace.workspaceFolders?.[0]?.uri,
        });
        const folders = (uris ?? []).filter((u) => u.scheme === 'file').map((u) => u.fsPath);
        if (folders.length) post({ type: 'folders', folders });
        return;
      }
      case 'addProvider':
        await vscode.commands.executeCommand('dilemma.addProvider');
        return;
      case 'manageProvider':
        await vscode.commands.executeCommand('dilemma.manageProvider', msg.id);
        return;
      case 'removeProvider':
        await vscode.commands.executeCommand('dilemma.removeProvider', msg.id);
        return;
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
          text: missing.length ? `Not available: ${missing.join(', ')}. See Dilemma: Show Log.` : 'All providers are ready.',
        });
        return;
      }
      case 'testParticipant':
        await this.testParticipant(msg.participant, post);
        return;
      case 'modelsOpen':
        post({ type: 'models', state: await this.models.state() });
        return;
      case 'modelSearch': {
        const query = str(msg.query).slice(0, 200);
        const source = msg.source === 'hf' ? 'hf' : msg.source === 'cloud' ? 'cloud' : 'library';
        try {
          post({ type: 'catalog', source, query, items: await this.models.search(source, query) });
        } catch (err) {
          post({ type: 'catalog', source, query, error: err instanceof Error ? err.message : String(err) });
        }
        return;
      }
      case 'modelVariants': {
        const source = msg.source === 'hf' ? 'hf' : 'library';
        const modelId = str(msg.id);
        try {
          const { items, note } = await this.models.variants(source, modelId);
          post({ type: 'variants', source, id: modelId, items, note });
        } catch (err) {
          post({ type: 'variants', source, id: modelId, error: err instanceof Error ? err.message : String(err) });
        }
        return;
      }
      case 'modelPull': {
        const name = parsePullName(str(msg.name));
        if (typeof name === 'string') this.models.pull(name);
        else post({ type: 'toast', level: 'error', text: name.error });
        return;
      }
      case 'modelCancel':
        this.models.cancel(str(msg.name));
        return;
      case 'modelDelete':
        await this.models.remove(str(msg.name));
        return;
      case 'ollamaInstall':
        await this.models.install();
        return;
      case 'ollamaStart':
        await this.models.start();
        return;
      case 'cloudSignIn':
        await this.models.signIn();
        return;
      case 'cloudSignOut':
        await this.models.signOut();
        return;
      case 'cloudAdd':
      case 'cloudRemove':
        await this.models.setCloud(str(msg.name), msg.type === 'cloudAdd');
        return;
      case 'openUrl': {
        const url = str(msg.url);
        if (/^https:\/\/(ollama\.com|huggingface\.co)\//.test(url)) await vscode.env.openExternal(vscode.Uri.parse(url));
        return;
      }
    }
  }

  private async testParticipant(p: Participant, post: (msg: HostToWebview) => void): Promise<void> {
    if (p.kind !== 'ai' || !p.provider) return;
    const provider = p.provider;
    const label = (await this.registry.info()).find((x) => x.id === provider)?.label ?? provider;
    const who = `${p.name || 'Invitee'} (${label}${p.model ? ` · ${p.model}` : ''})`;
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
            folders: [],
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
