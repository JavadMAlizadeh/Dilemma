import * as fs from 'node:fs';
import * as path from 'node:path';
import * as vscode from 'vscode';
import type { ProviderRegistry } from '../providers/registry';
import type { Logger } from '../providers/types';
import { MeetingSession } from './session';
import type { MeetingStore } from './store';

/** One live session per open meeting, kept alive when its panel is closed. */
export class SessionManager implements vscode.Disposable {
  private readonly sessions = new Map<string, MeetingSession>();
  private readonly runningChanged = new vscode.EventEmitter<string>();
  readonly onDidChangeRunning = this.runningChanged.event;
  private readonly roomDir: string;

  constructor(
    private readonly store: MeetingStore,
    private readonly registry: ProviderRegistry,
    private readonly log: Logger,
    storageDir: string,
  ) {
    this.roomDir = path.join(storageDir, 'room');
  }

  get(id: string): MeetingSession | undefined {
    const existing = this.sessions.get(id);
    if (existing) return existing;
    const meeting = this.store.get(id);
    if (!meeting) return undefined;
    const session = new MeetingSession(meeting, {
      runTurn: (provider, req) => this.registry.runTurn(provider, req),
      save: (m) => this.store.save(m),
      log: this.log,
      cwd: (workspaceAccess) => this.cwd(workspaceAccess),
      limits: () => {
        const c = vscode.workspace.getConfiguration('dilemma');
        return {
          timeoutMs: Math.max(30, c.get<number>('turnTimeoutSeconds', 600)) * 1000,
          maxTranscriptChars: Math.max(4000, c.get<number>('maxTranscriptChars', 60000)),
        };
      },
    });
    let wasRunning = false;
    session.on('state', (state) => {
      if (state.running !== wasRunning) {
        wasRunning = state.running;
        this.runningChanged.fire(id);
      }
    });
    this.sessions.set(id, session);
    return session;
  }

  isRunning(id: string): boolean {
    return this.sessions.get(id)?.isRunning ?? false;
  }

  disposeSession(id: string): void {
    this.sessions.get(id)?.dispose();
    this.sessions.delete(id);
  }

  /** An empty folder where invitees run when they may not see the workspace. */
  neutralCwd(): string {
    fs.mkdirSync(this.roomDir, { recursive: true });
    return this.roomDir;
  }

  private cwd(workspaceAccess: boolean): string {
    const folder = vscode.workspace.workspaceFolders?.[0]?.uri;
    if (workspaceAccess && folder?.scheme === 'file') return folder.fsPath;
    return this.neutralCwd();
  }

  dispose(): void {
    for (const s of this.sessions.values()) s.dispose();
    this.sessions.clear();
    this.runningChanged.dispose();
  }
}
