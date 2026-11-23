/**
 * The breaker: alarm wakes over the last hour, counted in memory at no write. Past the limit the scheduler stops
 * arming, and one KV key records when and under which code version, so the trip outlasts hibernation and eviction.
 */
import { logFailure } from './errors.js';
import { log } from './log.js';
import type { BreakerTrip, SchedulerVersion } from './types.js';

export const DEFAULT_MAX_WAKES_PER_HOUR = 1_000;
export const HOUR_MS = 3_600_000;
/** The KV key holding the trip. */
export const TRIP_KEY = '__scheduled_task.breaker';

export interface BreakerConfig {
  maxWakesPerHour: number;
  className: string;
  objectId: string;
  version: SchedulerVersion | undefined;
}

/** `unreadable`: the key could not be read, so whether the object is tripped cannot be told. */
export type BreakerState = 'clear' | 'tripped' | 'unreadable';

export class Breaker {
  #trip: BreakerTrip | null | undefined;
  /** The times of this instance's wakes in the last hour, oldest first. */
  #wakes: number[] = [];

  constructor(
    private readonly storage: DurableObjectStorage,
    private readonly config: BreakerConfig,
  ) {}

  /** The recorded trip, read once per instance. */
  get trip(): BreakerTrip | null {
    if (this.#trip === undefined) {
      this.#trip = this.storage.kv.get<BreakerTrip>(TRIP_KEY) ?? null;
    }
    return this.#trip;
  }

  /** The trip's state, a failed read logged. Never throws. */
  get state(): BreakerState {
    try {
      return this.trip === null ? 'clear' : 'tripped';
    } catch (error) {
      logFailure('breaker_read', error);
      return 'unreadable';
    }
  }

  /** Counts an alarm wake; the wake past the limit trips. Never throws: a throwing `alarm()` is retried. */
  countWake(now: number): void {
    const since = now - HOUR_MS;
    while (this.#wakes[0] !== undefined && this.#wakes[0] <= since) {
      this.#wakes.shift();
    }
    this.#wakes.push(now);
    if (this.#wakes.length > this.config.maxWakesPerHour) {
      this.#record(now);
    }
  }

  /** The start's clear: a non-empty version `id` that differs from the non-empty one the trip recorded. */
  clearIfOtherVersion(): void {
    const recorded = this.trip?.version?.id;
    const current = this.config.version?.id;
    if (recorded && current && recorded !== current) {
      this.clear();
    }
  }

  /** Deletes the key and resets the count. A failed delete throws and leaves the trip standing. */
  clear(): void {
    this.storage.kv.delete(TRIP_KEY);
    this.#trip = null;
    this.#wakes = [];
  }

  #record(now: number): void {
    const { className, objectId, version } = this.config;
    const trip: BreakerTrip = {
      at: now,
      // Plain fields: the binding's own object is not what the key should hold.
      version:
        version === undefined
          ? null
          : { id: version.id, tag: version.tag, timestamp: version.timestamp },
    };
    this.#trip = trip;
    log('error', 'scheduler_breaker_tripped', {
      class: className,
      objectId,
      wakesInHour: this.#wakes.length,
    });
    try {
      this.storage.kv.put(TRIP_KEY, trip);
    } catch (error) {
      // The trip holds in memory for this instance; its next start finds no key and counts again.
      logFailure('breaker_trip', error);
    }
  }
}
