import { randomUUID } from 'node:crypto';
import { EventEmitter } from 'node:events';
import { TurnAborted, TurnError, type Logger, type TurnRequest, type TurnResult } from '../providers/types';
import type {
  Meeting,
  MeetingMessage,
  MessageKind,
  ProviderId,
  SessionPhase,
  SessionState,
  TurnKind,
} from '../shared/types';
import { aiParticipants, chairOf, cleanResponse, humanOf, systemPrompt, turnPrompt } from './prompts';

export interface SessionDeps {
  runTurn(provider: ProviderId, req: TurnRequest): Promise<TurnResult>;
  save(meeting: Meeting): Promise<void> | void;
  log: Logger;
  /** Working directory for CLI turns. */
  cwd(workspaceAccess: boolean): string;
  limits(): { timeoutMs: number; maxTranscriptChars: number };
}

export interface SessionEvents {
  state: [SessionState];
  meeting: [Meeting];
  turnStart: [{ messageId: string; participantId: string; kind: TurnKind; round: number }];
  delta: [{ messageId: string; text: string }];
  reset: [{ messageId: string }];
  turnEnd: [{ messageId: string }];
}

interface QueueItem {
  participantId: string;
  kind: TurnKind;
}

interface CurrentTurn {
  messageId: string;
  participantId: string;
  kind: TurnKind;
  abort: AbortController;
  text: string;
  activity?: string;
}

type Outcome = 'ok' | 'error' | 'aborted';

/**
 * Runs one meeting: who speaks when, what each invitee is told, and how the
 * human's remarks, pauses, stops and the final conclusion fit in.
 */
export class MeetingSession {
  private readonly emitter = new EventEmitter();
  private queue: QueueItem[] = [];
  private phase: SessionPhase;
  private running = false;
  private awaitingUser = false;
  private pauseRequested = false;
  private concludeRequested = false;
  private pendingUser: string[] = [];
  private current?: CurrentTurn;
  private disposed = false;
  private stateTimer?: NodeJS.Timeout;
  /** Index in the transcript where the current conclusion phase began. */
  private conclusionFrom = 0;

  constructor(
    public readonly meeting: Meeting,
    private readonly deps: SessionDeps,
  ) {
    this.emitter.setMaxListeners(50);
    this.phase = meeting.status === 'draft' ? 'setup' : meeting.status === 'concluded' ? 'concluded' : 'discussion';
    // A meeting reloaded mid-discussion waits for the human to pick it up again.
    this.awaitingUser = meeting.status === 'active';
  }

  on<K extends keyof SessionEvents>(event: K, listener: (...args: SessionEvents[K]) => void): () => void {
    this.emitter.on(event, listener as (...args: unknown[]) => void);
    return () => this.emitter.off(event, listener as (...args: unknown[]) => void);
  }

  private emit<K extends keyof SessionEvents>(event: K, ...args: SessionEvents[K]): void {
    this.emitter.emit(event, ...args);
  }

  get isRunning(): boolean {
    return this.running;
  }

  get state(): SessionState {
    const m = this.meeting;
    return {
      phase: this.phase,
      running: this.running,
      speakingId: this.current?.participantId,
      speakingKind: this.current?.kind,
      activity: this.current?.activity,
      queue: this.queue.map((q) => q.participantId),
      awaitingUser: !this.running && this.awaitingUser && m.status === 'active',
      pauseRequested: this.pauseRequested || this.concludeRequested,
      pendingUser: [...this.pendingUser],
      plannedRoundsDone:
        m.round > m.settings.rounds || (m.round === m.settings.rounds && !this.queue.some((q) => q.kind === 'speech')),
    };
  }

  // ---------------------------------------------------------------- commands

  /** Opens the meeting: round 1 starts with everyone's opening position. */
  start(): void {
    const m = this.meeting;
    if (m.status !== 'draft' || this.running) return;
    m.status = 'active';
    m.round = 0;
    m.messages = [];
    m.conclusion = undefined;
    this.phase = 'discussion';
    this.queue = [];
    this.startRound();
    this.changed();
    void this.pump();
  }

  /** The human speaks. Mentioned invitees (@Name) answer first; otherwise the room responds. */
  say(raw: string): void {
    const text = raw.trim();
    const m = this.meeting;
    if (!text || m.status === 'draft' || this.disposed) return;
    if (this.running) {
      this.pendingUser.push(text);
      this.emitState();
      return;
    }
    if (m.status === 'concluded') this.reopenInternal();
    this.appendHuman(text);
    const mentioned = this.mentions(text);
    if (mentioned.length) {
      this.queueDirected(mentioned);
    } else if (!this.queue.length && this.phase === 'discussion') {
      this.startRound();
    }
    this.changed();
    void this.pump();
  }

