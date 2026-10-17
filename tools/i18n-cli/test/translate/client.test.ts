import { describe, expect, it, vi } from 'vitest';

import { translateCommand } from '../../src/cli/translate.js';
import type { TranslateDeps } from '../../src/cli/translate.js';
import { agentClient, fakeClient, fakeTranslation } from '../../src/translate/client.js';
import type { Cell, Provider, ReviewRequest, TranslateRequest } from '../../src/translate/client.js';
import { DEFAULT_ROW } from '../../src/translate/route.js';
import { copyFixture, runSync } from '../helpers.js';

/** No test reaches a harness: the agent module is replaced, and records every agent created, run started and kill. */
const created: unknown[] = [];
const runs: unknown[] = [];
let kills = 0;
/** How the next run ends: its `done`, an `error` of this kind, no final event at all, or never (a vendor process that stopped). */
let next: 'done' | 'hang' | 'cut' | { kind: string; message: string } = 'done';
/**
 * What the next run's `kill()` does: resolves at once, never settles, rejects, throws, or (`abort`) ends a hanging
 * stream with the `aborted` error a killed run ends with and resolves a turn of the event loop later.
 */
let killing: 'resolve' | 'never' | 'reject' | 'throw' | 'abort' = 'resolve';
/** The real `setImmediate`, held before a test fakes the timers. */
const nextTurn = setImmediate;
const ANSWER = '{"verdict":{"value":"native"},"items":[]}';
vi.mock('@galanov-and-co/agent', () => ({
  createAgent: (config: unknown) => {
    created.push(config);
    return {
      run: (options: unknown) => {
        runs.push(options);
        const end = next;
        next = 'done';
        const how = killing;
        killing = 'resolve';
        let aborted: () => void = () => undefined;
        const untilAborted = new Promise<void>((resolve) => {
          aborted = resolve;
        });
        return {
          runId: 'r',
          kill: () => {
            kills += 1;
            if (how === 'throw') throw new Error('kill threw');
            if (how === 'reject') return Promise.reject(new Error('kill failed'));
            if (how === 'never') return new Promise(() => undefined);
            if (how === 'abort') {
              aborted();
              // By then the stream has given its error, so a call that waits for the kill fails on `aborted`.
              return new Promise<void>((resolve) => nextTurn(resolve));
            }
            return Promise.resolve();
          },
          async *[Symbol.asyncIterator]() {
            // A log event's own `kind` and `error` fields are not the stream's: the client reads `type`.
            yield { type: 'run.started', kind: 'agent', continued: false };
            if (end === 'hang') {
              await untilAborted;
              yield { type: 'error', kind: 'aborted', message: 'the run was killed', attempts: [] };
              return;
            }
            yield { type: 'text', sessionId: 's', delta: ANSWER };
            yield { type: 'turn.finished', outcome: 'done', usage: { input: 1, cached: 1, output: 1 } };
            if (end === 'cut') return;
            if (typeof end === 'object') yield { type: 'error', kind: end.kind, message: end.message, attempts: [] };
            else yield { type: 'done', text: ANSWER, usage: { input: 100, cached: 20, output: 7 }, cost: { source: 'estimated' } };
          },
        };
      },
    };
  },
}));

/** The harness packages are replaced too: each factory gives a marker that names its package and the options it was called with. */
vi.mock('@galanov-and-co/agent-claude', () => ({ claude: (options: unknown) => ({ id: 'claude', from: '@galanov-and-co/agent-claude', options }) }));
vi.mock('@galanov-and-co/agent-codex', () => ({ codex: (options: unknown) => ({ id: 'codex', from: '@galanov-and-co/agent-codex', options }) }));
/** What `claude({ auth: 'subscription' })` and `codex({ auth: 'subscription' })` of the replaced packages give. */
const BUILT = {
  claude: { id: 'claude', from: '@galanov-and-co/agent-claude', options: { auth: 'subscription' } },
  codex: { id: 'codex', from: '@galanov-and-co/agent-codex', options: { auth: 'subscription' } },
};

