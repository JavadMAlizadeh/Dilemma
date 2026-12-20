import { randomUUID } from 'node:crypto';
import { EventEmitter } from 'node:events';
import { TurnAborted, TurnError, type Logger, type TurnRequest, type TurnResult } from '../providers/types';
import type {
  Attachment,
  LiveTurn,
  Meeting,
  MeetingPatch,
  MeetingMessage,
  MessageKind,
  ProviderId,
  SessionPhase,
  SessionState,
  TurnKind,
} from '../shared/types';
import {
  ANALYST_SYSTEM_PROMPT,
  alignmentPrompt,
  alignmentSchema,
  analystOf,
  meetingAtStage,
  parseAlignment,
  roundOfStage,
  stageHasSpeech,
  stageOfRound,
  upsertSnapshot,
} from './alignment';
import { aiParticipants, chairOf, cleanResponse, humanOf, systemPrompt, turnPrompt } from './prompts';

export interface SessionDeps {
  runTurn(provider: ProviderId, req: TurnRequest): Promise<TurnResult>;
  save(meeting: Meeting): Promise<void> | void;
  log: Logger;
  /** Folders the invitees may read in this meeting (that still exist). */
  folders(meeting: Meeting): string[];
  /** An empty folder to run turns in when there is nothing to read. */
  neutralCwd(): string;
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

interface PendingRemark {
  text: string;
  attachments: string[];
}

interface QueueItem {
  participantId: string;
  kind: TurnKind;
  /** A turn of the blind round: the member sees nobody else's answer in it. */
  blind?: boolean;
}

interface CurrentTurn {
  messageId: string;
  participantId: string;
  kind: TurnKind;
  blind?: boolean;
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
  /** Remarks sent while someone was speaking, heard once they finish. */
  private pendingUser: PendingRemark[] = [];
  private current?: CurrentTurn;
  private disposed = false;
  private stateTimer?: NodeJS.Timeout;
  /** Index in the transcript where the current conclusion phase began. */
  private conclusionFrom = 0;
  /** Alignment analyses in flight, by stage. */
  private readonly analyses = new Map<string, AbortController>();
  /** Transcript length each stage was last analyzed at, to skip repeats. */
  private readonly analyzedAt = new Map<string, number>();
  /** The blind round waits for the human's own answer before any member speaks. */
  private blindAnswerDue = false;
  /** Everyone answered the blind round alike: the offer to skip the discussion, until the human picks. */
  private skipOffer?: { position: string; count: number };
  /** The end of the blind round has been checked for a shared answer (once per meeting). */
  private skipChecked = false;
  /** Alignment maps running in the background, by stage, so the skip check can wait for round 1's. */
  private readonly analysisRuns = new Map<string, Promise<void>>();