  /** Resume a paused round, or start the next one. */
  continue(): void {
    const m = this.meeting;
    if (this.running || m.status !== 'active' || this.disposed) return;
    if (!this.queue.length && this.phase === 'discussion') {
      this.startRound();
      this.changed();
    }
    void this.pump();
  }

  /** Stop after the current speaker. */
  pause(): void {
    if (!this.running) return;
    this.pauseRequested = true;
    this.emitState();
  }

  /** Cut the current speaker off now. */
  stop(): void {
    this.pauseRequested = false;
    this.concludeRequested = false;
    this.current?.abort.abort();
    this.emitState();
  }

  /** Wrap up: closing statements (if enabled), then the chair's conclusion. */
  conclude(): void {
    const m = this.meeting;
    if (m.status === 'draft' || this.disposed) return;
    if (this.phase === 'closing' || this.phase === 'conclusion') return;
    if (this.running) {
      // Let the current speaker finish, then wrap up.
      this.concludeRequested = true;
      this.emitState();
      return;
    }
    if (m.status === 'concluded') this.reopenInternal();
    this.beginClosing();
    this.changed();
    void this.pump();
  }

  /** Give a specific invitee the floor next. */
  ask(participantId: string): void {
    const m = this.meeting;
    const p = m.participants.find((x) => x.id === participantId);
    if (!p || p.kind !== 'ai' || m.status === 'draft' || this.disposed) return;
    if (m.status === 'concluded' && !this.running) this.reopenInternal();
    this.queue.unshift({ participantId, kind: 'speech' });
    this.changed();
    void this.pump();
  }

  /** Run a failed turn again. */
  retry(messageId: string): void {
    const m = this.meeting;
    if (this.running) return;
    const idx = m.messages.findIndex((x) => x.id === messageId);
    const msg = m.messages[idx];
    if (!msg?.retry) return;
    m.messages.splice(idx, 1);
    this.queue.unshift({ participantId: msg.retry.participantId, kind: msg.retry.turnKind });
    if (msg.retry.turnKind === 'conclusion') {
      this.phase = 'conclusion';
      this.conclusionFrom = idx;
    } else if (msg.retry.turnKind === 'closing') {
      this.phase = 'closing';
    }
    this.changed();
    void this.pump();
  }

  /** Reopen a concluded meeting for more discussion. */
  reopen(): void {
    if (this.meeting.status !== 'concluded' || this.running) return;
    this.reopenInternal();
    this.awaitingUser = true;
    this.changed();
  }

  /** Back to the setup screen; only before anyone has spoken. */
  resetToDraft(): boolean {
    const m = this.meeting;
    if (this.running || m.messages.some((x) => x.kind === 'speech' || x.kind === 'closing' || x.kind === 'conclusion')) {
      return false;
    }
    m.status = 'draft';
    m.messages = [];
    m.round = 0;
    m.conclusion = undefined;
    this.phase = 'setup';
    this.queue = [];
    this.awaitingUser = false;
    this.changed();
    return true;
  }

  dispose(): void {
    this.disposed = true;
    this.current?.abort.abort();
    if (this.stateTimer) clearTimeout(this.stateTimer);
    this.emitter.removeAllListeners();
  }

  // ---------------------------------------------------------------- engine

  private async pump(): Promise<void> {
    if (this.running || this.disposed) return;
    this.running = true;
    this.awaitingUser = false;
    this.emitState();
    try {
      while (!this.disposed) {
        const heardHuman = this.flushPendingUser();
        if (this.concludeRequested) {
          this.beginClosing();
          this.changed();
          continue;
        }
        if (this.pauseRequested) {
          this.pauseRequested = false;
          this.awaitingUser = true;
          break;
        }
        const item = this.queue.shift();
        if (!item) {
          if (heardHuman && this.phase === 'discussion') {
            // The human spoke as the round ended: the room responds.
            this.startRound();
            this.changed();
            continue;
          }
          if (this.advancePhase()) continue;
          break;
        }
        const outcome = await this.runTurn(item);
        if (outcome === 'ok') continue;
        if (outcome === 'aborted' && this.concludeRequested) continue;
        this.awaitingUser = true;
        break;
      }
    } catch (err) {
      this.deps.log.error(`Meeting engine error: ${err instanceof Error ? err.stack ?? err.message : String(err)}`);
      this.awaitingUser = true;
    } finally {
      this.running = false;
      // Remarks typed while the last turn ran are part of the record even when the room stops.
      if (this.pendingUser.length && !this.disposed) {
        for (const text of this.pendingUser.splice(0)) this.appendHuman(text);
        this.awaitingUser = this.meeting.status === 'active';
        this.changed();
      }
      this.emitState();
    }
  }

