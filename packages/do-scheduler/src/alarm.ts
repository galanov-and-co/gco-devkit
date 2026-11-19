/**
 * The scheduler is the only owner of the object's alarm. It reads the alarm once per wake and keeps the time in
 * memory, and calls `setAlarm()`, a billed row, only when the time changes. During a run `getAlarm()` reads null
 * unless something set the alarm since the handler began, so a flag marks the run and no `schedule()` or
 * `cancel()` acts on the alarm then: the run's end sets it to the earliest `due_at`, or deletes it.
 */
export class AlarmKeeper {
  #known = false;
  #at: number | null = null;
  #running = false;

  constructor(
    private readonly storage: DurableObjectStorage,
    private readonly earliest: () => number | null,
  ) {}

  /** After a `schedule()` of `dueAt`: re-arms for an earlier time, or when no alarm is set while rows are armed. */
  async scheduled(dueAt: number): Promise<void> {
    if (this.#running) {
      return;
    }
    const at = await this.#read();
    if (this.#running) {
      return;
    }
    if (at === null) {
      await this.#arm(this.earliest());
    } else if (dueAt < at) {
      await this.#set(dueAt);
    }
  }

  /**
   * After a `cancel()`: `removed` is the `due_at` the deleted row held, `undefined` when no row was deleted.
   * Re-arms when the row held the alarm's time, or when no alarm is set while rows are armed.
   */
  async cancelled(removed: number | null | undefined): Promise<void> {
    if (this.#running) {
      return;
    }
    const at = await this.#read();
    if (this.#running) {
      return;
    }
    if (at === null || (removed !== undefined && removed === at)) {
      await this.#arm(this.earliest());
    }
  }

  /** A run begins: the platform has cleared the alarm that fired. */
  beginRun(): void {
    this.#running = true;
    this.#known = true;
    this.#at = null;
  }

  /** A run ends: the alarm holds the earliest `due_at`, or is deleted when no row is armed. */
  async endRun(earliest: number | null): Promise<void> {
    try {
      if (earliest === null) {
        await this.storage.deleteAlarm();
        this.#at = null;
      } else {
        await this.#set(earliest);
      }
    } finally {
      this.#running = false;
    }
  }

  async #read(): Promise<number | null> {
    if (!this.#known) {
      const at = await this.storage.getAlarm();
      // A run that began during the read now owns the alarm's time; the read is stale.
      if (!this.#known) {
        this.#at = at;
        this.#known = true;
      }
    }
    return this.#at;
  }

  /** Sets the alarm to `time`, deletes it for `null`; does nothing when it already holds that. */
  async #arm(time: number | null): Promise<void> {
    if (time === this.#at) {
      return;
    }
    if (time === null) {
      await this.storage.deleteAlarm();
      this.#at = null;
      return;
    }
    await this.#set(time);
  }

  async #set(time: number): Promise<void> {
    await this.storage.setAlarm(time);
    this.#at = time;
  }
}
