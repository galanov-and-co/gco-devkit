// run.stop() in the tick the adapter's start() returns, before the acknowledgement (RFC §14, D20, D29 S1): run() starts the
// top session synchronously, so the stop follows run() at once, and the core interrupts the attempt in flight. The
// attempt is logged aborted, no turn starts, run.stopped{stopped} follows, and interrupt() comes before any kill().
// Live, on a process harness, the one vendor pid read at the stop() call no longer answers `kill -0` within 10 s.
import { expect } from 'vitest';

import type { ContractCase } from './case.js';
import { finalOf, loggedOf } from './common.js';
import { LONG_TASK } from './stop.js';

const RELEASE_MS = 10_000;

function alive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
}

export const stopBeforeOutputCase: ContractCase = {
  name: 'stop-before-output',
  kind: 'text',
  async run(ctx) {
    let pid: number | undefined;
    const processHarness = ctx.mode === 'live' && ctx.adapter.vendorPids !== undefined;
    // run() starts the top session in its own tick, so the stop below lands in the tick start() returned in.
    const run = ctx.agent().run({ input: LONG_TASK, model: ctx.model, tooling: 'none' });
    expect(ctx.seen.starts, 'start() had not returned when run() did').toHaveLength(1);
    if (processHarness) pid = ctx.vendorPid();
    void run.stop();
    const events = await ctx.collect(run);
    expect(finalOf(events)).toMatchObject({ type: 'error', kind: 'aborted' });
    expect(loggedOf(ctx, 'model.attempted')).toMatchObject([
      { outcome: 'error', error: { kind: 'aborted' } },
    ]);
    expect(loggedOf(ctx, 'turn.started')).toEqual([]);
    expect(loggedOf(ctx, 'run.stopped').map((e) => e.outcome)).toEqual(['stopped']);
    const calls = ctx.seen.calls.map((c) => c.call);
    expect(calls).toContain('interrupt');
    if (calls.includes('kill'))
      expect(calls.indexOf('interrupt')).toBeLessThan(calls.indexOf('kill'));
    if (!processHarness) return;
    const deadline = Date.now() + RELEASE_MS;
    while (alive(pid!) && Date.now() < deadline)
      await new Promise((resolve) => setTimeout(resolve, 100));
    expect(alive(pid!), `vendor pid ${String(pid)} still answers kill -0 10 s after stop()`).toBe(
      false,
    );
  },
};