  /** Decides what happens when nobody is queued. Returns true to keep going. */
  private advancePhase(): boolean {
    const m = this.meeting;
    switch (this.phase) {
      case 'discussion':
        if (m.settings.pauseAfterRound) {
          this.awaitingUser = true;
          return false;
        }
        if (m.round < m.settings.rounds) this.startRound();
        else this.beginClosing();
        this.changed();
        return true;
      case 'closing':
        this.queueConclusion();
        this.changed();
        return true;
      case 'conclusion': {
        if (!m.messages.slice(this.conclusionFrom).some((x) => x.kind === 'conclusion')) {
          this.queueConclusion(false);
          return true;
        }
        m.status = 'concluded';
        this.phase = 'concluded';
        this.awaitingUser = false;
        this.changed();
        return false;
      }
      default:
        return false;
    }
  }

  private startRound(): void {
    const m = this.meeting;
    m.round += 1;
    let order = aiParticipants(m).map((p) => p.id);
    if (m.settings.turnOrder === 'shuffle' && order.length > 1) {
      order = shuffle(order);
      const lastSpeaker = [...m.messages].reverse().find((x) => x.kind === 'speech')?.speakerId;
      if (order[0] === lastSpeaker) [order[0], order[1]] = [order[1], order[0]];
    }
    this.queue.push(...order.map((participantId): QueueItem => ({ participantId, kind: 'speech' })));
    this.system(m.round <= m.settings.rounds ? `Round ${m.round} of ${m.settings.rounds}` : `Round ${m.round} (extra)`);
  }

  private beginClosing(): void {
    this.concludeRequested = false;
    this.pauseRequested = false;
    this.queue = [];
    const ais = aiParticipants(this.meeting);
    if (this.meeting.settings.closingStatements && ais.length) {
      this.phase = 'closing';
      this.system('Closing statements');
      this.queue = ais.map((p): QueueItem => ({ participantId: p.id, kind: 'closing' }));
    } else {
      this.queueConclusion();
    }
  }

  private queueConclusion(announce = true): void {
    const chair = chairOf(this.meeting);
    if (this.phase !== 'conclusion') this.conclusionFrom = this.meeting.messages.length;
    this.phase = 'conclusion';
    if (!chair) return;
    if (announce) this.system(`Conclusion by ${chair.name}`);
    this.queue = [{ participantId: chair.id, kind: 'conclusion' }];
  }

  private reopenInternal(): void {
    this.meeting.status = 'active';
    this.meeting.conclusion = undefined;
    this.phase = 'discussion';
    this.system('Meeting reopened');
  }

  private flushPendingUser(): boolean {
    if (!this.pendingUser.length) return false;
    for (const text of this.pendingUser.splice(0)) {
      this.appendHuman(text);
      this.queueDirected(this.mentions(text));
    }
    this.changed();
    return true;
  }

  /** Mentioned invitees answer next; that answer counts as their turn in the current round. */
  private queueDirected(ids: string[]): void {
    if (!ids.length) return;
    const mentioned = new Set(ids);
    this.queue = this.queue.filter((q) => !(q.kind === 'speech' && mentioned.has(q.participantId)));
    this.queue.unshift(...ids.map((participantId): QueueItem => ({ participantId, kind: 'directed' })));
  }

