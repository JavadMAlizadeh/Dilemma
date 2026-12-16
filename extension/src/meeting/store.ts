import { EventEmitter } from 'node:events';
import * as fs from 'node:fs';
import * as path from 'node:path';
import type { Logger } from '../providers/types';
import type { Meeting } from '../shared/types';
import { normalizeMeeting } from './factory';

/** Meetings as JSON files, one per meeting, kept in memory once loaded. */
export class MeetingStore {
  private readonly meetings = new Map<string, Meeting>();
  private readonly writes = new Map<string, Promise<void>>();
  private readonly emitter = new EventEmitter();
  private changeTimer?: NodeJS.Timeout;

  constructor(
    private readonly dir: string,
    private readonly log: Logger,
  ) {}

  async load(): Promise<void> {
    await fs.promises.mkdir(this.dir, { recursive: true });
    for (const name of await fs.promises.readdir(this.dir)) {
      if (!name.endsWith('.json')) continue;
      try {
        const raw = JSON.parse(await fs.promises.readFile(path.join(this.dir, name), 'utf8'));
        const m = normalizeMeeting(raw);
        this.meetings.set(m.id, m);
      } catch (err) {
        this.log.warn(`Skipping unreadable meeting file ${name}: ${String(err)}`);
      }
    }
  }

  list(): Meeting[] {
    return [...this.meetings.values()].sort((a, b) => b.updatedAt - a.updatedAt);
  }

  get(id: string): Meeting | undefined {
    return this.meetings.get(id);
  }

  /** Saves the meeting; writes for one meeting happen one at a time. */
  save(m: Meeting): Promise<void> {
    this.meetings.set(m.id, m);
    const previous = this.writes.get(m.id) ?? Promise.resolve();
    const next = previous
      .then(() => this.write(m))
      .catch((err) => this.log.error(`Could not save meeting ${m.id}: ${String(err)}`));
    this.writes.set(m.id, next);
    this.changedSoon();
    return next;
  }

  async delete(id: string): Promise<void> {
    this.meetings.delete(id);
    await (this.writes.get(id) ?? Promise.resolve());
    this.writes.delete(id);
    await fs.promises.rm(this.file(id), { force: true });
    this.changedSoon();
  }

  onDidChange(listener: () => void): () => void {
    this.emitter.on('change', listener);
    return () => this.emitter.off('change', listener);
  }

  private file(id: string): string {
    return path.join(this.dir, `${id}.json`);
  }

  private async write(m: Meeting): Promise<void> {
    if (!this.meetings.has(m.id)) return; // deleted meanwhile
    const file = this.file(m.id);
    const tmp = `${file}.${process.pid}.tmp`;
    await fs.promises.mkdir(this.dir, { recursive: true });
    await fs.promises.writeFile(tmp, JSON.stringify(m, null, 1), 'utf8');
    await fs.promises.rename(tmp, file);
  }

  private changedSoon(): void {
    if (this.changeTimer) return;
    this.changeTimer = setTimeout(() => {
      this.changeTimer = undefined;
      this.emitter.emit('change');
    }, 100);
  }
}