  constructor(
    public readonly meeting: Meeting,
    private readonly deps: SessionDeps,
  ) {
    this.emitter.setMaxListeners(50);
    this.phase = meeting.status === 'draft' ? 'setup' : meeting.status === 'concluded' ? 'concluded' : 'discussion';
    // A meeting reloaded mid-discussion waits for the human to pick it up again.
    this.awaitingUser = meeting.status === 'active';
    // A blind round cut off by a reload is finished blind: by its queue, and by the human's answer first
    // if nobody had answered yet and they take the floor.
    if (meeting.status === 'active' && this.resumeBlindRound()) {
      const anyAnswer = meeting.messages.some((x) => x.round === 1 && x.blind);
      this.blindAnswerDue = !anyAnswer && meeting.settings.pauseAfterRound && !!humanOf(meeting);
    } else if (meeting.status === 'active') {
      // A reload while the offer to skip stood: it stands again, from the stored map of round 1.
      this.skipChecked = true;
      if (this.skipCheckDue(true)) this.skipOffer = this.blindAgreement();
    }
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

  /** The turn being spoken right now, with the text so far. */
  get liveTurn(): LiveTurn | undefined {
    const c = this.current;
    return c ? { messageId: c.messageId, participantId: c.participantId, kind: c.kind, text: c.text } : undefined;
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
      pendingUser: this.pendingUser.map((r) => r.text),
      plannedRoundsDone:
        m.round > m.settings.rounds || (m.round === m.settings.rounds && !this.queue.some((q) => q.kind === 'speech')),
      analyzing: [...this.analyses.keys()],
      blindAnswerDue: this.blindAnswerDue && !this.running && m.status === 'active',
      skipOffer: !this.running && m.status === 'active' ? this.skipOffer : undefined,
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
    this.clearAlignment();
    this.phase = 'discussion';
    this.queue = [];
    this.skipChecked = false;
    this.skipOffer = undefined;
    this.startRound();
    if (this.queue.some((q) => q.blind) && m.settings.pauseAfterRound && humanOf(m)) {
      // The human answers first, before any member's answer can be seen; Continue skips it.
      this.blindAnswerDue = true;
      this.awaitingUser = true;
      this.changed();
      return;
    }
    this.changed();
    void this.pump();
  }

  /**
   * The human speaks. Mentioned invitees (@Name) answer first; otherwise the room responds.
   * Attached files join the meeting's attachments, so every later turn sees them.
   */
  say(raw: string, attachments: Attachment[] = []): void {
    const m = this.meeting;
    if (m.status === 'draft' || this.disposed) return;
    const names = this.attach(attachments);
    const text = raw.trim() || (names.length ? `I've attached ${names.join(', ')}.` : '');
    if (!text) return;
    if (this.running) {
      this.pendingUser.push({ text, attachments: names });
      if (names.length) this.changed();
      else this.emitState();
      return;
    }
    if (m.status === 'concluded') this.reopenInternal();
    if (this.blindAnswerDue) {
      // The human's own answer to the blind round: nobody sees it until everyone has answered.
      this.blindAnswerDue = false;
      this.appendHuman(text, names, true);
      this.changed();
      void this.pump();
      return;
    }
    this.appendHuman(text, names);
    const mentioned = this.mentions(text);
    if (mentioned.length) {
      this.queueDirected(mentioned);
    } else if (!this.queue.length && this.phase === 'discussion') {
      this.startRound();
    }
    this.changed();
    void this.pump();
  }

  /**
   * Changes a meeting that has started. Settings take effect from the next turn
   * (rounds, answer length, order, chair...); folders from the next turn too.
   */
  configure(patch: MeetingPatch): void {
    const m = this.meeting;
    if (this.disposed) return;
    if (typeof patch.title === 'string') m.title = patch.title.trim().slice(0, 200);
    if (patch.settings) {
      const s = patch.settings;
      const next = { ...m.settings };
      if (s.rounds !== undefined) next.rounds = Math.max(1, Math.min(12, Math.round(Number(s.rounds)) || next.rounds));
      if (s.responseLength && ['brief', 'standard', 'detailed'].includes(s.responseLength)) next.responseLength = s.responseLength;
      if (s.turnOrder === 'fixed' || s.turnOrder === 'shuffle') next.turnOrder = s.turnOrder;
      if (typeof s.pauseAfterRound === 'boolean') next.pauseAfterRound = s.pauseAfterRound;
      if (typeof s.closingStatements === 'boolean') next.closingStatements = s.closingStatements;
      if (typeof s.trackAlignment === 'boolean') next.trackAlignment = s.trackAlignment;
      if (typeof s.blindFirstRound === 'boolean') next.blindFirstRound = s.blindFirstRound;
      if (typeof s.skipWhenAgreed === 'boolean') next.skipWhenAgreed = s.skipWhenAgreed;
      if (typeof s.workspaceAccess === 'boolean') next.workspaceAccess = s.workspaceAccess;
      if (typeof s.chairId === 'string' && aiParticipants(m).some((p) => p.id === s.chairId)) next.chairId = s.chairId;
      m.settings = next;
    }
    if (Array.isArray(patch.folders)) {
      m.folders = [...new Set(patch.folders.filter((f) => typeof f === 'string' && f.trim() !== ''))];
    }
    this.changed();
  }

  /** Resume a paused round, or start the next one. */
  continue(): void {
    const m = this.meeting;
    if (this.running || m.status !== 'active' || this.disposed) return;
    // Continue while the blind round waits for the human: they skip their own answer.
    this.blindAnswerDue = false;
    if (!this.queue.length && this.phase === 'discussion') {
      if (!this.startRound()) return;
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

  /**
   * Takes the offer to skip the discussion: everyone answered the blind round alike, so the chair writes
   * the conclusion now. No closing statements: they would repeat the blind answers.
   */
  skipToConclusion(): void {
    const m = this.meeting;
    const offer = this.skipOffer;
    if (!offer || this.running || m.status !== 'active' || this.disposed) return;
    this.skipOffer = undefined;
    this.awaitingUser = false;
    this.system(`Discussion skipped: ${offer.count === 2 ? 'both' : `all ${offer.count}`} gave the same answer in the blind round`);
    this.queue = [];
    this.queueConclusion();
    this.changed();
    void this.pump();
  }

  /** Give a specific invitee the floor next. */
  ask(participantId: string): void {
    const m = this.meeting;
    const p = m.participants.find((x) => x.id === participantId);
    if (!p || p.kind !== 'ai' || m.status === 'draft' || this.disposed) return;
    if (m.status === 'concluded' && !this.running) this.reopenInternal();
    this.queue.splice(this.afterBlind(), 0, { participantId, kind: 'speech' });
    this.changed();
    void this.pump();
  }

  /**
   * Mutes or unmutes an invitee. Muting takes them out of the rest of this round;
   * unmuting brings them back from the next round. @mentions still reach them.
   */
  setMuted(participantId: string, muted: boolean): void {
    const p = this.meeting.participants.find((x) => x.id === participantId);
    if (!p || p.kind !== 'ai' || this.disposed || !!p.muted === muted) return;
    p.muted = muted || undefined;
    if (muted) this.queue = this.queue.filter((q) => !(q.participantId === p.id && (q.kind === 'speech' || q.kind === 'closing')));
    this.changed();
  }

  /** Run a failed turn again. */
  retry(messageId: string): void {
    const m = this.meeting;
    if (this.running) return;
    const idx = m.messages.findIndex((x) => x.id === messageId);
    const msg = m.messages[idx];
    if (!msg?.retry) return;
    m.messages.splice(idx, 1);
    this.queue.unshift({ participantId: msg.retry.participantId, kind: msg.retry.turnKind, blind: msg.retry.blind || undefined });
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
    this.clearAlignment();
    this.phase = 'setup';
    this.queue = [];
    this.awaitingUser = false;
    this.blindAnswerDue = false;
    this.skipOffer = undefined;
    this.skipChecked = false;
    this.changed();
    return true;
  }

  /**
   * Map the alignment for one stage ("r2", "final") again, or, with no stage,
   * for every finished stage that has no snapshot yet.
   */
  analyze(stage?: string): void {
    const m = this.meeting;
    if (m.status === 'draft' || this.disposed) return;
    if (stage) {
      if (stageHasSpeech(m, stage)) this.requestAlignment(stage, true);
      return;
    }
    const have = new Set((m.alignment ?? []).filter((x) => !x.error).map((x) => x.stage));
    const roundInProgress = this.running && this.phase === 'discussion' && this.queue.some((q) => q.kind === 'speech');
    for (let r = 1; r <= m.round; r++) {
      if (r === m.round && roundInProgress) continue;
      const st = stageOfRound(r);
      if (!have.has(st) && stageHasSpeech(m, st)) this.requestAlignment(st, true);
    }
    if (m.status === 'concluded' && !have.has('final') && stageHasSpeech(m, 'final')) this.requestAlignment('final', true);
  }

  /**
   * Picks up maps that never finished: a stage with no snapshot at all (not even an error) was cut off,
   * e.g. by a VS Code reload while it was being mapped. Called when the meeting is opened; honours the
   * meeting's setting, like the automatic maps after each round. A round still being spoken is left alone.
   */
  resumeAlignment(): void {
    const m = this.meeting;
    if (m.status === 'draft' || this.disposed || !m.settings.trackAlignment) return;
    const seen = new Set((m.alignment ?? []).map((x) => x.stage));
    const speakers = aiParticipants(m).filter((p) => !p.muted);
    for (let r = 1; r <= m.round; r++) {
      const st = stageOfRound(r);
      if (seen.has(st) || !stageHasSpeech(m, st)) continue;
      const finished =
        r < m.round || m.status === 'concluded' || speakers.every((p) => m.messages.some((x) => x.round === r && x.kind === 'speech' && x.speakerId === p.id));
      if (finished) this.requestAlignment(st);
    }
    if (m.status === 'concluded' && !seen.has('final') && stageHasSpeech(m, 'final')) this.requestAlignment('final');
  }

  dispose(): void {
    this.disposed = true;
    for (const a of this.analyses.values()) a.abort();
    this.analyses.clear();
    this.current?.abort.abort();
    if (this.stateTimer) clearTimeout(this.stateTimer);
    this.emitter.removeAllListeners();
  }

  // ---------------------------------------------------------------- engine

  private async pump(): Promise<void> {
    if (this.running || this.disposed) return;
    this.running = true;
    this.awaitingUser = false;
    // Whatever the human did instead (Continue, a remark, Conclude, Give the floor) declines the offer to skip.
    this.skipOffer = undefined;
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
          if (this.phase === 'discussion') this.requestAlignment(stageOfRound(this.meeting.round));
          if (!heardHuman && this.skipCheckDue()) {
            // The blind round is over: wait for the chair's map of it, and offer to skip the discussion
            // if everyone answered alike. A remark, Pause or Conclude given meanwhile goes first.
            this.skipChecked = true;
            await this.analysisRuns.get(stageOfRound(1));
            if (this.disposed) break;
            const offer = this.blindAgreement();
            if (offer && !this.concludeRequested && !this.pauseRequested && !this.pendingUser.length) {
              this.skipOffer = offer;
              this.awaitingUser = true;
              break;
            }
            continue;
          }
          if (heardHuman && this.phase === 'discussion') {
            // The human spoke as the round ended: the room responds.
            if (this.startRound()) {
              this.changed();
              continue;
            }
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
        for (const r of this.pendingUser.splice(0)) this.appendHuman(r.text, r.attachments);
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
        if (m.round >= m.settings.rounds) this.beginClosing();
        else if (!this.startRound()) {
          this.awaitingUser = true;
          return false;
        }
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
        this.requestAlignment('final');
        this.changed();
        return false;
      }
      default:
        return false;
    }
  }

  /** Queues everyone not muted for a new round. False when all are muted (the view says so). */
  private startRound(): boolean {
    const m = this.meeting;
    const ais = aiParticipants(m);
    const speaking = ais.filter((p) => !p.muted);
    if (!speaking.length) return false;
    m.round += 1;
    let order = speaking.map((p) => p.id);
    if (m.settings.turnOrder === 'shuffle' && order.length > 1) {
      order = shuffle(order);
      const lastSpeaker = [...m.messages].reverse().find((x) => x.kind === 'speech')?.speakerId;
      if (order[0] === lastSpeaker) [order[0], order[1]] = [order[1], order[0]];
    }
    // Only the meeting's first round is blind; nobody has answered anything before it.
    const blind = m.settings.blindFirstRound && m.round === 1 ? true : undefined;
    this.queue.push(...order.map((participantId): QueueItem => ({ participantId, kind: 'speech', blind })));
    const out = ais.filter((p) => p.muted).map((p) => p.name);
    let label = m.round <= m.settings.rounds ? `Round ${m.round} of ${m.settings.rounds}` : `Round ${m.round} (extra)`;
    if (blind) label += ' · blind: everyone answers without seeing the others';
    this.system(out.length ? `${label} · ${listNames(out)} ${out.length === 1 ? 'sits' : 'sit'} out` : label);
    return true;
  }

  /**
   * A blind round whose queue was lost (VS Code reloaded mid-round) is finished, still blind,
   * by the members who haven't answered yet. A member whose turn failed is left out: their error keeps
   * its Retry. False when there is no unfinished blind round.
   */
  private resumeBlindRound(): boolean {
    const m = this.meeting;
    if (m.round !== 1 || !m.settings.blindFirstRound) return false;
    const answered = new Set(m.messages.filter((x) => x.round === 1 && (x.blind || x.kind === 'error')).map((x) => x.speakerId));
    const spoke = m.messages.some((x) => x.round === 1 && !x.blind && x.kind === 'speech' && x.speakerId !== humanOf(m)?.id);
    if (spoke) return false;
    const missing = aiParticipants(m).filter((p) => !p.muted && !answered.has(p.id));
    if (!missing.length) return false;
    this.queue.push(...missing.map((p): QueueItem => ({ participantId: p.id, kind: 'speech', blind: true })));
    return true;
  }

  /** Where a turn asked for during the blind round goes: after its last blind turn, so nobody's answer leaks into it. */
  private afterBlind(): number {
    let i = this.queue.length;
    while (i > 0 && !this.queue[i - 1].blind) i--;
    return i;
  }

  /**
   * The blind round has just ended (or, on a reload, ended with nothing after it) and may end the
   * meeting early: the setting and the map are on, round 1 was only the blind answers, every member
   * not sitting out gave one, and at least two answers came in.
   */
  private skipCheckDue(reloaded = false): boolean {
    const m = this.meeting;
    const s = m.settings;
    if (!s.skipWhenAgreed || !s.blindFirstRound || !s.trackAlignment) return false;
    if ((!reloaded && this.skipChecked) || this.phase !== 'discussion' || m.round !== 1 || this.queue.length) return false;
    const r1 = m.messages.filter((x) => x.round === 1 && x.kind === 'speech');
    if (r1.some((x) => !x.blind) || m.messages.some((x) => x.round === 1 && x.kind === 'error')) return false;
    const answered = new Set(r1.map((x) => x.speakerId));
    if (!aiParticipants(m).filter((p) => !p.muted).every((p) => answered.has(p.id))) return false;
    return answered.size >= 2;
  }

  /**
   * The position everyone who answered blind shares, by the chair's map of round 1; undefined when
   * the map is missing or failed, or anyone is in another group or none.
   */
  private blindAgreement(): { position: string; count: number } | undefined {
    const m = this.meeting;
    const snap = m.alignment?.find((x) => x.stage === stageOfRound(1) && !x.error);
    if (!snap) return undefined;
    const answered = [...new Set(m.messages.filter((x) => x.round === 1 && x.kind === 'speech' && x.blind).map((x) => x.speakerId))];
    const groups = new Set(answered.map((id) => snap.positions.find((x) => x.participantId === id)?.group ?? null));
    const [key] = [...groups];
    if (groups.size !== 1 || !key) return undefined;
    const position = snap.groups.find((g) => g.key === key)?.label ?? key;
    return { position, count: answered.length };
  }

  private beginClosing(): void {
    this.concludeRequested = false;
    this.pauseRequested = false;
    this.blindAnswerDue = false;
    this.queue = [];
    const ais = aiParticipants(this.meeting).filter((p) => !p.muted);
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
    this.skipOffer = undefined;
    this.meeting.status = 'active';
    this.meeting.conclusion = undefined;
    this.phase = 'discussion';
    this.system('Meeting reopened');
  }

  private flushPendingUser(): boolean {
    if (!this.pendingUser.length) return false;
    for (const r of this.pendingUser.splice(0)) {
      this.appendHuman(r.text, r.attachments);
      this.queueDirected(this.mentions(r.text));
    }
    this.changed();
    return true;
  }

  /** Mentioned invitees answer next; that answer counts as their turn in the current round. */
  private queueDirected(ids: string[]): void {
    if (!ids.length) return;
    const mentioned = new Set(ids);
    // During the blind round the mentioned still answer blind first, and reply to the human once it is over.
    this.queue = this.queue.filter((q) => q.blind || !(q.kind === 'speech' && mentioned.has(q.participantId)));
    this.queue.splice(this.afterBlind(), 0, ...ids.map((participantId): QueueItem => ({ participantId, kind: 'directed' })));
  }

  private async runTurn(item: QueueItem): Promise<Outcome> {
    const m = this.meeting;
    const p = m.participants.find((x) => x.id === item.participantId);
    if (!p || p.kind !== 'ai' || !p.provider) return 'ok';
    const messageId = randomUUID();
    const abort = new AbortController();
    const turn: CurrentTurn = { messageId, participantId: p.id, kind: item.kind, blind: item.blind, abort, text: '', activity: 'thinking' };
    this.current = turn;
    this.emit('turnStart', { messageId, participantId: p.id, kind: item.kind, round: m.round });
    this.emitState();

    const started = Date.now();
    const limits = this.deps.limits();
    const messageKind: MessageKind =
      item.kind === 'closing' ? 'closing' : item.kind === 'conclusion' ? 'conclusion' : 'speech';
    const folders = this.deps.folders(m);
    try {
      const res = await this.deps.runTurn(p.provider, {
        systemPrompt: systemPrompt(m, p, item.kind, folders),
        prompt: turnPrompt(m, p, item.kind, limits.maxTranscriptChars, !!item.blind),
        model: p.model ?? '',
        effort: p.effort ?? '',
        cwd: folders[0] ?? this.deps.neutralCwd(),
        folders,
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
        blind: item.blind,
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
            blind: item.blind,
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
        retry: { participantId: p.id, turnKind: item.kind, blind: item.blind },
      });
      return 'error';
    } finally {
      this.current = undefined;
      // The finished message goes out before turnEnd, so the live bubble is replaced without a gap.
      this.changed();
      this.emit('turnEnd', { messageId });
    }
  }

  // ---------------------------------------------------------------- alignment

  private clearAlignment(): void {
    for (const a of this.analyses.values()) a.abort();
    this.analyses.clear();
    this.analysisRuns.clear();
    this.analyzedAt.clear();
    this.meeting.alignment = undefined;
  }

  /**
   * Starts mapping a stage in the background; the meeting doesn't wait for it.
   * Automatic requests honour the meeting's setting and skip a stage whose
   * transcript hasn't changed since it was last mapped.
   */
  private requestAlignment(stage: string, manual = false): void {
    const m = this.meeting;
    if (this.disposed || (!manual && !m.settings.trackAlignment)) return;
    if (!stageHasSpeech(m, stage)) return;
    const size = meetingAtStage(m, stage).messages.length;
    if (!manual && this.analyzedAt.get(stage) === size) return;
    const analyst = analystOf(m);
    if (!analyst?.provider) return;
    this.analyzedAt.set(stage, size);
    this.analyses.get(stage)?.abort();
    const abort = new AbortController();
    this.analyses.set(stage, abort);
    this.emitState();
    const run = this.runAlignment(stage, analyst.id, abort);
    this.analysisRuns.set(stage, run);
    void run.finally(() => {
      if (this.analysisRuns.get(stage) === run) this.analysisRuns.delete(stage);
    });
  }

  private async runAlignment(stage: string, analystId: string, abort: AbortController): Promise<void> {
    const m = this.meeting;
    const analyst = m.participants.find((p) => p.id === analystId);
    const limits = this.deps.limits();
    const what = stage === 'final' ? 'the final positions' : `round ${roundOfStage(stage)}`;
    try {
      if (!analyst?.provider) return;
      const res = await this.deps.runTurn(analyst.provider, {
        systemPrompt: ANALYST_SYSTEM_PROMPT,
        prompt: alignmentPrompt(m, stage, limits.maxTranscriptChars),
        jsonSchema: alignmentSchema(m, stage),
        model: analyst.model ?? '',
        effort: analyst.effort ?? '',
        cwd: this.deps.neutralCwd(),
        folders: [],
        signal: abort.signal,
        timeoutMs: limits.timeoutMs,
      });
      if (abort.signal.aborted || this.disposed) return;
      upsertSnapshot(m, parseAlignment(res.text, m, stage, analystId, res.model || analyst.model || undefined));
      this.deps.log.info(`Mapped the alignment for ${what}.`);
    } catch (err) {
      if (abort.signal.aborted || err instanceof TurnAborted || this.disposed) return;
      const message = err instanceof Error ? err.message : String(err);
      this.deps.log.warn(`Could not map the alignment for ${what}: ${message}`);
      this.analyzedAt.delete(stage);
      // An earlier good map of this stage beats an error.
      if (m.alignment?.some((x) => x.stage === stage && !x.error)) return;
      upsertSnapshot(m, {
        stage,
        round: roundOfStage(stage) ?? m.round,
        ts: Date.now(),
        analystId,
        error: message,
        groups: [],
        positions: [],
        agreement: [],
        summary: '',
      });
    } finally {
      if (this.analyses.get(stage) === abort) this.analyses.delete(stage);
      if (!this.disposed) this.changed();
    }
  }

  // ---------------------------------------------------------------- helpers

  private appendHuman(text: string, attachments: string[] = [], blind = false): void {
    const human = humanOf(this.meeting);
    if (!human) return;
    const msg: MeetingMessage = {
      id: randomUUID(),
      speakerId: human.id,
      kind: 'speech',
      text,
      round: this.meeting.round,
      ts: Date.now(),
      blind: blind || undefined,
      attachments: attachments.length ? attachments : undefined,
    };
    this.meeting.messages.push(msg);
  }

  /**
   * Adds files to the meeting's attachments and returns the names they go by.
   * A file attached again (same path) replaces its earlier text; another file
   * with a name already in use gets "name (2)".
   */
  private attach(files: Attachment[]): string[] {
    const m = this.meeting;
    const names: string[] = [];
    for (const f of files) {
      if (!f || typeof f.content !== 'string') continue;
      const same = f.path ? m.attachments.find((a) => a.path === f.path) : undefined;
      if (same) {
        same.content = f.content;
        same.truncated = f.truncated || undefined;
        names.push(same.name);
        continue;
      }
      const base = (f.name || 'attachment').slice(0, 200);
      let name = base;
      for (let i = 2; m.attachments.some((a) => a.name === name); i++) name = `${base} (${i})`;
      m.attachments.push({ name, path: f.path || '', content: f.content, truncated: f.truncated || undefined });
      names.push(name);
    }
    return names;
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

  /**
   * AI invitees addressed with @Name, in the order they are mentioned. Besides the
   * full name, "@Claude" and "@Opus 5.5" work for "Claude - Opus 5.5"; a short form
   * shared by several invitees addresses all of them. A longer name wins over a
   * shorter one at the same place ("@Claude - Opus 5.5 (2)" is only that invitee).
   */
  private mentions(text: string): string[] {
    const lower = text.toLowerCase();
    const found: { index: number; end: number; id: string }[] = [];
    for (const p of aiParticipants(this.meeting)) {
      for (const n of mentionAliases(p.name)) {
        let from = 0;
        while (true) {
          const i = lower.indexOf('@' + n, from);
          if (i < 0) break;
          const end = i + 1 + n.length;
          const next = lower.charAt(end);
          if (!next || !/[\p{L}\p{N}_]/u.test(next)) found.push({ index: i, end, id: p.id });
          from = i + 1;
        }
      }
    }
    found.sort((a, b) => a.index - b.index || b.end - a.end);
    const taken: { index: number; end: number }[] = [];
    const ids: string[] = [];
    for (const f of found) {
      const clash = taken.find((t) => f.index < t.end && t.index < f.end);
      if (clash && !(clash.index === f.index && clash.end === f.end)) continue;
      if (!clash) taken.push(f);
      if (!ids.includes(f.id)) ids.push(f.id);
    }
    return ids;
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

/** The ways to address an invitee with @: full name, its first word, and each side of "Brand - Model". */
function mentionAliases(name: string): string[] {
  const out = new Set<string>();
  const add = (n: string) => {
    const t = n.trim().toLowerCase();
    if (t) out.add(t);
  };
  add(name);
  add(name.replace(/\s+/g, ''));
  add(name.split(/\s+/)[0]);
  for (const side of name.split(/\s+-\s+/)) {
    add(side);
    add(side.replace(/\s*\(\d+\)$/, ''));
  }
  return [...out];
}

/** "Ada", "Ada and Max", "Ada, Max and Nova". */
function listNames(names: string[]): string {
  return names.length < 2 ? names.join('') : `${names.slice(0, -1).join(', ')} and ${names[names.length - 1]}`;
}
