import { describe, expect, it, vi } from 'vitest';

import { fakeClient, fakeTranslation, llmClient } from '../../src/translate/client.js';
import type { Cell, ReviewRequest, TranslateRequest } from '../../src/translate/client.js';

/** No test reaches a provider: `prompt` is replaced, and each test counts what it received. */
const prompts: unknown[] = [];
vi.mock('@galanov-and-co/llm', () => ({
  prompt: async function* (args: unknown) {
    prompts.push(args);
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
    const review: ReviewRequest = { ...translate([]), kind: 'review', spans: false, items: [{ key: 'a', english: 'Hi', context: 'c', translation: 'Привет' }] };
    expect(JSON.parse((await client.review(review)).text)).toEqual({ verdict: { value: 'native' }, items: [{ key: 'a', result: 'pass' }] });
    await expect(client.review(review)).rejects.toThrow('fake: call 2 failed');
  });

  it('reduces plurals to other, which every language selects', () => {
    expect(fakeTranslation('{count, plural, one {# story} other {# stories}}', 'fr')).toBe('{count, plural, other {# fgbevrf}}');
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
});
