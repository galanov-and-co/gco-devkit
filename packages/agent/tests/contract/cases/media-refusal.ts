// media-refusal (D3, D6): a job the vendor's content policy refuses ends failed, `refusal`. No input provokes one on
// purpose, so live it is on the adapter's `byDesign` list and replays from a docs frame.
import { expect } from 'vitest';

import type { ContractCase } from './case.js';
import { finalOf } from './media-common.js';

export const mediaRefusalCase: ContractCase = {
  name: 'media-refusal',
  kind: 'media',
  trigger: true,
  errorKind: 'refusal',
  async run(ctx) {
    const job = await ctx.provider.submit(ctx.access, ctx.request);
    expect(await finalOf(ctx, job)).toMatchObject({
      status: 'failed',
      error: { name: 'AgentError', kind: 'refusal' },
    });
  },
};
