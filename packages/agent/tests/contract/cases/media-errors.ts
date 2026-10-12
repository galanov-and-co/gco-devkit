// The media error cases a live call provokes on purpose (D3, D6): a key the vendor does not know, refused before any
// job is made, and an input the endpoint refuses once it runs the job, which ends it failed `invalid`.
import { expect } from 'vitest';

import type { ContractCase } from './case.js';
import { finalOf, submits } from './media-common.js';

const mediaErrorAuthCase: ContractCase = {
  name: 'media-error-auth',
  kind: 'media',
  async run(ctx) {
    await expect(ctx.provider.submit(ctx.wrongAccess, ctx.request)).rejects.toMatchObject({
      name: 'AgentError',
      kind: 'auth',
    });
    // Nothing is retried: no request is sent twice, and at most one submit.
    const sent = ctx.sent().map((request) => `${request.method} ${request.url}`);
    expect(new Set(sent).size).toBe(sent.length);
    expect(submits(ctx).length).toBeLessThanOrEqual(1);
  },
};

const mediaErrorInvalidCase: ContractCase = {
  name: 'media-error-invalid',
  kind: 'media',
  async run(ctx) {
    const job = await ctx.provider.submit(ctx.access, ctx.refusedRequest);
    expect(await finalOf(ctx, job)).toMatchObject({
      status: 'failed',
      error: { name: 'AgentError', kind: 'invalid' },
    });
  },
};

export const mediaErrorCases: readonly ContractCase[] = [mediaErrorAuthCase, mediaErrorInvalidCase];
