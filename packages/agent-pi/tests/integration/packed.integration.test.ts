// `@galanov-and-co/agent-pi` as a host installs it (D17 R2): the core and this package are packed, a throwaway host
// installs both tarballs, and a script there builds an agent with `pi()` passed in under its name and drives one
// `run()` on a scripted answer: the real run loop, the real Pi harness and `pi-durable` under it, with the host's
// `fetch` replaced by one that answers the chat request from a script, so nothing leaves the machine. A second host
// installs the core alone and shows what a product without the harness package gets: a failed type-check and a
// failed import, before any agent exists. The hosts and what they prove that unit tests cannot are
// ../../../agent/tests/integration/packed-host.ts's.
import { mkdtemp, readFile, realpath, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import {
  CORE,
  fresh,
  hostOf,
  pack,
  ran,
  sh,
  SLOW,
  typeCheck,
  type Packed,
} from '../../../agent/tests/integration/packed-host.js';

const PACKAGE = path.join(import.meta.dirname, '../..');
const MODEL = 'openai/gpt-5-nano';

/**
 * The host's script: an agent on Pi alone, one run, and what came of it. The scripted `fetch` answers the one chat
 * request with a whole stream, as fal's OpenRouter route sends one, and keeps what the request carried.
 */
const DRIVE = `
import { createAgent } from '@galanov-and-co/agent';
import { pi } from '@galanov-and-co/agent-pi';

const chunk = (delta, finish, usage) =>
  'data: ' +
  JSON.stringify({
    id: 'gen-scripted',
    object: 'chat.completion.chunk',
    created: 1,
    model: '${MODEL}',
    choices: [{ index: 0, delta, finish_reason: finish }],
    ...(usage === undefined ? {} : { usage }),
  }) +
  '\\n\\n';
const ANSWER =
  chunk({ role: 'assistant', content: 'hello from the script' }, null) +
  chunk({}, 'stop', { prompt_tokens: 10, completion_tokens: 5, total_tokens: 15, cost: 0.000123 }) +
  'data: [DONE]\\n\\n';

const requests = [];
globalThis.fetch = async (input, init) => {
  const request = new Request(input, init);
  const body = await request.json();
  requests.push({
    method: request.method,
    url: request.url,
    authorization: request.headers.get('authorization'),
    fallback: request.headers.get('x-app-fal-disable-fallback'),
    model: body.model,
    users: body.messages.filter((message) => message.role === 'user').map((message) => message.content),
  });
  return new Response(ANSWER, { status: 200, headers: { 'content-type': 'text/event-stream' } });
};

const built = pi({ auth: { provider: 'fal', apiKey: 'a-scripted-key' } });
const agent = createAgent({ harnesses: { pi: built } });
const types = [];
let last;
for await (const event of agent.run({
  input: 'Say hello.',
  model: { harness: 'pi', id: '${MODEL}', effort: 'low' },
  tooling: 'none',
})) {
  types.push(event.type);
  last = event;
}

let refused;
try {
  createAgent({ harnesses: { pi: { auth: { provider: 'fal', apiKey: 'a-scripted-key' } } } });
} catch (error) {
  refused = { kind: error.kind, message: error.message };
}

console.log(
  JSON.stringify({
    core: import.meta.resolve('@galanov-and-co/agent'),
    harness: import.meta.resolve('@galanov-and-co/agent-pi'),
    built: { id: built.id, build: built.build, adapter: typeof built.adapter, files: typeof built.files },
    last,
    text: types.includes('text'),
    requests,
    refused,
  }),
);
`;

/** The host's types: the harness as its package built it is what `createAgent` takes under its name. */
const TYPES = `
import { createAgent, type Agent, type AgentConfig } from '@galanov-and-co/agent';
import { pi } from '@galanov-and-co/agent-pi';

const config: AgentConfig = { harnesses: { pi: pi({ auth: { provider: 'fal', apiKey: 'a-key' } }) } };
export const agent: Agent = createAgent(config);
`;

/** What a host wrote for 0.3.0: the harness as its auth alone. */
const AS_BEFORE = `
import { createAgent } from '@galanov-and-co/agent';

export const agent = createAgent({ harnesses: { pi: { auth: { provider: 'fal', apiKey: 'a-key' } } } });
`;

let work: string;
let host: string;
let bare: string;
let core: Packed;
let harness: Packed;

beforeAll(async () => {
  work = await mkdtemp(path.join(tmpdir(), 'agent-pi-packed-'));
  core = await pack(CORE, work);
  harness = await pack(PACKAGE, work);
  host = await hostOf(work, 'host', [core, harness]);
  bare = await hostOf(work, 'host-without-the-harness', [core]);
}, 2 * SLOW);

afterAll(async () => {
  if (work !== undefined) await rm(work, { recursive: true, force: true });
});

describe('the packed tarball', () => {
  it(
    'holds the dist/ the current sources compile to',
    async () => {
      const { shipped, built, stale } = await fresh(harness, work, 'fresh');
      expect(built).toContain('index.js');
      expect(built).toContain('edge.js');
      expect(shipped, 'dist/ is stale: run `pnpm build`').toEqual(built);
      expect(stale, 'dist/ is stale: run `pnpm build`').toEqual([]);
    },
    SLOW,
  );

  it('names the core as a peer at the workspace core’s version, and its vendor packages as its own', async () => {
    const installed = JSON.parse(
      await readFile(path.join(host, 'node_modules/@galanov-and-co/agent-pi/package.json'), 'utf8'),
    ) as { peerDependencies: Record<string, string>; dependencies: Record<string, string> };
    expect(installed.peerDependencies).toEqual({
      '@galanov-and-co/agent': `^${core.manifest.version}`,
    });
    expect(installed.dependencies).toEqual(harness.manifest.dependencies);
  });

  it('gives a Worker the edge build and Node the server build', () => {
    expect(harness.manifest.exports['.']).toEqual({
      workerd: { types: './dist/edge.d.ts', default: './dist/edge.js' },
      types: './dist/index.d.ts',
      default: './dist/index.js',
    });
    for (const file of ['dist/index.js', 'dist/index.d.ts', 'dist/edge.js', 'dist/edge.d.ts'])
      expect(harness.paths.has(file), file).toBe(true);
  });

  it('leaves the core’s tarball no vendor package', () => {
    const vendors = Object.keys(core.manifest.dependencies ?? {}).filter((name) =>
      /^@(?:anthropic-ai|openai|earendil-works|modelcontextprotocol)\//.test(name),
    );
    expect(vendors).toEqual([]);
  });
});

describe('a host of the installed tarballs', () => {
  it(
    'drives one run() on a scripted answer through pi() passed in under its name',
    async () => {
      await writeFile(path.join(host, 'drive.mjs'), DRIVE);
      const out = JSON.parse(await sh(process.execPath, ['drive.mjs'], host)) as Record<
        string,
        unknown
      >;
      // The host's own copies, wherever its package manager keeps them: not the workspace's.
      const installed = (file: string): Promise<string> =>
        realpath(path.join(host, 'node_modules/@galanov-and-co', file));
      expect(String(out['core'])).toBe(`file://${await installed('agent/dist/server.js')}`);
      expect(String(out['harness'])).toBe(`file://${await installed('agent-pi/dist/index.js')}`);
      expect(String(out['core'])).toContain(await realpath(host));
      expect(out['built']).toEqual({
        id: 'pi',
        build: 'server',
        adapter: 'function',
        files: 'undefined',
      });
      expect(out['last']).toMatchObject({
        type: 'done',
        text: 'hello from the script',
        usage: { input: 10, output: 5 },
        // fal's own figure, read from the stream's last usage chunk (D17 R1).
        cost: { usd: 0.000123, source: 'reported' },
      });
      expect(out['text']).toBe(true);
      expect(out['requests']).toEqual([
        {
          method: 'POST',
          url: 'https://fal.run/openrouter/router/openai/v1/chat/completions',
          authorization: 'Key a-scripted-key',
          fallback: '1',
          model: MODEL,
          users: ['Say hello.'],
        },
      ]);
      expect(out['refused']).toEqual({
        kind: 'invalid',
        message:
          'pi must be passed as its package builds it: pi({ auth }) from @galanov-and-co/agent-pi',
      });
    },
    SLOW,
  );

  it(
    'type-checks the harness as createAgent takes it, under moduleResolution nodenext',
    async () => {
      const checked = await typeCheck(host, 'types.ts', TYPES);
      expect(checked.code, checked.stdout).toBe(0);
      expect(checked.stdout).toMatch(/@galanov-and-co\/agent-pi\/dist\/index\.d\.ts$/m);
      expect(checked.stdout).toMatch(/@galanov-and-co\/agent\/dist\/built\.d\.ts$/m);
    },
    SLOW,
  );
});

describe('a host without the harness package', () => {
  it(
    'fails the type-check on the import of the package it does not install',
    async () => {
      const checked = await typeCheck(bare, 'types.ts', TYPES);
      expect(checked.code).not.toBe(0);
      expect(checked.stdout).toMatch(
        /^types\.ts\(3,20\): error TS2307: Cannot find module '@galanov-and-co\/agent-pi' or its corresponding type declarations\.$/m,
      );
    },
    SLOW,
  );

  it(
    'fails the type-check on a harness given as 0.3.0 took it',
    async () => {
      const checked = await typeCheck(bare, 'as-before.ts', AS_BEFORE);
      expect(checked.code).not.toBe(0);
      expect(checked.stdout).toMatch(/^as-before\.ts\(\d+,\d+\): error TS2\d{3}: /m);
      expect(checked.stdout).toContain(
        "is missing the following properties from type 'BuiltHarness",
      );
    },
    SLOW,
  );

  it(
    'fails at the import, before an agent exists, when run unchecked',
    async () => {
      await writeFile(path.join(bare, 'drive.mjs'), DRIVE);
      const out = await ran(process.execPath, ['drive.mjs'], bare);
      expect(out.code).not.toBe(0);
      expect(out.stderr).toContain('ERR_MODULE_NOT_FOUND');
      expect(out.stderr).toContain("Cannot find package '@galanov-and-co/agent-pi'");
      expect(out.stdout).toBe('');
    },
    SLOW,
  );
});
