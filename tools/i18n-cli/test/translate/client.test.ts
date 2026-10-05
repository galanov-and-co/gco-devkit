import { describe, expect, it, vi } from 'vitest';

import { causeText, fakeClient, fakeTranslation, llmClient } from '../../src/translate/client.js';
import type { Cell, ReviewRequest, TranslateRequest } from '../../src/translate/client.js';

/** No test reaches a provider: `prompt` is replaced, and each test counts what it received. */
const prompts: unknown[] = [];
/** When set, the next prompt fails with this classified error instead of answering. */
let failWith: unknown;
/** When true, the next prompt starts and then never answers: a vendor process that stopped. */
let hang = false;
vi.mock('@galanov-and-co/llm', () => ({
  prompt: async function* (args: unknown) {
    prompts.push(args);
    if (hang) {
      hang = false;
      yield { kind: 'init', vendorSessionId: 's' };
      await new Promise(() => undefined);
    }
    if (failWith !== undefined) {
      const classified = failWith;
      failWith = undefined;
      yield { kind: 'error', classified };
      return;
    }
    yield { kind: 'init', vendorSessionId: 's' };
    yield { kind: 'text', text: '{"verdict":{"value":"native"},' };
    yield { kind: 'text', text: '"items":[]}' };
    yield { kind: 'done', usage: { input: 100, cached: 20, output: 7, model: 'opus' } };
  },
}));

const CELL: Cell = { row: 'high-intelligence', provider: 'claude', model: 'opus', effort: 'high' };
const translate = (items: TranslateRequest['items']): TranslateRequest => ({ kind: 'translate', language: 'ru', cell: CELL, prompt: 'p', items });

describe('fakeClient', () => {
  it('answers a translate call with JSON of every item, in the language script, keep terms kept', async () => {
    const client = fakeClient({ keep: ['Nightale'] });
    const reply = await client.translate(translate([{ key: 'a', english: 'Welcome to Nightale, {name}', context: 'c' }]));
    const answer = JSON.parse(reply.text) as { items: { key: string; message: string }[] };
    expect(answer.items).toHaveLength(1);
    expect(answer.items[0]?.message).toMatch(/^[\p{Script=Cyrl} ,]+Nightale, \{name\}$/u);
    expect(reply.outputTokens).toBe(Math.ceil(reply.text.length / 4));
    expect(client.requests).toHaveLength(1);
  });

  it('passes every review unless scripted, and fails a call when told to', async () => {
    const client = fakeClient({ fail: (_request, ordinal) => ordinal === 2 });
    const review: ReviewRequest = { ...translate([]), kind: 'review', items: [{ key: 'a', english: 'Hi', context: 'c', translation: 'Привет' }] };
    expect(JSON.parse((await client.review(review)).text)).toEqual({ verdict: { value: 'native' }, items: [{ key: 'a', result: 'pass' }] });
    await expect(client.review(review)).rejects.toThrow('fake: call 2 failed');
  });

  it('reduces plurals to their exact =N branches and other, which every language takes', () => {
    expect(fakeTranslation('{count, plural, one {# story} other {# stories}}', 'fr')).toBe('{count, plural, other {# fgbevrf}}');
    expect(fakeTranslation('{count, plural, =0 {none} one {# story} other {# stories}}', 'fr')).toBe(
      '{count, plural, =0 {abar} other {# fgbevrf}}',
    );
  });
});

describe('llmClient', () => {
  it('runs each call as a bare-mode prompt on the request cell and counts it', async () => {
    const client = await llmClient();
    const reply = await client.translate(translate([]));
    expect(reply).toEqual({ text: '{"verdict":{"value":"native"},"items":[]}', inputTokens: 120, outputTokens: 7 });
    expect(prompts).toEqual([{ provider: 'claude', model: 'opus', effort: 'high', input: 'p', tooling: { builtin: false } }]);
    expect(client.calls()).toBe(1);
  });

  it.each([
    [
      'a codex turn error, its own message',
      { message: "The 'astra' model is not supported when using Codex with a ChatGPT account.", codexErrorInfo: 'badRequest' },
    ],
    [
      'a codex HTTP 400 body, the nested error.message',
      { type: 'error', status: 400, error: { type: 'invalid_request_error', message: "The 'astra' model is not supported when using Codex with a ChatGPT account." } },
    ],
  ])('names the cause of a failed call readably: %s', async (_what, cause) => {
    // What classifyError returns for { provider: 'codex', info: 'badRequest', cause } (packages/llm errors.ts).
    failWith = { kind: 'fatal', cause };
    const client = await llmClient();
    const failed = client.translate({ ...translate([]), cell: { row: 'max-intelligence', provider: 'codex', model: 'astra', effort: 'high' } });
    await expect(failed).rejects.toThrow("codex astra: fatal error: ");
    await expect(failed).rejects.toThrow("The 'astra' model is not supported when using Codex with a ChatGPT account.");
    await expect(failed).rejects.not.toThrow('[object Object]');
  });
});

describe('llmClient\'s deadline', () => {
  it('fails a call that stops answering once its deadline passes', async () => {
    hang = true;
    const client = await llmClient({ callTimeoutMs: 50 });
    await expect(client.review({ ...translate([]), kind: 'review', items: [] })).rejects.toThrow('claude opus: no result after 0.05 s; the call timed out');
    // The next call answers as usual.
    expect((await client.translate(translate([]))).outputTokens).toBe(7);
  }, 5_000);

  it('leaves no timer behind once a call returns', async () => {
    vi.useFakeTimers();
    try {
      const client = await llmClient({ callTimeoutMs: 60_000 });
      expect((await client.translate(translate([]))).outputTokens).toBe(7);
      expect(vi.getTimerCount()).toBe(0);
    } finally {
      vi.useRealTimers();
    }
  });
});

describe('causeText', () => {
  it('gives a message where there is one, the string as is, else compact JSON or String()', () => {
    const circular: Record<string, unknown> = {};
    circular['self'] = circular;
    expect(causeText(new Error('boom'))).toBe('boom');
    expect(causeText('plain')).toBe('plain');
    expect(causeText({ message: 'nested', code: 1 })).toBe('nested');
    expect(causeText({ error: { message: 'deep' } })).toBe('{"error":{"message":"deep"}}');
    expect(causeText(undefined)).toBe('undefined');
    expect(causeText(circular)).toBe('[object Object]');
  });
});
