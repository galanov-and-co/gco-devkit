// media-submit (D3): a submit is one request, never retried, and answers a job whose id part the adapter reads back
// to the same job.
import { expect } from 'vitest';

import type { ContractCase } from './case.js';
import { submits } from './media-common.js';

export const mediaSubmitCase: ContractCase = {
  name: 'media-submit',
  kind: 'media',
  async run(ctx) {
    const job = await ctx.provider.submit(ctx.access, ctx.request);
    expect(job.providerJobId).not.toBe('');
    expect(job.endpoint).toBe(ctx.request.endpoint);
    expect(ctx.provider.decodeId(ctx.provider.encodeId(job))).toEqual(job);
    // One submit, the last request: nothing is read or retried behind it.
    expect(submits(ctx)).toEqual([ctx.sent().length - 1]);
  },
};