/** A client whose login probe answers `logins`, so no test runs a vendor CLI. */
const clientFor = (logins: Provider[] = ['claude', 'codex'], callTimeoutMs?: number) =>
  agentClient({ logins: () => Promise.resolve(logins), ...(callTimeoutMs === undefined ? {} : { callTimeoutMs }) });

const CELL: Cell = { row: DEFAULT_ROW, provider: 'claude', model: 'opus', effort: 'high' };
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

describe('agentClient', () => {
  it('a done gives its text and its tokens, cached input counted, and the call is counted', async () => {
    const agent = await clientFor();
    expect(await agent.translate(translate([]))).toEqual({ text: ANSWER, inputTokens: 120, outputTokens: 7 });
    expect(agent.calls()).toBe(1);
  });

  it('the call carries the exact model and tooling none, and neither output nor eventLog', async () => {
    created.length = 0;
    runs.length = 0;
    const agent = await clientFor();
    await agent.review({ ...translate([]), kind: 'review', items: [], cell: { ...CELL, provider: 'codex', model: 'gpt-6-astra' } });
    expect(runs).toStrictEqual([{ input: 'p', model: { harness: 'codex', id: 'gpt-6-astra', effort: 'high' }, tooling: 'none' }]);
    expect(Object.keys(created[0] as object)).toEqual(['harnesses']);
  });

  describe.each([
    ['unset', undefined],
    ['set', 'decoy'],
  ])('with every key and token variable %s', (_state, value) => {
    it.each([
      [['claude', 'codex'], { claude: BUILT.claude, codex: BUILT.codex }],
      [['claude'], { claude: BUILT.claude }],
      [['codex'], { codex: BUILT.codex }],
    ] as [Provider[], object][])("passes only the logged-in harnesses %j, each as its own package's factory built it on the subscription login, in one agent for every call", async (logins, harnesses) => {
      for (const name of ['ANTHROPIC_API_KEY', 'ANTHROPIC_AUTH_TOKEN', 'CLAUDE_CODE_OAUTH_TOKEN', 'OPENAI_API_KEY', 'CODEX_ACCESS_TOKEN']) vi.stubEnv(name, value);
      vi.resetModules();
      try {
        // Loaded after the variables are set, so a declaration read from one when the module loads is seen as well.
        const fresh = await import('../../src/translate/client.js');
        created.length = 0;
        const agent = await fresh.agentClient({ logins: () => Promise.resolve(logins) });
        expect(created).toEqual([]);
        expect(await agent.loggedIn()).toEqual(logins);
        await agent.translate({ ...translate([]), cell: { ...CELL, provider: logins[0] as Provider } });
        await agent.translate({ ...translate([]), cell: { ...CELL, provider: logins[0] as Provider } });
        expect(created).toStrictEqual([{ harnesses }]);
      } finally {
        vi.unstubAllEnvs();
        vi.resetModules();
      }
    });
  });

  it('an error throws with its kind and the message the agent gave', async () => {
    next = { kind: 'auth', message: 'claude is not logged in on a subscription' };
    const agent = await clientFor();
    await expect(agent.translate(translate([]))).rejects.toThrow(new Error('claude opus: auth error: claude is not logged in on a subscription'));
  });

  it('a stream that ends with neither done nor error fails the call', async () => {
    next = 'cut';
    const agent = await clientFor();
    await expect(agent.translate(translate([]))).rejects.toThrow('claude opus: the stream ended without a result');
  });
});

