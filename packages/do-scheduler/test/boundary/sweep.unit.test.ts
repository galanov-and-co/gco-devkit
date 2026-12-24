/** Scope "sweep": the per-class line, imported from the built entry with no Durable Object context. */
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest';

// Typed here: this project has no Workers types, which the package's own status type needs.
type Sweep = (
  className: string,
  statuses: readonly { trip: object | null; failedTaskCount: number }[],
  fields?: Record<string, unknown>,
) => void;

const ENTRY = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../dist/index.js');
const TRIP = { at: 1, version: null };
let logSweepSummary: Sweep;

beforeAll(async () => {
  ({ logSweepSummary } = (await import(/* @vite-ignore */ pathToFileURL(ENTRY).href)) as {
    logSweepSummary: Sweep;
  });
});
afterEach(() => {
  vi.restoreAllMocks();
});

function lines(run: () => void): unknown[] {
  const info = vi.spyOn(console, 'info').mockImplementation(() => undefined);
  run();
  return info.mock.calls.map((call): unknown => call[0]);
}

describe('sweep', () => {
  it('logs exactly the edge-shaped line, counting tripped objects and summing failed tasks', () => {
    const logged = lines(() => {
      logSweepSummary('Room', [
        { trip: TRIP, failedTaskCount: 2 },
        { trip: null, failedTaskCount: 3 },
        { trip: TRIP, failedTaskCount: 0 },
      ]);
    });
    expect(logged).toEqual([
      {
        event: 'do_sweep_summary',
        level: 'info',
        class: 'Room',
        objects: 3,
        tripped: 2,
        failedTasks: 5,
      },
    ]);
  });

  it("adds a product's own fields to the line, never in place of the line's", () => {
    const logged = lines(() => {
      logSweepSummary('Room', [{ trip: TRIP, failedTaskCount: 2 }], {
        oldestCode: 'v1',
        tripped: 0,
        class: 'Other',
      });
    });
    expect(logged).toEqual([
      {
        event: 'do_sweep_summary',
        level: 'info',
        class: 'Room',
        objects: 1,
        tripped: 1,
        failedTasks: 2,
        oldestCode: 'v1',
      },
    ]);
  });

  it.each([0, 1, 1_000])('%i statuses log exactly one line', (count) => {
    const statuses = Array.from({ length: count }, () => ({ trip: null, failedTaskCount: 0 }));
    expect(
      lines(() => {
        logSweepSummary('Room', statuses);
      }),
    ).toHaveLength(1);
  });

  it('never sums classes: two classes with 2 tripped objects each log two lines of tripped 2', () => {
    const two = [
      { trip: TRIP, failedTaskCount: 0 },
      { trip: TRIP, failedTaskCount: 0 },
    ];
    const logged = lines(() => {
      logSweepSummary('Room', two);
      logSweepSummary('Lobby', two);
    }) as { class: string; tripped: number }[];
    expect(logged.map((line) => [line.class, line.tripped])).toEqual([
      ['Room', 2],
      ['Lobby', 2],
    ]);
  });
});
