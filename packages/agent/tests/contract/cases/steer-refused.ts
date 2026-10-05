// A mid-turn message the harness does not accept (D4): `message()` reports it refused, the core queues it and
// delivers it as the next turn's input through `turn()`, after the turn it was refused in is logged finished.
import { expect } from 'vitest';

import type { ContractCase } from './case.js';
import {
  callsOn,
  createChild,
  expectDone,
  loggedOf,
  midTurnInput,
  orchestrated,
  sessionIdsOf,
  steerRefusal,
} from './common.js';

export const steerRefusedCase: ContractCase = {
  name: 'steer-refused',
  kind: 'text',
  needs: [midTurnInput, steerRefusal],
  async run(ctx) {
    const input = `${createChild(ctx, 'Reply with the single word ok.')} Then call session_read on that session until its status is finished, and reply with the single word waited.`;
    expectDone(
      await ctx.collect(orchestrated(ctx).run({ input, model: ctx.model, tooling: 'none' })),
    );
    const [top, child] = sessionIdsOf(ctx);
    const calls = callsOn(ctx, 0);
    expect(calls).toContain('message:refused');
    expect(calls.indexOf('turn')).toBeGreaterThan(calls.indexOf('message:refused'));
    const report = loggedOf(ctx, 'message.sent').find((m) => m.from === child && m.to === top)!;
    const at = (e: { seq: number }) => e.seq;
    const delivered = loggedOf(ctx, 'message.delivered').find(
      (d) => d.messageId === report.messageId,
    );
    expect(delivered, 'the refused report was never delivered').toBeDefined();
    const firstEnd = loggedOf(ctx, 'turn.finished').find((t) => t.sessionId === top)!;
    expect(at(delivered!)).toBeGreaterThan(at(firstEnd));
  },
};
