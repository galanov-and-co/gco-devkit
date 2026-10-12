// media-cancel (D3): a cancel is one request after the submit, and resolves whatever the vendor answers: a cancel is
// a request, which a job already running may outlive.
import { expect } from 'vitest';

import type { ContractCase } from './case.js';
import { submits } from './media-common.js';

export const mediaCancelCase: ContractCase = {
  name: 'media-cancel',
  kind: 'media',
  async run(ctx) {
    const job = await ctx.provider.submit(ctx.access, ctx.request);
    const before = ctx.sent().length;
    await expect(ctx.provider.cancel(ctx.access, job)).resolves.toBeUndefined();
    expect(ctx.sent().length - before).toBe(1);
    expect(submits(ctx)).toHaveLength(1);
  },
};
