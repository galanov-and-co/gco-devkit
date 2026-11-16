import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { describe, expect, it, vi } from 'vitest';

import { endFile } from './file-end.js';

const BUILDER = 'gco-acceptance-aaaaaa-33-1000';

/** The steps, each logging its name in `order`. */
function steps(
  fail: { flush?: boolean; reap?: boolean; cleanup?: boolean; prune?: boolean } = {},
) {
  const order: string[] = [];
  const prune = vi.fn((builder: string | undefined) => {
    order.push(`prune ${builder}`);
    return fail.prune ? Promise.reject(new Error('docker ps failed')) : Promise.resolve();
  });
  const release = vi.fn(() => {
    order.push('release');
  });
  return {
    order,
    prune,
    steps: {
      flush: () => {
        order.push('flush');
        if (fail.flush) throw new Error('flush failed');
      },
      reap: () => {
        order.push('reap');
        if (fail.reap) throw new Error('reap failed');
      },
      cleanup: () => {
        order.push('cleanup');
        return fail.cleanup ? Promise.reject(new Error('ENOTEMPTY')) : Promise.resolve();
      },
      prune,
      release,
      env: { BUILDX_BUILDER: BUILDER },
    },
  };
}

const run0 = () => steps();

describe('endFile', () => {
  it("prunes the run's builder last, after the reap", async () => {
    const run = steps();
    await endFile(run.steps);
    expect(run.order).toEqual(['flush', 'reap', 'cleanup', `prune ${BUILDER}`, 'release']);
  });

  it("releases the process's turn even when the prune fails", async () => {
    const run = steps({ prune: true });
    await expect(endFile(run.steps)).rejects.toThrow('docker ps failed');
    expect(run.order.slice(-2)).toEqual([`prune ${BUILDER}`, 'release']);
  });

  it('releases the real turn by default', async () => {
    const { heldTurn, takeImageFileTurn } = await import('./build-cache.js');
    // A builder the harness did not name takes its turn without asking Docker.
    await takeImageFileTurn('default');
    expect(heldTurn()).toBe('default');
    await endFile({ ...run0().steps, release: undefined });
    expect(heldTurn()).toBeUndefined();
  });

  it.each(['flush', 'reap', 'cleanup'] as const)(
    'prunes even when %s fails, and rethrows its error',
    async (step) => {
      const run = steps({ [step]: true });
      await expect(endFile(run.steps)).rejects.toThrow(step === 'cleanup' ? 'ENOTEMPTY' : `${step} failed`);
      expect(run.order.slice(-2)).toEqual([`prune ${BUILDER}`, 'release']);
      expect(run.prune).toHaveBeenCalledTimes(1);
    },
  );

  it('reads the builder from process.env by default', async () => {
    vi.stubEnv('BUILDX_BUILDER', 'gco-acceptance-bbbbbb-5-1000');
    const run = steps();
    await endFile({ ...run.steps, env: undefined });
    expect(run.prune.mock.calls).toEqual([['gco-acceptance-bbbbbb-5-1000']]);
    vi.unstubAllEnvs();
  });
});

describe('setup.ts', () => {
  it("ends every file through endFile, with the ledger, the reap and the cleanup as its steps", () => {
    // setup.ts registers vitest hooks when imported, so it is read, not run.
    const setup = readFileSync(fileURLToPath(new URL('./setup.ts', import.meta.url)), 'utf-8');
    const hook = /afterAll\(async \(\{\}, suite\) => \{\n([\s\S]*?)\n\}\);/.exec(setup)?.[1];
    expect(hook).toBe(
      [
        '  await endFile({',
        '    flush: () => flushLedgerPart(suite.file.filepath, copyStats().copies - copiesAtStart),',
        '    reap: reapChildProcessGroups,',
        '    cleanup: cleanupAll,',
        '  });',
      ].join('\n'),
    );
  });
});
