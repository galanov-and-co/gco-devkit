// Wake between turns (D4): a report reaching an idle creator starts its next turn through `turn()`, and a second
// report reaching it during that turn is a mid-turn `message()` the harness accepts. The case paces both by events,
// not by how long the model writes: the first child's turn end reaches the core only after the creator's first turn
// has ended, and the second child's only once the woken turn calls `hold`, whose result waits for the core's
// `message()` on the creator. So the vendor's turn is still open when the steer reaches it. `hold` answers the same
// word every time, so a replayed call answers as recorded.
import { expect } from 'vitest';

import type { ContractCase } from './case.js';
import {
  callsOn,
  expectDone,
  loggedOf,
  midTurnInput,
  orchestrated,
  sessionIdsOf,
} from './common.js';
import { defineTool, sessionTools } from '../../../src/tools/presets.js';

/** A promise and the function that settles it. */
function gate(): { promise: Promise<void>; open: () => void } {
  let open = (): void => undefined;
  const promise = new Promise<void>((resolve) => (open = resolve));
  return { promise, open };
}

/** Bounds a wait the model could leave open by not following the prompt: the case then fails on its checks. */
const STALL_MS = 120_000;

export const wakeCase: ContractCase = {
  name: 'wake',
  kind: 'text',
  needs: [midTurnInput],
  async run(ctx) {
    const firstMayReport = gate();
    const secondMayReport = gate();
    const answered = gate();
    let topEnds = 0;
    let firstReporter: number | undefined;
    // The core's calls on the creator after its wake: the case waits for the first `message()` among them.
    const afterWake = () => {
      const calls = callsOn(ctx, 0);
      return calls.slice(calls.indexOf('turn') + 1);
    };
    ctx.atEvent(async ({ event, index }) => {
      if (event.type !== 'turnEnd') return;
      if (index === 0) {
        if (event.continues === true) return;
        topEnds += 1;
        firstMayReport.open();
        // A woken turn that ended without calling `hold` lets the second report through, so the run ends.
        if (topEnds > 1) secondMayReport.open();
        return;
      }
      firstReporter ??= index;
      await (index === firstReporter ? firstMayReport.promise : secondMayReport.promise);
    });
    const hold = defineTool({
      name: 'hold',
      description: 'Waits for the next report, then returns.',
      input: { type: 'object', properties: {} },
      handler: async () => {
        if (topEnds === 0) return 'held';
        secondMayReport.open();
        const timer = setTimeout(answered.open, STALL_MS);
        const poll = setInterval(() => {
          if (afterWake().some((call) => call.startsWith('message:'))) answered.open();
        }, 20);
        await answered.promise;
        clearTimeout(timer);
        clearInterval(poll);
        return 'held';
      },
    });
    const child = (word: string) =>
      JSON.stringify({
        prompt: `Reply with the single word ${word}.`,
        model: ctx.category,
        tooling: 'none',
      });
    const input = [
      `Call session_create once, with sessions set to [${child('one')}, ${child('two')}].`,
      'Then end your turn at once, replying with the single word started.',
      'When a report arrives, call the hold tool once, then reply with the single word both.',
    ].join(' ');
    expectDone(
      await ctx.collect(
        orchestrated(ctx, { tools: [sessionTools, hold] }).run({
          input,
          model: ctx.model,
          tooling: 'none',
        }),
      ),
    );
    const [top] = sessionIdsOf(ctx);
    const calls = callsOn(ctx, 0);
    expect(calls.indexOf('turn'), 'no wake').toBeGreaterThan(0);
    expect(afterWake()).toContain('message:accepted');
    const toTop = loggedOf(ctx, 'message.sent').filter((m) => m.to === top);
    expect(toTop).toHaveLength(2);
    expect(loggedOf(ctx, 'message.delivered').map((d) => d.messageId)).toEqual(
      expect.arrayContaining(toTop.map((m) => m.messageId)),
    );
  },
};
