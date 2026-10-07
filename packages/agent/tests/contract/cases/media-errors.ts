// The media error cases a live call provokes on purpose (D3, D6, D23): a key the vendor does not know, refused at
// the submit, and an input the endpoint refuses once it runs the job, which its status never shows.
import { expect } from 'vitest';

import type { ContractCase } from './case.js';
import { sentBy, untilCompleted } from './media-common.js';

const mediaErrorAuthCase: ContractCase = {
  name: 'media-error-auth',
  kind: 'media',
  async run(ctx) {
    await expect(ctx.provider.submit(ctx.wrongAccess, ctx.request)).rejects.toMatchObject({
      name: 'AgentError',
      kind: 'auth',
    });
    // The submit is sent once and never retried.
    expect(ctx.sent().map((request) => request.method)).toEqual(['POST']);
  },
};

const mediaErrorInvalidCase: ContractCase = {
  name: 'media-error-invalid',
  kind: 'media',
  async run(ctx) {
    const job = await ctx.provider.submit(ctx.access, ctx.refusedRequest);
    const seen = await untilCompleted(ctx, job);
    // The failed job's status is a plain `completed`: its outcome is the result read's.
    expect(seen.at(-1)).toBe('completed');
    await expect(ctx.provider.result(ctx.access, job)).rejects.toMatchObject({
      name: 'AgentError',
      kind: 'invalid',
    });
    expect(sentBy(ctx, 'GET').at(-1)).toBe(job.responseUrl);
  },
};

export const mediaErrorCases: readonly ContractCase[] = [mediaErrorAuthCase, mediaErrorInvalidCase];
