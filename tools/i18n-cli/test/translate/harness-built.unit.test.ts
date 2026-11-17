/**
 * Which harness packages `translate` loads (the model layer of the README): those of the providers the run is on,
 * and no other. Here both CLIs are logged in, `@galanov-and-co/agent-codex` is installed and
 * `@galanov-and-co/agent-claude` is not: its import fails as Node fails a package that is absent.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { realDeps, translateCommand } from '../../src/cli/translate.js';
import type { TranslateDeps } from '../../src/cli/translate.js';
import { harnessesReady } from '../../src/translate/agent.js';
import { agentClient } from '../../src/translate/client.js';
import type { Cell, Provider, TranslateRequest } from '../../src/translate/client.js';
import { DEFAULT_ROW } from '../../src/translate/route.js';
import { copyFixture, runSync } from '../helpers.js';

const ANSWER = '{"verdict":{"value":"native"},"items":[]}';
const created: unknown[] = [];
const runs: unknown[] = [];
vi.mock('@galanov-and-co/agent', () => ({
  createAgent: (config: unknown) => {
    created.push(config);
    return {
      run: (options: unknown) => {
        runs.push(options);
        return {
          kill: () => Promise.resolve(),
          // A plain generator: the client awaits each `next()`, which takes a plain result as well as a promise.
          *[Symbol.asyncIterator]() {
            yield { type: 'done', text: ANSWER, usage: { input: 1, cached: 0, output: 1 }, cost: { source: 'unknown' } };
          },
        };
      },
    };
  },
}));
vi.mock('@galanov-and-co/agent-codex', () => ({ codex: (options: unknown) => ({ id: 'codex', options }) }));
/** How many times the absent package was asked for. */
let claudeImports = 0;
vi.mock('@galanov-and-co/agent-claude', () => {
  claudeImports += 1;
  throw Object.assign(new Error("Cannot find package '@galanov-and-co/agent-claude' imported from /project/node_modules/@galanov-and-co/i18n-cli/dist/translate/agent.js"), {
    code: 'ERR_MODULE_NOT_FOUND',
  });
});
/** Both CLIs answer their status commands as logged in; nothing is spawned. */
vi.mock('node:child_process', () => ({
  execFile: (command: string, _args: string[], _options: unknown, done: (error: unknown, stdout: string, stderr: string) => void) => {
    if (command === 'claude') done(null, '{"loggedIn":true}', '');
    else done(null, '', 'Logged in using ChatGPT\n');
  },
}));

const BOTH = (): Promise<readonly Provider[]> => Promise.resolve(['claude', 'codex']);
const CODEX: Cell = { row: DEFAULT_ROW, provider: 'codex', model: 'gpt-6-astra', effort: 'high' };
const request: TranslateRequest = { kind: 'translate', language: 'ru', cell: CODEX, prompt: 'p', items: [] };
const ONLY_CODEX = [{ harnesses: { codex: { id: 'codex', options: { auth: 'subscription' } } } }];

beforeEach(() => {
  created.length = 0;
  runs.length = 0;
  claudeImports = 0;
});

describe('agentClient on the providers a run is on', () => {
  it('builds the harness of each provider named and imports no other package: every call on codex answers', async () => {
    const client = await agentClient({ logins: BOTH, providers: ['codex'] });
    expect(await client.loggedIn()).toEqual(['codex']);
    expect(await client.translate(request)).toMatchObject({ text: ANSWER });
    expect(await client.review({ ...request, kind: 'review', items: [] })).toMatchObject({ text: ANSWER });
    expect(created).toStrictEqual(ONLY_CODEX);
    expect(claudeImports).toBe(0);
  });

  it('with no provider named it is on every logged-in one, and the absent package fails its first call', async () => {
    const client = await agentClient({ logins: BOTH });
    expect(await client.loggedIn()).toEqual(['claude', 'codex']);
    await expect(client.translate(request)).rejects.toThrow();
    expect(created).toEqual([]);
  });

  it('a provider named and not logged in is not built', async () => {
    const client = await agentClient({ logins: () => Promise.resolve(['codex']), providers: ['claude', 'codex'] });
    expect(await client.loggedIn()).toEqual(['codex']);
    await client.translate(request);
    expect(created).toStrictEqual(ONLY_CODEX);
    expect(claudeImports).toBe(0);
  });
});

describe('gco-i18n translate --providers codex, with the claude harness package absent', () => {
  const FLAGS = ['--go-ahead', 'owner-2026-10-13.a', '--max-calls', '8', '--max-output-tokens', '4000', '--only', 'fr', '--providers', 'codex'];

  it('hands the client the providers the run names, checks and builds their harness packages alone, and makes its calls', async () => {
    const root = copyFixture('web-only');
    runSync(root);
    const asked: (readonly Provider[] | undefined)[] = [];
    const checked: (readonly Provider[] | undefined)[] = [];
    const err: string[] = [];
    const deps: TranslateDeps = {
      // The real check of the harness packages, on the real loader.
      ready: (providers) => (checked.push(providers), providers === undefined ? Promise.resolve(undefined) : harnessesReady(providers)),
      client: (providers) => (asked.push(providers), agentClient({ logins: BOTH, ...(providers === undefined ? {} : { providers }) })),
      models: () => Promise.resolve([{ provider: 'codex', model: 'gpt-6-astra', effort: 'high' }]),
      lid: () => Promise.reject(new Error('the run reached the language identifier')),
      github: () => {
        throw new Error('the run reached GitHub');
      },
      now: () => new Date('2026-10-13T00:00:00Z'),
      out: () => undefined,
      err: (text) => void err.push(text),
    };
    const code = await translateCommand([...FLAGS, '--root', root], deps);
    expect(asked).toEqual([['codex']]);
    expect(checked).toEqual([undefined, ['codex']]);
    expect(created).toStrictEqual(ONLY_CODEX);
    expect(runs.length).toBeGreaterThan(0);
    expect(claudeImports).toBe(0);
    // The scripted answer writes no key, so the language fails and the run exits 1, with no refusal printed.
    expect(err).toEqual([]);
    expect(code).toBe(1);
  });

  it('the real dependencies pass the providers named to the client: only they count as logged in', async () => {
    const client = await realDeps().client(['codex']);
    expect(await client.loggedIn()).toEqual(['codex']);
    expect(await (await realDeps().client()).loggedIn()).toEqual(['claude', 'codex']);
  });
});
