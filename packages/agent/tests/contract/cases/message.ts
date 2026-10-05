// A mid-turn message (D4): a child's report reaches its creator while the creator's turn is active, through
// `message()`, which the harness accepts; it is logged delivered and the run ends done.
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
} from './common.js';

export const messageCase: ContractCase = {
  name: 'message',
  kind: 'text',
  needs: [midTurnInput],
  async run(ctx) {
    const input = `${createChild(ctx, 'Reply with the single word ok.')} Then call session_read on that session until its status is finished, and reply with the word it reported.`;
    expectDone(
      await ctx.collect(orchestrated(ctx).run({ input, model: ctx.model, tooling: 'none' })),
    );
    const [top, child] = sessionIdsOf(ctx);
    expect(callsOn(ctx, 0)).toContain('message:accepted');
    expect(callsOn(ctx, 0)).not.toContain('turn');
    const report = loggedOf(ctx, 'message.sent').find((m) => m.from === child && m.to === top);
    expect(report, 'no report from the child to the top session').toBeDefined();
    expect(loggedOf(ctx, 'message.delivered').map((d) => d.messageId)).toContain(report!.messageId);
  },
};
