// media-submit (D3, D23): a submit is one request, and answers with the job's id and the three URLs every later call
// uses.
import { expect } from 'vitest';

import type { ContractCase } from './case.js';
import { sentBy } from './media-common.js';

export const mediaSubmitCase: ContractCase = {
  name: 'media-submit',
  kind: 'media',
  async run(ctx) {
    const job = await ctx.provider.submit(ctx.access, ctx.request);
    expect(job.jobId).not.toBe('');
    expect(job.endpoint).toBe(ctx.request.endpoint);
    const urls = [job.statusUrl, job.responseUrl, job.cancelUrl];
    expect(new Set(urls).size).toBe(3);
    for (const url of urls) {
      expect(new URL(url).protocol).toBe('https:');
      expect(url).toContain(job.jobId);
    }
    // Exactly one request, the submit: nothing is read or retried behind it.
    expect(ctx.sent().map((request) => request.method)).toEqual(['POST']);
    expect(sentBy(ctx, 'POST')[0]).toMatch(new RegExp(`/${ctx.request.endpoint}$`));
  },
};
