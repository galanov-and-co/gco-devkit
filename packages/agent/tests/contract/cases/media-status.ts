// media-status (D3, D23): a job's status is read at the URL its submit returned, `pending` until it is `completed`.
import { expect } from 'vitest';

import type { ContractCase } from './case.js';
import { sentBy, untilCompleted } from './media-common.js';

export const mediaStatusCase: ContractCase = {
  name: 'media-status',
  kind: 'media',
  async run(ctx) {
    const job = await ctx.provider.submit(ctx.access, ctx.request);
    const seen = await untilCompleted(ctx, job);
    expect(seen.at(-1)).toBe('completed');
    expect(seen.slice(0, -1).every((status) => status === 'pending')).toBe(true);
    // One status request per reading, each to the returned URL; no result is read by a status call.
    const reads = sentBy(ctx, 'GET');
    expect(reads).toHaveLength(seen.length);
    expect(reads.filter((url) => url !== job.statusUrl)).toEqual([]);
    expect(sentBy(ctx, 'POST')).toHaveLength(1);
  },
};
