// `createAgent({ harnesses })` takes each harness as its own package's factory built it (D17 R2): the core carries no
// adapter, so the one a run starts is the one passed in under the harness's name. The harnesses here are built by
// hand over the fake adapter, as a harness package's factory builds one over its vendor's.
import { existsSync, readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';

import type { BuiltHarness } from '../../src/built.js';
import * as edge from '../../src/edge.js';
import { edgeRegistry } from '../../src/registry.edge.js';
import { serverRegistry } from '../../src/registry.server.js';
import { createAgent } from '../../src/server.js';
import { oneShot } from '../../src/testing/script.js';
import { collect, final } from '../fake/agent.js';
import { fakeClaude, fakeCodex, fakePi, KEY } from '../fake/built.js';

const builtPi = (build: 'server' | 'edge' = 'server') =>
  fakePi(KEY, { build, attempts: [oneShot('hello')] });
const builtClaude = (): BuiltHarness<'claude', 'subscription'> => fakeClaude().harness;

describe('the registries', () => {
  it('carry every declaration and no adapter: a harness comes with its own package', () => {
    for (const registry of [serverRegistry, edgeRegistry]) {
      expect(registry.harnesses.map((d) => d.id)).toEqual(['claude', 'codex', 'pi']);
      expect(registry.adapters).toEqual({});
    }
  });

  it('import no harness and no vendor package', () => {
    for (const file of ['registry.server.ts', 'registry.edge.ts', 'server.ts', 'edge.ts']) {
      const source = readFileSync(new URL(`../../src/${file}`, import.meta.url), 'utf8');
      expect(source, file).not.toMatch(/from '\.\/harnesses\/(?:claude|codex|pi)\//);
      expect(source, file).not.toMatch(/from '@(?:anthropic-ai|openai|earendil-works)\//);
    }
    for (const folder of ['claude', 'codex', 'pi'])
      expect(existsSync(new URL(`../../src/harnesses/${folder}`, import.meta.url)), folder).toBe(
        false,
      );
  });
});

describe('createAgent with harnesses passed in', () => {
  it('runs a turn on the adapter passed in under the harness’s name', async () => {
    const { harness, fake } = builtPi();
    const agent = createAgent({ harnesses: { pi: harness } });
    const events = await collect(
      agent.run({ input: 'the input', model: { harness: 'pi', id: 'a-model' }, tooling: 'none' }),
    );
    expect(final(events)).toMatchObject({ type: 'done', text: 'hello' });
    expect(fake.callsOf('start')).toHaveLength(1);
    expect(fake.callsOf('start')[0]).toMatchObject({ input: 'the input' });
  });

  it('gives each harness the access its auth names', async () => {
    const { harness, fake } = builtPi();
    const agent = createAgent({ harnesses: { pi: harness, claude: builtClaude() } });
    await collect(agent.run({ input: 'x', model: { harness: 'pi', id: 'a-model' } }));
    expect(fake.callsOf('start')[0]?.spec.access).toMatchObject({
      kind: 'apiKey',
      provider: 'fal',
      apiKey: 'a-key',
    });
  });

  it('refuses a harness given as 0.3.0 took it, naming the package that builds it', () => {
    // @ts-expect-error a harness is passed as its package's factory built it, not as its auth alone
    expect(() => createAgent({ harnesses: { pi: { auth: KEY } } })).toThrow(
      'pi must be passed as its package builds it: pi({ auth }) from @galanov-and-co/agent-pi',
    );
    expect(() =>
      // @ts-expect-error the same for a subscription harness
      createAgent({ harnesses: { claude: { auth: 'subscription' } } }),
    ).toThrow(
      'claude must be passed as its package builds it: claude({ auth }) from @galanov-and-co/agent-claude',
    );
  });

  it('refuses a harness passed under another harness’s name', () => {
    const { harness } = builtPi();
    // @ts-expect-error the key names the harness its value was built as
    expect(() => createAgent({ harnesses: { claude: harness } })).toThrow(
      "the harness passed as 'claude' was built as pi",
    );
  });

  it('refuses a harness built for the other build', () => {
    expect(() => createAgent({ harnesses: { pi: builtPi('edge').harness } })).toThrow(
      'pi was built for the edge build, and this is the server build',
    );
  });

  it('still refuses a name that is no harness, an auth the harness does not declare, and no harness', () => {
    const { harness } = builtPi();
    // @ts-expect-error nope is not a declared harness
    expect(() => createAgent({ harnesses: { nope: { ...harness, id: 'nope' } } })).toThrow(
      "unknown harness 'nope': known harnesses are claude, codex, pi",
    );
    expect(() =>
      // @ts-expect-error claude accepts only a subscription
      createAgent({ harnesses: { claude: { ...builtClaude(), auth: KEY } } }),
    ).toThrow('claude does not accept an API key; it accepts: subscription');
    expect(() => createAgent({ harnesses: {} })).toThrow('createAgent needs at least one harness');
    expect(() => createAgent({ harnesses: { pi: undefined } })).toThrow(
      'createAgent needs at least one harness',
    );
  });

  it('takes a subscription harness built on a subscription', () => {
    expect(() => createAgent({ harnesses: { codex: fakeCodex().harness } })).not.toThrow();
  });
});

describe('createAgent in the edge build', () => {
  it('accepts Pi built for the edge with the file system its package brings', () => {
    expect(() => edge.createAgent({ harnesses: { pi: builtPi('edge').harness } })).not.toThrow();
  });

  it('refuses where no harness brings a file system: the edge build has none of its own', () => {
    expect(() =>
      edge.createAgent({ harnesses: { pi: { ...builtPi('edge').harness, files: undefined } } }),
    ).toThrow(
      'the edge build has no file system of its own: pass a harness whose package brings one',
    );
  });

  it('refuses Claude and Codex, naming what each needs', () => {
    expect(() =>
      edge.createAgent({ harnesses: { claude: fakeClaude({ build: 'edge' }).harness } }),
    ).toThrow(
      'claude is not available in the edge build: it needs Node and the Claude Code binary',
    );
    expect(() =>
      edge.createAgent({ harnesses: { codex: fakeCodex({ build: 'edge' }).harness } }),
    ).toThrow('codex is not available in the edge build: it needs Node and the Codex binary');
  });

  it('refuses a harness built for the server', () => {
    expect(() => edge.createAgent({ harnesses: { pi: builtPi('server').harness } })).toThrow(
      'pi was built for the server build, and this is the edge build',
    );
  });
});
