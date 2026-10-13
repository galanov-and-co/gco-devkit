// `@galanov-and-co/agent-codex` as a host installs it (D17 R2): the core and this package are packed, a throwaway host
// installs both tarballs, and a script there builds an agent with `codex()` passed in under its name. No session is
// started, so no vendor process runs and no model is called. The host and what it proves that unit tests cannot are
// ../../../agent/tests/integration/packed-host.ts's.
import { mkdtemp, realpath, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import {
  CORE,
  fresh,
  hostOf,
  pack,
  sh,
  SLOW,
  typeCheck,
  type Packed,
} from '../../../agent/tests/integration/packed-host.js';

const PACKAGE = path.join(import.meta.dirname, '../..');

/** The host's script: an agent on Codex alone, and what the harness is as the core took it. */
const DRIVE = `
import { createAgent, models } from '@galanov-and-co/agent';
import { codex } from '@galanov-and-co/agent-codex';

const built = codex({ auth: 'subscription' });
const agent = createAgent({ harnesses: { codex: built } });
let refused;
try {
  createAgent({ harnesses: { codex: { auth: 'subscription' } } });
} catch (error) {
  refused = { kind: error.kind, message: error.message };
}
console.log(
  JSON.stringify({
    core: import.meta.resolve('@galanov-and-co/agent'),
    harness: import.meta.resolve('@galanov-and-co/agent-codex'),
    built: { id: built.id, build: built.build, auth: built.auth, adapter: typeof built.adapter },
    agent: Object.keys(agent).sort(),
    cells: Object.values(models()).flatMap((category) => category.cells).filter((cell) => cell.harness === 'codex').length,
    refused,
  }),
);
`;

/** The host's types: the harness as its package built it is what `createAgent` takes under its name. */
const TYPES = `
import { createAgent, type Agent, type AgentConfig } from '@galanov-and-co/agent';
import { codex } from '@galanov-and-co/agent-codex';

const config: AgentConfig = { harnesses: { codex: codex({ auth: 'subscription' }) } };
export const agent: Agent = createAgent(config);
`;

/** Codex takes a subscription and no key: the type refuses one before anything runs. */
const KEYED = `
import { codex } from '@galanov-and-co/agent-codex';

export const built = codex({ auth: { provider: 'fal', apiKey: 'a-key' } });
`;

let work: string;
let host: string;
let core: Packed;
let harness: Packed;

beforeAll(async () => {
  work = await mkdtemp(path.join(tmpdir(), 'agent-codex-packed-'));
  core = await pack(CORE, work);
  harness = await pack(PACKAGE, work);
  host = await hostOf(work, 'host', [core, harness]);
}, SLOW);

afterAll(async () => {
  if (work !== undefined) await rm(work, { recursive: true, force: true });
});

describe('the packed tarball', () => {
  it(
    'holds the dist/ the current sources compile to',
    async () => {
      const { shipped, built, stale } = await fresh(harness, work, 'fresh');
      expect(built).toContain('index.js');
      expect(shipped, 'dist/ is stale: run `pnpm build`').toEqual(built);
      expect(stale, 'dist/ is stale: run `pnpm build`').toEqual([]);
    },
    SLOW,
  );

  it('names the core as a peer at the workspace core’s version, and no vendor package as one', async () => {
    const installed = JSON.parse(
      await sh('cat', ['node_modules/@galanov-and-co/agent-codex/package.json'], host),
    ) as { peerDependencies: Record<string, string>; dependencies: Record<string, string> };
    expect(installed.peerDependencies).toEqual({
      '@galanov-and-co/agent': `^${core.manifest.version}`,
    });
    expect(installed.dependencies).toEqual(harness.manifest.dependencies);
  });
});

describe('a host of the installed tarballs', () => {
  it(
    'builds an agent with codex() passed in under its name',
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
      expect(String(out['harness'])).toBe(`file://${await installed('agent-codex/dist/index.js')}`);
      expect(String(out['core'])).toContain(await realpath(host));
      expect(out['built']).toEqual({
        id: 'codex',
        build: 'server',
        auth: 'subscription',
        adapter: 'function',
      });
      expect(out['agent']).toEqual(['image', 'run', 'video']);
      expect(out['cells']).toBeGreaterThan(0);
      expect(out['refused']).toEqual({
        kind: 'invalid',
        message:
          'codex must be passed as its package builds it: codex({ auth }) from @galanov-and-co/agent-codex',
      });
    },
    SLOW,
  );

  it(
    'type-checks the harness as createAgent takes it, under moduleResolution nodenext',
    async () => {
      const checked = await typeCheck(host, 'types.ts', TYPES);
      expect(checked.code, checked.stdout).toBe(0);
      expect(checked.stdout).toMatch(/@galanov-and-co\/agent-codex\/dist\/index\.d\.ts$/m);
      expect(checked.stdout).toMatch(/@galanov-and-co\/agent\/dist\/built\.d\.ts$/m);
    },
    SLOW,
  );

  it(
    'fails the type-check on an API key, which Codex does not take',
    async () => {
      const checked = await typeCheck(host, 'keyed.ts', KEYED);
      expect(checked.code).not.toBe(0);
      expect(checked.stdout).toMatch(/^keyed\.ts\(\d+,\d+\): error TS2322: /m);
    },
    SLOW,
  );
});
