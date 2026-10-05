// `output` (D12): the core checks the final answer against the schema, valid and invalid.
import { expect } from 'vitest';

import type { ContractCase } from './case.js';
import { expectDone, finalOf, runOn, structuredOutput } from './common.js';

const prompt = 'What is 2 + 3? Answer in the requested format, with sum set to the true answer.';

export const outputCases: readonly ContractCase[] = [
  {
    name: 'output-valid',
    kind: 'text',
    needs: [structuredOutput],
    async run(ctx) {
      const output = {
        type: 'object',
        properties: { sum: { type: 'integer' } },
        required: ['sum'],
        additionalProperties: false,
      };
      const done = expectDone(await runOn(ctx, { input: prompt, output, tooling: 'none' }));
      expect(done.output).toEqual({ sum: 5 });
    },
  },
  {
    name: 'output-invalid',
    kind: 'text',
    needs: [structuredOutput],
    async run(ctx) {
      // A constraint the true answer fails: the core's check, not the vendor's, ends the run. Every object closed, as
      // Codex requires of a schema it accepts (D29 Phase 4 execution).
      const output = {
        type: 'object',
        properties: { sum: { type: 'integer', multipleOf: 7 } },
        required: ['sum'],
        additionalProperties: false,
      };
      expect(finalOf(await runOn(ctx, { input: prompt, output, tooling: 'none' }))).toMatchObject({
        type: 'error',
        kind: 'invalid_output',
      });
    },
  },
];
