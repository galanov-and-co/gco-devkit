/**
 * The interrupt rollback.
 *
 * Reproduced before this existed: a SIGTERM during the overrides probe left
 * pnpm-workspace.yaml as the stripped probe copy — the `overrides` key, every
 * entry and every RETIRE justification comment gone — plus `.override-check-backup`
 * files beside the originals. CI is contained; a developer's Ctrl-C is not.
 */

import { beforeEach, describe, expect, it } from 'vitest';

import {
  armRollback,
  disarmRollback,
  installSignalHandlers,
  isArmed,
  runArmedRollback,
  SIGNAL_EXIT_CODES,
  type HandledSignal,
} from '../src/rollback.js';

/** A `process` stand-in that records instead of dying. */
class FakeProcess {
  readonly handlers = new Map<HandledSignal, () => void>();
  readonly exits: number[] = [];

  on(signal: HandledSignal, handler: () => void): void {
    this.handlers.set(signal, handler);
  }

  exit(code: number): void {
    this.exits.push(code);
  }

  /** Deliver a signal the way Node would once the event loop next runs. */
  raise(signal: HandledSignal): void {
    const handler = this.handlers.get(signal);
    if (handler === undefined) throw new Error(`no handler installed for ${signal}`);
    handler();
  }
}

beforeEach(() => {
  disarmRollback();
});

describe('the armed rollback runs at most once', () => {
  it('runs the armed rollback and reports that it did', () => {
    let ran = 0;
    armRollback(() => {
      ran += 1;
    });
    expect(isArmed()).toBe(true);
    expect(runArmedRollback()).toBe(true);
    expect(ran).toBe(1);
  });

  it('does not run a second time — a second Ctrl-C must not stack a rollback', () => {
    let ran = 0;
    armRollback(() => {
      ran += 1;
    });
    runArmedRollback();
    expect(runArmedRollback()).toBe(false);
    expect(ran).toBe(1);
  });

  it('reports false when no probe was in flight', () => {
    expect(runArmedRollback()).toBe(false);
  });

  it('disarms before running, so a rollback that throws cannot be re-entered', () => {
    armRollback(() => {
      throw new Error('the restore itself failed');
    });
    expect(() => runArmedRollback()).toThrow('the restore itself failed');
    expect(isArmed()).toBe(false);
  });
});

describe('SIGINT and SIGTERM restore the tree instead of terminating on top of it', () => {
  for (const signal of ['SIGINT', 'SIGTERM'] as const) {
    it(`${signal} runs the rollback and exits ${String(SIGNAL_EXIT_CODES[signal])}`, () => {
      const fake = new FakeProcess();
      const warnings: string[] = [];
      installSignalHandlers(fake, (line) => warnings.push(line));

      let restored = false;
      armRollback(() => {
        restored = true;
      });
      fake.raise(signal);

      expect(restored).toBe(true);
      expect(fake.exits).toEqual([SIGNAL_EXIT_CODES[signal]]);
      expect(warnings.join('\n')).toContain('restored pnpm-workspace.yaml');
    });
  }

  it('says so, and does not claim a restore, when no probe was in flight', () => {
    const fake = new FakeProcess();
    const warnings: string[] = [];
    installSignalHandlers(fake, (line) => warnings.push(line));

    fake.raise('SIGTERM');

    expect(warnings.join('\n')).toContain('no probe was in flight');
    expect(warnings.join('\n')).not.toContain('restored pnpm-workspace.yaml');
    expect(fake.exits).toEqual([SIGNAL_EXIT_CODES.SIGTERM]);
  });

  it('exits 2 and points at the backup file when the rollback itself throws', () => {
    const fake = new FakeProcess();
    const warnings: string[] = [];
    installSignalHandlers(fake, (line) => warnings.push(line));

    armRollback(() => {
      throw new Error('EACCES: permission denied');
    });
    fake.raise('SIGINT');

    expect(fake.exits).toEqual([2]);
    expect(warnings.join('\n')).toContain('the rollback ITSELF failed');
    expect(warnings.join('\n')).toContain('*.override-check-backup');
  });
});
