// media-status (D3): a job's polls answer in progress until one answers it final, and a poll submits nothing.
import { expect } from 'vitest';

import type { ContractCase } from './case.js';
import { submits, untilFinal } from './media-common.js';

export const mediaStatusCase: ContractCase = {
  name: 'media-status',
  kind: 'media',
  async run(ctx) {
    const job = await ctx.provider.submit(ctx.access, ctx.request);
    const before = ctx.sent().length;
    const seen = await untilFinal(ctx, job);
    expect(seen.at(-1)?.status).toBe('finished');
    expect(seen.slice(0, -1).every((answer) => answer.status === 'in_progress')).toBe(true);
    // Every poll sent at least one request, and none of them was a submit.
    expect(ctx.sent().length - before).toBeGreaterThanOrEqual(seen.length);
    expect(submits(ctx)).toHaveLength(1);
  },
};
