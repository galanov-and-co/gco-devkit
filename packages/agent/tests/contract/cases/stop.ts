// run.stop() mid-turn (RFC §14): the core interrupts the session, which confirms, so no kill() follows; the turn is
// logged aborted, then exactly one run.stopped{stopped}, and the run ends error aborted.
import { expect } from 'vitest';

import type { ContractCase } from './case.js';
import { callsOn, finalOf, loggedOf } from './common.js';

export const LONG_TASK = 'Count from 1 to 300, one number per line, with nothing else.';

export const stopCase: ContractCase = {
  name: 'stop',
  kind: 'text',
  async run(ctx) {
    const run = ctx.agent().run({ input: LONG_TASK, model: ctx.model, tooling: 'none' });
    let stopped = false;
    ctx.atEvent(({ event }) => {
      if (event.type !== 'text' || stopped) return;
      stopped = true;
      void run.stop();
    });
    const events = await ctx.collect(run);
    expect(finalOf(events)).toMatchObject({ type: 'error', kind: 'aborted' });
    expect(callsOn(ctx, 0)).toContain('interrupt');
    expect(callsOn(ctx, 0)).not.toContain('kill');
    expect(loggedOf(ctx, 'turn.finished').map((t) => t.outcome)).toEqual(['aborted']);
    expect(loggedOf(ctx, 'run.stopped').map((e) => e.outcome)).toEqual(['stopped']);
  },
};
