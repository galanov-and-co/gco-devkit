// Our tools' argument parity (W10, D13): a number for a string property reaches the handler as a string.
import { expect } from 'vitest';

import type { ContractCase } from './case.js';
import { expectDone, runOn } from './common.js';
import { defineTool } from '../../../src/tools/presets.js';

export const toolArgsCase: ContractCase = {
  name: 'tool-args',
  kind: 'text',
  async run(ctx) {
    const received: unknown[] = [];
    const record = defineTool({
      name: 'record',
      description: 'Records a value.',
      input: { type: 'object', properties: { value: { type: 'string' } }, required: ['value'] },
      handler: (args) => {
        received.push(args);
        return 'recorded';
      },
    });
    const events = await runOn(
      ctx,
      {
        input:
          'Call the record tool exactly once, with value set to the JSON number 42. Then reply with the single word done.',
        tooling: 'none',
      },
      { tools: [record] },
    );
    expectDone(events);
    expect(received).toEqual([{ value: '42' }]);
  },
};
