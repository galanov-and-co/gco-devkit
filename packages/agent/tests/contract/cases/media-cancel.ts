// media-cancel (D3, D23): a cancel is one request to the URL the submit returned, and resolves whatever the vendor
// answers: a cancel is a request, which a job already running may outlive.
import { expect } from 'vitest';

import type { ContractCase } from './case.js';
import { sentBy } from './media-common.js';

export const mediaCancelCase: ContractCase = {
  name: 'media-cancel',
  kind: 'media',
  async run(ctx) {
    const job = await ctx.provider.submit(ctx.access, ctx.request);
    await expect(ctx.provider.cancel(ctx.access, job)).resolves.toBeUndefined();
    expect(ctx.sent().map((request) => request.method)).toEqual(['POST', 'PUT']);
    expect(sentBy(ctx, 'PUT')).toEqual([job.cancelUrl]);
  },
};
