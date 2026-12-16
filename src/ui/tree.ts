import * as vscode from 'vscode';
import { displayTitle } from '../meeting/prompts';
import type { SessionManager } from '../meeting/sessions';
import type { MeetingStore } from '../meeting/store';
import { PROVIDER_META } from '../shared/presets';
import type { Meeting } from '../shared/types';

export function relativeTime(ms: number): string {
  const s = Math.round((Date.now() - ms) / 1000);
  if (s < 45) return 'just now';
  const min = Math.round(s / 60);
  if (min < 60) return `${min} min ago`;
  const h = Math.round(min / 60);
  if (h < 24) return `${h} h ago`;
  const d = Math.round(h / 24);
  if (d < 7) return `${d} d ago`;
  return new Date(ms).toLocaleDateString();
}

export function statusText(m: Meeting, running: boolean): string {
  if (running) return 'in session';
  if (m.status === 'concluded') return 'concluded';
  if (m.status === 'active') return m.round ? `round ${m.round}` : 'open';
  return 'draft';
}

/** The Meetings list in the Dilemma sidebar. Elements are meeting ids. */
export class MeetingsTree implements vscode.TreeDataProvider<string>, vscode.Disposable {
  private readonly emitter = new vscode.EventEmitter<void>();
  readonly onDidChangeTreeData = this.emitter.event;
  private readonly disposers: (() => void)[] = [];
  private readonly clock: NodeJS.Timeout;

  constructor(
    private readonly store: MeetingStore,
    private readonly sessions: SessionManager,
  ) {
    this.disposers.push(store.onDidChange(() => this.refresh()));
    const sub = sessions.onDidChangeRunning(() => this.refresh());
    this.disposers.push(() => sub.dispose());
    // Keeps "5 min ago" honest.
    this.clock = setInterval(() => this.refresh(), 60_000);
  }

  refresh(): void {
    this.emitter.fire();
  }

  getChildren(element?: string): string[] {
    return element ? [] : this.store.list().map((m) => m.id);
  }

  getTreeItem(id: string): vscode.TreeItem {
    const m = this.store.get(id);
    if (!m) return new vscode.TreeItem('(deleted)');
    const running = this.sessions.isRunning(id);
    const item = new vscode.TreeItem(displayTitle(m), vscode.TreeItemCollapsibleState.None);
    item.id = id;
    item.description = `${statusText(m, running)} · ${relativeTime(m.updatedAt)}`;
    item.iconPath = new vscode.ThemeIcon(
      running ? 'loading~spin' : m.status === 'concluded' ? 'pass' : m.status === 'active' ? 'comment-discussion' : 'edit',
    );
    const tip = new vscode.MarkdownString();
    tip.appendMarkdown('**').appendText(displayTitle(m)).appendMarkdown('**\n\n');
    if (m.agenda.trim()) {
      const agenda = m.agenda.trim();
      tip.appendText(agenda.length > 300 ? agenda.slice(0, 299) + '…' : agenda).appendMarkdown('\n\n');
    }
    for (const p of m.participants) {
      const seat = p.kind === 'human' ? 'you' : p.provider ? PROVIDER_META[p.provider].short : 'AI';
      tip.appendMarkdown('- ').appendText(`${p.name}${p.role ? ` — ${p.role}` : ''} (${seat})`).appendMarkdown('\n');
    }
    item.tooltip = tip;
    item.contextValue = `meeting.${m.status}`;
    item.command = { command: 'dilemma.openMeeting', title: 'Open Meeting', arguments: [id] };
    return item;
  }

  dispose(): void {
    clearInterval(this.clock);
    for (const d of this.disposers) d();
    this.emitter.dispose();
  }
}
