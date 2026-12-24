import { FIRST_RETRY_MS } from './run.js';

/**
 * What the guards allow: `arm` the earliest `due_at`, `stop` arming, or, while the trip cannot be read, keep a `retry`
 * alarm so the object wakes and reads it again.
 */
export type AlarmGuard = 'arm' | 'stop' | 'retry';

/**
 * The scheduler is the only owner of the object's alarm. Outside a run it reads the alarm at each call and remembers
 * nothing, since a transaction rolled back restores the alarm's old time, and calls `setAlarm()`, a billed row, only
 * when the time may change. During a run `getAlarm()` reads null unless something set the alarm since the handler
 * began, so a flag marks the run and no `scheduleTask()` or `cancelTask()` acts on the alarm then: the run's end sets
 * or deletes it. The package README's "What the guard allows" states each guard's effect.
 */
export class AlarmKeeper {
  #running = false;
  /** A read or write failed: the alarm may not hold the earliest `due_at`. */
  #repair = false;
  /** How often this object wrote the alarm, so a read can tell that a write overtook it. */
  #writes = 0;

  constructor(
    private readonly storage: DurableObjectStorage,
    /** The earliest `due_at` in the table now, or `null`. Every write of the alarm outside a run takes its time from it. */
    private readonly earliest: () => number | null,
    private readonly guard: () => AlarmGuard,
  ) {}

  /** A failed alarm call has not been repaired: the alarm may not hold the earliest `due_at`. */
  get needsRepair(): boolean {
    return this.#repair;
  }

  /**
   * After a `scheduleTask()`, as the guard allows: re-arms when the earliest `due_at` is before the alarm, or when no
   * alarm is set while rows are armed.
   */
  async scheduled(): Promise<void> {
    await this.#rearmWhen(() => false);
  }

  /**
   * After a `cancelTask()`: `removed` is the `due_at` the deleted row held, `undefined` when no row was deleted.
   * Re-arms, as the guard allows, when the row held the alarm's time, and as after a `scheduleTask()`.
   */
  async cancelled(removed: number | null | undefined): Promise<void> {
    await this.#rearmWhen((at) => removed === at);
  }

  /**
   * The re-arm a start marked, or a `resetBreaker()`'s, as the guard allows. Outside a run only: a run's end sets or
   * deletes the alarm itself.
   */
  async rearm(): Promise<void> {
    await this.#rearmWhen(() => true);
  }

  /** A run begins: the platform has cleared the alarm that fired. */
  beginRun(): void {
    this.#running = true;
  }

  /**
   * A run ends: the alarm is set to `earliest`, or deleted for `null`. The write starts and the run's flag clears before
   * the write is awaited: a `scheduleTask()` or `cancelTask()` that lands during the write was not in the earliest read,
   * so it reads the alarm the write set and re-arms itself if its guard allows.
   */
  async endRun(earliest: number | null): Promise<void> {
    const write = this.#write(earliest);
    this.#running = false;
    await write;
  }

  /**
   * Reads the alarm and the earliest `due_at`, one row each, then sets the alarm to that `due_at` when none is set, when
   * it is later, when it needs repair or when `moved` says so of its time. A transaction rolled back can undo a repair,
   * so the read, not `#repair`, tells that an alarm is late. Does nothing when a run or a stop owns the alarm, before
   * the read or after it.
   */
  async #rearmWhen(moved: (at: number) => boolean): Promise<void> {
    if (this.#running || this.guard() === 'stop') {
      return;
    }
    const writes = this.#writes;
    const at = await this.#read();
    if (this.#running) {
      return;
    }
    if (writes !== this.#writes) {
      // Another call or a run's end wrote the alarm during the read, so `at` may be old.
      return this.#rearmWhen(moved);
    }
    const guard = this.guard();
    if (guard === 'stop') {
      return;
    }
    if (guard === 'retry') {
      await this.#keepRetry(at);
      return;
    }
    const time = this.earliest();
    const late = at === null || (time !== null && time < at);
    if (!late && !this.#repair && !moved(at)) {
      return;
    }
    if (time !== at || this.#repair) {
      await this.#write(time);
    }
  }

  /** With a row armed, holds an alarm no later than one retry from now. */
  async #keepRetry(at: number | null): Promise<void> {
    if (this.earliest() === null) {
      return;
    }
    const retry = Date.now() + FIRST_RETRY_MS;
    if (at === null || this.#repair || at > retry) {
      await this.#write(retry);
    }
  }

  async #read(): Promise<number | null> {
    try {
      return await this.storage.getAlarm();
    } catch (error) {
      this.#repair = true;
      throw error;
    }
  }

  /** Sets the alarm to `time`, or deletes it for `null`; a failed write marks the alarm for repair. */
  async #write(time: number | null): Promise<void> {
    this.#repair = false;
    this.#writes += 1;
    try {
      await (time === null ? this.storage.deleteAlarm() : this.storage.setAlarm(time));
    } catch (error) {
      this.#repair = true;
      throw error;
    }
  }
}
