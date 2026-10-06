// media-refusal (D3, D6, D23): a job the vendor's content policy refuses ends `refusal`, at the result read, though
// its status read a plain `completed`. No input provokes one on purpose, so live it is on the adapter's `byDesign`
// list and replays from a docs frame.
import { expect } from 'vitest';

import type { ContractCase } from './case.js';
import { sentBy, untilCompleted } from './media-common.js';

export const mediaRefusalCase: ContractCase = {
  name: 'media-refusal',
  kind: 'media',
  trigger: true,
  errorKind: 'refusal',
  async run(ctx) {
    const job = await ctx.provider.submit(ctx.access, ctx.request);
    await untilCompleted(ctx, job);
    await expect(ctx.provider.result(ctx.access, job)).rejects.toMatchObject({
      name: 'AgentError',
      kind: 'refusal',
    });
    expect(sentBy(ctx, 'GET').at(-1)).toBe(job.responseUrl);
  },
};
