// run.kill() mid-turn (RFC §14): the core kills the session at once, with no interrupt(); the turn is logged
// aborted, then exactly one run.stopped{killed}, and the run ends error aborted.
import { expect } from 'vitest';

import type { ContractCase } from './case.js';
import { callsOn, finalOf, loggedOf } from './common.js';
import { LONG_TASK } from './stop.js';

export const killCase: ContractCase = {
  name: 'kill',
  kind: 'text',
  async run(ctx) {
    const run = ctx.agent().run({ input: LONG_TASK, model: ctx.model, tooling: 'none' });
    let killed = false;
    ctx.atEvent(({ event }) => {
      if (event.type !== 'text' || killed) return;
      killed = true;
      void run.kill();
    });
    const events = await ctx.collect(run);
    expect(finalOf(events)).toMatchObject({ type: 'error', kind: 'aborted' });
    expect(callsOn(ctx, 0)).toContain('kill');
    expect(callsOn(ctx, 0)).not.toContain('interrupt');
    expect(loggedOf(ctx, 'turn.finished').map((t) => t.outcome)).toEqual(['aborted']);
    expect(loggedOf(ctx, 'run.stopped').map((e) => e.outcome)).toEqual(['killed']);
  },
};
