// What the media cases share (D3): the polls until a job is final, on the adapter's own `poll`, the submit request
// among the requests sent, and the PNG signature an output is checked by.
import { expect } from 'vitest';

import type { MediaJobRef, MediaPoll } from '../../../src/contracts.js';
import type { MediaContext } from './case.js';

const sleep = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms));

/** A job takes seconds; a case that polled it this often without a final answer has failed. */
const MAX_POLLS = 280;

/** Polls the job until it is final, and returns every answer. A failed poll fails the case. */
export async function untilFinal(ctx: MediaContext, job: MediaJobRef): Promise<MediaPoll[]> {
  const seen: MediaPoll[] = [];
  for (let poll = 0; poll < MAX_POLLS; poll++) {
    const answer = await ctx.provider.poll(ctx.access, job);
    seen.push(answer);
    if (answer.status !== 'in_progress') return seen;
    await sleep(ctx.pollMs);
  }
  throw new Error(`the job was not final after ${String(MAX_POLLS)} polls`);
}

/** The final answer of `untilFinal`, after every earlier one was `in_progress`. */
export async function finalOf(
  ctx: MediaContext,
  job: MediaJobRef,
): Promise<Exclude<MediaPoll, { status: 'in_progress' }>> {
  const seen = await untilFinal(ctx, job);
  expect(seen.slice(0, -1).every((answer) => answer.status === 'in_progress')).toBe(true);
  const last = seen.at(-1)!;
  if (last.status === 'in_progress') throw new Error('the job is in progress');
  return last;
}

const PNG = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a];
export const isPng = (data: Uint8Array): boolean => PNG.every((byte, at) => data[at] === byte);

/** The indexes of the case's submits: each a POST whose URL ends with the request's endpoint. */
export const submits = (ctx: MediaContext): number[] =>
  ctx
    .sent()
    .flatMap((request, at) =>
      request.method === 'POST' && request.url.endsWith(`/${ctx.request.endpoint}`) ? [at] : [],
    );
