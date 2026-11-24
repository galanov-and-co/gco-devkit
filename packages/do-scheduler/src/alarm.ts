import { FIRST_RETRY_MS } from './run.js';

/**
 * What the guards allow: `arm` the earliest `due_at`, `stop` arming, or, while the trip cannot be read, keep a `retry`
 * alarm so the object wakes and reads it again.
 */
export type AlarmGuard = 'arm' | 'stop' | 'retry';

/**
 * The scheduler is the only owner of the object's alarm. It reads the alarm only when it does not hold the time in
 * memory, and calls `setAlarm()`, a billed row, only when the time may change. During a
 * run `getAlarm()` reads null unless something set the alarm since the handler began, so a flag marks the run and no
 * `schedule()` or `cancel()` acts on the alarm then: the run's end sets or deletes it.
 * While the breaker or the pause stops the scheduler, no `schedule()`, `cancel()` or re-arm sets it. While the trip
 * cannot be read, nothing pauses the object and a row is armed, a run's end, a `schedule()`, a `cancel()` or the
 * start's re-arm holds the alarm at most one minute out; an alarm already set stays until one of them acts.
 */
export class AlarmKeeper {
  #known = false;
  #at: number | null = null;
  #running = false;
  /**
   * A read or write failed: the alarm may not hold the earliest `due_at`, so the next call its guard lets act sets it
   * again.
   */
  #repair = false;

  constructor(
    private readonly storage: DurableObjectStorage,
    private readonly earliest: () => number | null,
    private readonly guard: () => AlarmGuard,
    private readonly tableKnown: () => boolean,
  ) {}

  /** A failed alarm call has not been repaired: the alarm may not hold the earliest `due_at`. */
  get needsRepair(): boolean {
    return this.#repair;
  }

  /**
   * After a `schedule()` of `dueAt`, as the guard allows: re-arms for an earlier time, or when no alarm is set while
   * rows are armed.
   */
  async scheduled(dueAt: number): Promise<void> {
    const mode = await this.#readUnlessHeld();
    if (mode === null) {
      return;
    }
    if (mode === 'retry') {
      await this.#keepRetry();
      return;
    }
    // The time as it is now, not as the read found it: a concurrent call may have set it during the await.
    const at = this.#at;
    if (at === null || this.#repair) {
      await this.#arm(this.earliest());
    } else if (dueAt < at) {
      await this.#set(dueAt);
    }
  }

  /**
   * After a `cancel()`: `removed` is the `due_at` the deleted row held, `undefined` when no row was deleted.
   * Re-arms, as the guard allows, when the row held the alarm's time, or when no alarm is set while rows are armed.
   */
  async cancelled(removed: number | null | undefined): Promise<void> {
    const mode = await this.#readUnlessHeld();
    if (mode === null) {
      return;
    }
    if (mode === 'retry') {
      await this.#keepRetry();
      return;
    }
    const at = this.#at;
    if (at === null || this.#repair || (removed !== undefined && removed === at)) {
      await this.#arm(this.earliest());
    }
  }

  /**
   * The re-arm a start marked, or a `resetBreaker()`'s: sets the alarm to `time`, the earliest `due_at`, or, while the trip
   * cannot be read, keeps the retry alarm. Outside a run only, and only while nothing stops the scheduler; a run's end
   * sets or deletes the alarm itself.
   */
  async rearm(time: number | null): Promise<void> {
    if (this.#running || time === null) {
      return;
    }
    const guard = this.guard();
    if (guard === 'stop') {
      return;
    }
    if (guard === 'retry') {
      const mode = await this.#readUnlessHeld();
      if (mode === 'retry') {
        await this.#keepRetry();
      } else if (mode === 'arm') {
        // The trip read recovered during the alarm read. The table, not `time`, is current after that await. A run
        // that took the alarm meanwhile owns it: its end has set it, deleted it, or logged a failed write. An unknown
        // table is no proof that no row is armed.
        if (this.tableKnown()) {
          await this.#arm(this.earliest());
        }
      }
      return;
    }
    if (this.#known && this.#at === time && !this.#repair) {
      return;
    }
    this.#known = true;
    await this.#set(time);
  }

  /** A run begins: the platform has cleared the alarm that fired. */
  beginRun(): void {
    this.#running = true;
    this.#known = true;
    this.#at = null;
  }

  /**
   * A run ends: the alarm is set to `earliest`, or deleted for `null`. The write starts, which puts its time in
   * memory, and the run's flag clears before the write is awaited: a `schedule()` or `cancel()` that lands during the
   * write was not in the earliest read, so it compares against that time and re-arms itself if its guard allows.
   */
  async endRun(earliest: number | null): Promise<void> {
    const write = earliest === null ? this.#delete() : this.#set(earliest);
    this.#running = false;
    await write;
  }

  /** Reads the alarm for a call outside a run; `null` when a run or a stop owns it, before the read or after it. */
  async #readUnlessHeld(): Promise<Exclude<AlarmGuard, 'stop'> | null> {
    if (this.#running || this.guard() === 'stop') {
      return null;
    }
    await this.#read();
    if (this.#running) {
      return null;
    }
    const guard = this.guard();
    return guard === 'stop' ? null : guard;
  }

  /** With a row armed, holds an alarm no later than one retry from now: at most one write and one wake a minute. */
  async #keepRetry(): Promise<void> {
    if (this.earliest() === null) {
      return;
    }
    const retry = Date.now() + FIRST_RETRY_MS;
    if (this.#at === null || this.#repair || this.#at > retry) {
      await this.#set(retry);
    }
  }

  async #read(): Promise<void> {
    if (!this.#known) {
      let at: number | null;
      try {
        at = await this.storage.getAlarm();
      } catch (error) {
        this.#repair = true;
        throw error;
      }
      // A run that began during the read now owns the alarm's time; the read is stale.
      if (!this.#known) {
        this.#at = at;
        this.#known = true;
      }
    }
  }

  /** Sets the alarm to `time`, deletes it for `null`; does nothing when it already holds that. */
  async #arm(time: number | null): Promise<void> {
    if (time === this.#at && !this.#repair) {
      return;
    }
    if (time === null) {
      await this.#delete();
      return;
    }
    await this.#set(time);
  }

  // The time in memory changes before the write is awaited, so a concurrent call compares against the alarm as it
  // will be, not as it was. A failed write leaves the time unknown and marks the alarm for repair: the next call
  // its guard lets act reads it again and sets it.
  async #set(time: number): Promise<void> {
    this.#at = time;
    await this.#write(() => this.storage.setAlarm(time));
  }

  async #delete(): Promise<void> {
    this.#at = null;
    await this.#write(() => this.storage.deleteAlarm());
  }

  async #write(write: () => Promise<void>): Promise<void> {
    this.#repair = false;
    try {
      await write();
    } catch (error) {
      this.#known = false;
      this.#repair = true;
      throw error;
    }
  }
}