  private async runTurn(item: QueueItem): Promise<Outcome> {
    const m = this.meeting;
    const p = m.participants.find((x) => x.id === item.participantId);
    if (!p || p.kind !== 'ai' || !p.provider) return 'ok';
    const messageId = randomUUID();
    const abort = new AbortController();
    const turn: CurrentTurn = { messageId, participantId: p.id, kind: item.kind, abort, text: '', activity: 'thinking' };
    this.current = turn;
    this.emit('turnStart', { messageId, participantId: p.id, kind: item.kind, round: m.round });
    this.emitState();

    const started = Date.now();
    const limits = this.deps.limits();
    const messageKind: MessageKind =
      item.kind === 'closing' ? 'closing' : item.kind === 'conclusion' ? 'conclusion' : 'speech';
    try {
      const res = await this.deps.runTurn(p.provider, {
        systemPrompt: systemPrompt(m, p, item.kind),
        prompt: turnPrompt(m, p, item.kind, limits.maxTranscriptChars),
        model: p.model ?? '',
        effort: p.effort ?? '',
        cwd: this.deps.cwd(m.settings.workspaceAccess),
        workspaceAccess: m.settings.workspaceAccess,
        signal: abort.signal,
        timeoutMs: limits.timeoutMs,
        onDelta: (text) => {
          if (this.current !== turn) return;
          turn.text += text;
          if (turn.activity) {
            turn.activity = undefined;
            this.emitStateSoon();
          }
          this.emit('delta', { messageId, text });
        },
        onReset: () => {
          if (this.current !== turn) return;
          turn.text = '';
          this.emit('reset', { messageId });
        },
        onActivity: (activity) => {
          if (this.current !== turn || turn.activity === activity) return;
          turn.activity = activity;
          this.emitStateSoon();
        },
      });
      const text = item.kind === 'conclusion' ? res.text.trim() : cleanResponse(res.text, p, m);
      if (!text) throw new TurnError(`${p.name} gave an empty answer.`);
      m.messages.push({
        id: messageId,
        speakerId: p.id,
        kind: messageKind,
        text,
        round: m.round,
        ts: Date.now(),
        model: res.model || p.model || undefined,
        durationMs: Date.now() - started,
        tokens: res.tokens,
        costUsd: res.costUsd,
      });
      if (item.kind === 'conclusion') m.conclusion = text;
      return 'ok';
    } catch (err) {
      if (abort.signal.aborted || err instanceof TurnAborted) {
        const partial = turn.text.trim();
        if (partial && item.kind !== 'conclusion') {
          m.messages.push({
            id: messageId,
            speakerId: p.id,
            kind: messageKind,
            text: cleanResponse(partial, p, m),
            round: m.round,
            ts: Date.now(),
            durationMs: Date.now() - started,
            interrupted: true,
          });
        }
        return 'aborted';
      }
      const message = err instanceof Error ? err.message : String(err);
      const detail = err instanceof TurnError && err.detail && err.detail !== message ? `\n${err.detail}` : '';
      this.deps.log.error(`${p.name} (${p.provider}/${p.model || 'default'}) failed: ${message}${detail}`);
      m.messages.push({
        id: messageId,
        speakerId: p.id,
        kind: 'error',
        text: message,
        round: m.round,
        ts: Date.now(),
        retry: { participantId: p.id, turnKind: item.kind },
      });
      return 'error';
    } finally {
      this.current = undefined;
      // The finished message goes out before turnEnd, so the live bubble is replaced without a gap.
      this.changed();
      this.emit('turnEnd', { messageId });
    }
  }

  // ---------------------------------------------------------------- helpers

  private appendHuman(text: string): void {
    const human = humanOf(this.meeting);
    if (!human) return;
    const msg: MeetingMessage = {
      id: randomUUID(),
      speakerId: human.id,
      kind: 'speech',
      text,
      round: this.meeting.round,
      ts: Date.now(),
    };
    this.meeting.messages.push(msg);
  }

  private system(text: string): void {
    this.meeting.messages.push({
      id: randomUUID(),
      speakerId: 'system',
      kind: 'system',
      text,
      round: this.meeting.round,
      ts: Date.now(),
    });
  }

  /** AI invitees addressed with @Name (or @FirstName), in the order they are mentioned. */
  private mentions(text: string): string[] {
    const lower = text.toLowerCase();
    const hits: { index: number; id: string }[] = [];
    for (const p of aiParticipants(this.meeting)) {
      const names = new Set([p.name, p.name.split(/\s+/)[0], p.name.replace(/\s+/g, '')].map((n) => n.toLowerCase()));
      let best = -1;
      for (const n of names) {
        if (!n) continue;
        let from = 0;
        while (true) {
          const i = lower.indexOf('@' + n, from);
          if (i < 0) break;
          const next = lower.charAt(i + 1 + n.length);
          if (!next || !/[\p{L}\p{N}_]/u.test(next)) {
            if (best < 0 || i < best) best = i;
            break;
          }
          from = i + 1;
        }
      }
      if (best >= 0) hits.push({ index: best, id: p.id });
    }
    return hits.sort((a, b) => a.index - b.index).map((h) => h.id);
  }

  /** Records a change: persist the meeting and tell listeners. */
  private changed(): void {
    const m = this.meeting;
    m.updatedAt = Date.now();
    try {
      void Promise.resolve(this.deps.save(m)).catch((err) => this.deps.log.error(`Could not save meeting: ${String(err)}`));
    } catch (err) {
      this.deps.log.error(`Could not save meeting: ${String(err)}`);
    }
    this.emit('meeting', m);
    this.emitState();
  }

  private emitState(): void {
    if (this.stateTimer) {
      clearTimeout(this.stateTimer);
      this.stateTimer = undefined;
    }
    if (!this.disposed) this.emit('state', this.state);
  }

  private emitStateSoon(): void {
    if (this.stateTimer || this.disposed) return;
    this.stateTimer = setTimeout(() => {
      this.stateTimer = undefined;
      this.emitState();
    }, 150);
  }
}

function shuffle<T>(items: T[]): T[] {
  const a = [...items];
  for (let i = a.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    [a[i], a[j]] = [a[j], a[i]];
  }
  return a;
}
