// A message handed to the adapter after its final `turnEnd` (D4): reported not accepted, so nothing reaches the
// vendor, and the run ends with the turn's own answer. The case makes the call on the adapter's session itself.
import { expect } from 'vitest';

import type { ContractCase } from './case.js';
import { expectDone, midTurnInput, runOn } from './common.js';

export const messageAfterEndCase: ContractCase = {
  name: 'message-after-end',
  kind: 'text',
  needs: [midTurnInput],
  async run(ctx) {
    const answers: boolean[] = [];
    ctx.atEvent(async ({ event, session }) => {
      if (event.type !== 'turnEnd' || event.continues === true || answers.length > 0) return;
      answers.push(await session.message('Reply with the single word late.'));
    });
    const done = expectDone(
      await runOn(ctx, { input: 'Reply with the single word ok.', tooling: 'none' }),
    );
    expect(answers).toEqual([false]);
    expect(done.text).not.toMatch(/late/i);
  },
};
