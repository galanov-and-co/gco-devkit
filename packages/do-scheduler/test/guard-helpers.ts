/** Shared set-up for the guard tests: the fixture's guard state, the version binding, a tripped object, the logs. */
import { env, evictDurableObject, runDurableObjectAlarm } from 'cloudflare:test';
import { vi } from 'vitest';

import { alarmHold, clearFaults, clearRecords, gate, guardOptions } from './fixture/worker.ts';
import { inObject, sameObject } from './helpers.ts';
import type { Stub } from './helpers.ts';

export const SPEND_CAP = "Exceeded the account's spending cap for Durable Objects";
export const TRIP_KEY = '__scheduled_task.breaker';

export function capError(): Error {
  return new Error(SPEND_CAP);
}

export function versionOf(
  id: string,
  timestamp = '2030-01-01T00:00:00.000Z',
): WorkerVersionMetadata {
  return { id, tag: `tag-${id}`, timestamp };
}

/** Returns the restore for `afterEach`: the version binding and the pause var as this test file found them. */
export function holdBindings(): () => void {
  const version = env.CF_VERSION_METADATA;
  const paused = env.SCHEDULER_PAUSED;
  return () => {
    if (version === undefined) {
      delete env.CF_VERSION_METADATA;
    } else {
      env.CF_VERSION_METADATA = version;
    }
    if (paused === undefined) {
      delete env.SCHEDULER_PAUSED;
    } else {
      env.SCHEDULER_PAUSED = paused;
    }
  };
}

export function resetGuards(): void {
  clearFaults();
  clearRecords();
  alarmHold.on = false;
  gate.open = false;
  delete guardOptions.maxWakesPerHour;
}

/** Evicts the object; the returned stub reaches its next instance, which starts on the first call. */
export async function evicted(stub: Stub): Promise<Stub> {
  await evictDurableObject(stub);
  return sameObject(stub);
}

/** Drives `loop` wakes until the object trips at `limit`. */
export async function tripped(stub: Stub, limit: number): Promise<void> {
  await stub.schedule('loop', { ref: 'l', at: Date.now() });
  for (let wake = 0; wake <= limit; wake++) {
    await runDurableObjectAlarm(stub);
  }
}

export function alarmOf(stub: Stub): Promise<number | null> {
  return inObject(stub, (_instance, state) => state.storage.getAlarm());
}

export function tripKey(stub: Stub): Promise<unknown> {
  return inObject(stub, (_instance, state) => state.storage.kv.get(TRIP_KEY));
}

export interface LogLine {
  event: string;
  level: string;
  operation?: string;
  [field: string]: unknown;
}

/** Captures the structured lines of one console method. */
export function capture(method: 'error' | 'warn' | 'info'): { lines(event?: string): LogLine[] } {
  const spy = vi.spyOn(console, method).mockImplementation(() => undefined);
  return {
    lines: (event) =>
      spy.mock.calls
        .map((call) => call[0] as LogLine)
        .filter(
          (line) => typeof line === 'object' && (event === undefined || line.event === event),
        ),
  };
}

/** Polls with real time, from the test's side, until `check` holds. */
export async function until(
  check: () => boolean | Promise<boolean>,
  timeoutMs = 15_000,
): Promise<void> {
  const deadline = performance.now() + timeoutMs;
  while (!(await check())) {
    if (performance.now() > deadline) {
      throw new Error('until: the condition did not hold in time');
    }
    await new Promise((resolve) => setTimeout(resolve, 2));
  }
}