describe("agentClient's deadline", () => {
  it('kills the run once and fails a call that stops answering once its deadline passes', async () => {
    kills = 0;
    next = 'hang';
    const agent = await clientFor(['claude'], 50);
    await expect(agent.review({ ...translate([]), kind: 'review', items: [] })).rejects.toThrow('claude opus: no result after 0.05 s; the call timed out');
    expect(kills).toBe(1);
    // The next call answers as usual, and a call that answers is not killed.
    expect((await agent.translate(translate([]))).outputTokens).toBe(7);
    expect(kills).toBe(1);
  }, 5_000);

  it.each([
    ['never settles', 'never'],
    ['ends the run with its aborted error and resolves a turn later', 'abort'],
    ['rejects', 'reject'],
    ['throws', 'throw'],
  ] as [string, typeof killing][])('fails the call on the timeout at the deadline, without waiting for a kill() that %s', async (_what, how) => {
    // Node raises these once the microtasks have drained; a kill() that fails must raise none.
    const unhandled: unknown[] = [];
    const record = (reason: unknown): void => void unhandled.push(reason);
    process.on('unhandledRejection', record);
    vi.useFakeTimers();
    try {
      kills = 0;
      next = 'hang';
      killing = how;
      const agent = await clientFor(['claude'], 60_000);
      // The outcome is read from a variable, so a call that never settles fails the assertion instead of the test's own timeout.
      let outcome: string | undefined;
      void agent.review({ ...translate([]), kind: 'review', items: [] }).then(
        () => (outcome = 'resolved'),
        (error: Error) => (outcome = error.message),
      );
      await vi.advanceTimersByTimeAsync(59_999);
      expect({ outcome, kills, timers: vi.getTimerCount() }).toEqual({ outcome: undefined, kills: 0, timers: 1 });
      await vi.advanceTimersByTimeAsync(1);
      expect({ outcome, kills, timers: vi.getTimerCount() }).toEqual({ outcome: 'claude opus: no result after 60 s; the call timed out', kills: 1, timers: 0 });
      vi.useRealTimers();
      await new Promise((resolve) => setImmediate(resolve));
      expect(unhandled).toEqual([]);
      // A second kill made once the first has resolved would have landed by now.
      expect(kills).toBe(1);
    } finally {
      vi.useRealTimers();
      process.off('unhandledRejection', record);
    }
  });

  it('leaves no timer behind once a call returns', async () => {
    vi.useFakeTimers();
    try {
      const agent = await clientFor(['claude'], 60_000);
      expect((await agent.translate(translate([]))).outputTokens).toBe(7);
      expect(vi.getTimerCount()).toBe(0);
    } finally {
      vi.useRealTimers();
    }
  });
});

describe('gco-i18n translate on agentClient', () => {
  it.each([
    ['the agent ends with an auth error, naming the model and the kind', undefined, { kind: 'auth', message: 'claude is not logged in on a subscription' }, 'claude opus: auth error: claude is not logged in on a subscription'],
    ['passes its deadline, naming the model and the time', 50, 'hang', 'claude opus: no result after 0.05 s; the call timed out'],
  ] as [string, number | undefined, typeof next, string][])('stops the run at the call that %s', async (_what, callTimeoutMs, end, message) => {
    const root = copyFixture('web-only');
    runSync(root);
    const client = await clientFor(['claude'], callTimeoutMs);
    const unused = (what: string) => (): never => {
      throw new Error(`the run reached ${what}`);
    };
    const deps: TranslateDeps = {
      ready: () => Promise.resolve(undefined),
      client: () => Promise.resolve(client),
      models: () => Promise.resolve([{ provider: 'claude', model: 'opus', effort: 'high' }]),
      lid: unused('the language identifier'),
      github: unused('GitHub'),
      now: () => new Date('2026-10-09T00:00:00Z'),
      out: () => undefined,
      err: () => undefined,
    };
    next = end;
    const run = translateCommand(['--go-ahead', 'owner-2026-10-09.a', '--max-calls', '8', '--max-output-tokens', '4000', '--only', 'fr', '--root', root], deps);
    await expect(run).rejects.toThrow(new Error(message));
    expect(client.calls()).toBe(1);
  });
});
