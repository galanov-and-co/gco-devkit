// media-result (D3, D17, D23): a completed job's result is read at the URL its submit returned and gives the output
// files, downloaded, with a cost from the units the reply bills and the endpoint's unit price.
import { expect } from 'vitest';

import type { ContractCase } from './case.js';
import { isPng, sentBy, untilCompleted } from './media-common.js';

export const mediaResultCase: ContractCase = {
  name: 'media-result',
  kind: 'media',
  async run(ctx) {
    const job = await ctx.provider.submit(ctx.access, ctx.request);
    await untilCompleted(ctx, job);
    const before = sentBy(ctx, 'GET').length;
    const result = await ctx.provider.result(ctx.access, job);
    if (!result.read) throw new Error('the result read got no reply');
    expect(result.files.length).toBeGreaterThanOrEqual(1);
    for (const file of result.files) {
      expect(file.name).not.toBe('');
      expect(isPng(file.data)).toBe(true);
    }
    expect(result.cost.source).toBe('estimated');
    expect(result.cost.usd).toBeGreaterThan(0);
    // The first read after the status reads is the result, at the returned URL; one submit in all.
    expect(sentBy(ctx, 'GET')[before]).toBe(job.responseUrl);
    expect(sentBy(ctx, 'POST')).toHaveLength(1);
  },
};
