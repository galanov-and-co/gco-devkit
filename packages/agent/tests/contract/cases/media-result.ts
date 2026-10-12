// media-result (D3, D17): a finished job names its files, each on an https URL with its type, with a cost from the
// units the reply bills and the endpoint's unit price; `fetchFile` downloads each.
import { expect } from 'vitest';

import type { ContractCase } from './case.js';
import { finalOf, isPng, submits } from './media-common.js';

export const mediaResultCase: ContractCase = {
  name: 'media-result',
  kind: 'media',
  async run(ctx) {
    const job = await ctx.provider.submit(ctx.access, ctx.request);
    const final = await finalOf(ctx, job);
    if (final.status !== 'finished') throw new Error(`the job ended ${final.status}`);
    expect(final.files.length).toBeGreaterThanOrEqual(1);
    expect(final.cost.source).toBe('estimated');
    expect(final.cost.usd).toBeGreaterThan(0);
    for (const file of final.files) {
      expect(new URL(file.url).protocol).toBe('https:');
      expect(file.type).toBe('image/png');
      expect(isPng(await ctx.provider.fetchFile(ctx.access, job, { file }))).toBe(true);
    }
    expect(submits(ctx)).toHaveLength(1);
  },
};
