import { afterEach, beforeEach, expect, test, vi } from 'vitest';

import { type Answer, searchWhileTyping } from './search-while-typing.ts';

/** The requests so far, each to answer by hand. */
let requests: {
  text: string;
  signal: AbortSignal;
  answer: (answer: Answer<string>) => void;
  fail: (error: Error) => void;
}[];
const onfound = vi.fn();
const onerror = vi.fn();
const asked = () => requests.map(({ text }) => text);
const start = () =>
  searchWhileTyping<string>({
    find: (text, signal) =>
      new Promise((resolve, reject) => {
        requests.push({ text, signal, answer: resolve, fail: reject });
      }),
    matches: (one, text) => one.startsWith(text),
    onfound,
    onerror,
  });

beforeEach(() => {
  vi.useFakeTimers();
  vi.clearAllMocks();
  requests = [];
});
afterEach(() => {
  vi.useRealTimers();
});

test('asks from the third letter on, once people pause, and with Enter at once', () => {
  const search = start();
  for (const text of ['a', 'an', 'ann', 'anna']) {
    search.type(text);
    vi.advanceTimersByTime(299);
  }
  expect(asked()).toEqual([]);
  vi.advanceTimersByTime(1);
  expect(asked()).toEqual(['anna']);
  search.type('bert');
  search.enter('bert');
  expect(asked()).toEqual(['anna', 'bert']);
});

test('cancels the older request, and its late answer changes nothing', async () => {
  const search = start();
  search.enter('anna');
  search.enter('bert');
  expect(requests[0]?.signal.aborted).toBe(true);
  requests[1]?.answer({ found: ['bert'] });
  requests[0]?.answer({ found: ['anna'] });
  await vi.advanceTimersByTimeAsync(0);
  expect(onfound.mock.calls).toEqual([[['bert'], 'bert']]);
});

test('asks the same text again only after a minute, or once told to forget', async () => {
  const search = start();
  search.enter('ann');
  requests[0]?.answer({ found: ['anna'] });
  await vi.advanceTimersByTimeAsync(59_000);
  search.enter('ann');
  expect(onfound).toHaveBeenCalledTimes(2);
  expect(asked()).toEqual(['ann']);
  await vi.advanceTimersByTimeAsync(1000);
  search.enter('ann');
  expect(asked()).toEqual(['ann', 'ann']);
  search.forget();
  requests[1]?.answer({ found: ['anna'] });
  await vi.advanceTimersByTimeAsync(0);
  search.enter('ann');
  expect(asked()).toEqual(['ann', 'ann', 'ann']);
});

test('filters an answer with all matches for a longer text, and asks after any other', async () => {
  const search = start();
  search.enter('ann');
  requests[0]?.answer({ found: ['anna', 'anne'], all: true });
  await vi.advanceTimersByTimeAsync(0);
  search.type('anne');
  expect(onfound).toHaveBeenLastCalledWith(['anne'], 'anne');
  search.enter('ber');
  requests[1]?.answer({ found: ['bert'] });
  await vi.advanceTimersByTimeAsync(0);
  search.enter('bern');
  expect(asked()).toEqual(['ann', 'ber', 'bern']);
});

test('cancels the request when too few letters are left', () => {
  const search = start();
  search.enter('ann');
  search.type('an');
  expect(requests[0]?.signal.aborted).toBe(true);
  expect(onfound.mock.calls).toEqual([[undefined, 'an']]);
});

test('reports a failed request and asks the same text again', async () => {
  const search = start();
  search.enter('ann');
  const error = new Error('offline');
  requests[0]?.fail(error);
  await vi.advanceTimersByTimeAsync(0);
  expect(onerror.mock.calls).toEqual([[error, 'ann']]);
  search.enter('ann');
  expect(asked()).toEqual(['ann', 'ann']);
});
