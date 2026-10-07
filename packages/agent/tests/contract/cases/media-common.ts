// What the media cases share (D3): the wait for a job's status to read completed, on the provider's own `status`
// call, and the PNG signature an output is checked by.
import { expect } from 'vitest';

import type { MediaContext } from './case.js';
import type { MediaJob, MediaStatus } from '../../../src/contracts.js';

const sleep = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms));

/** A job takes seconds; a case that read its status this often without `completed` has failed. */
const MAX_READS = 280;

/** Reads the job's status until it is `completed`, and returns every reading. A read with no reply fails the case. */
export async function untilCompleted(ctx: MediaContext, job: MediaJob): Promise<MediaStatus[]> {
  const seen: MediaStatus[] = [];
  for (let read = 0; read < MAX_READS; read++) {
    const status = await ctx.provider.status(ctx.access, job);
    seen.push(status);
    if (status === 'completed') return seen;
    expect(status, `status read ${String(read)}`).toBe('pending');
    await sleep(ctx.pollMs);
  }
  throw new Error(`the job was not completed after ${String(MAX_READS)} status reads`);
}

const PNG = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a];
export const isPng = (data: Uint8Array): boolean => PNG.every((byte, at) => data[at] === byte);

/** The requests of a case by method, each as `METHOD url`. */
export const sentBy = (ctx: MediaContext, method: string): string[] =>
  ctx
    .sent()
    .filter((request) => request.method === method)
    .map((request) => request.url);
