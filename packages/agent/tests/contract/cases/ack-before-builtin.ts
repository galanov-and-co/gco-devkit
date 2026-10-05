// `acknowledged` precedes a vendor built-in tool call, before any text (D5, D29 S1): a failure after the call is a
// turn failure, never a fallback that would repeat the tool's effect.
import { expect } from 'vitest';

import type { ContractCase } from './case.js';
import { builtinLevel, expectDone, runOn } from './common.js';
import { builtin } from '../../../src/tools/presets.js';

export const ackBeforeBuiltinCase: ContractCase = {
  name: 'ack-before-builtin',
  kind: 'text',
  needs: [builtinLevel('read')],
  async run(ctx) {
    const events = await runOn(
      ctx,
      {
        input:
          'Use your file-reading tool to read package.json in the current working directory, then reply with only the value of its name field.',
        tooling: 'builtin',
      },
      { tools: [builtin('read')] },
    );
    expectDone(events);
    expect(ctx.seen.events[0], 'the first harness event is not acknowledged').toBe('acknowledged');
    expect(ctx.seen.events.filter((type) => type === 'acknowledged')).toHaveLength(1);
    expect(ctx.seen.events.indexOf('text'), 'no text').toBeGreaterThan(0);
  },
};
