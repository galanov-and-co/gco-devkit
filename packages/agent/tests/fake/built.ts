// A harness as its package would have built it, over the fake adapter (test-only): what the core's own tests pass
// `createAgent`, which takes each harness built (src/built.ts). The real factories are the harness packages'.
import { hostInternals } from './agent.js';
import type { BuiltHarness } from '../../src/built.js';
import type { Build } from '../../src/contracts.js';
import { claude } from '../../src/declarations/claude.js';
import { codex } from '../../src/declarations/codex.js';
import { pi } from '../../src/declarations/pi.js';
import { FakeHarness } from '../../src/testing/harness.js';
import type { FakeAttempt } from '../../src/testing/script.js';

export interface Key {
  readonly provider: string;
  readonly apiKey: string;
}

export const KEY = { provider: 'fal', apiKey: 'a-key' } as const;

export interface BuiltFake<Id extends string, Auth> {
  readonly harness: BuiltHarness<Id, Auth>;
  readonly fake: FakeHarness;
}

export interface FakeBuild {
  readonly build?: Build;
  readonly attempts?: readonly FakeAttempt[];
}

/** Pi over the fake adapter, on `auth`; for the edge build, with the file system an edge harness brings. */
export function fakePi<A extends Key = typeof KEY>(
  auth: A = KEY as A,
  { build = 'server', attempts = [] }: FakeBuild = {},
): BuiltFake<'pi', A> {
  const fake = new FakeHarness({ declaration: pi, attempts: [...attempts] });
  return {
    harness: {
      id: 'pi',
      build,
      auth,
      adapter: fake.factory,
      ...(build === 'edge' ? { files: hostInternals.files } : {}),
    },
    fake,
  };
}

/** Claude over the fake adapter, on a subscription. */
export function fakeClaude({ build = 'server', attempts = [] }: FakeBuild = {}): BuiltFake<
  'claude',
  'subscription'
> {
  const fake = new FakeHarness({ declaration: claude, attempts: [...attempts] });
  return { harness: { id: 'claude', build, auth: 'subscription', adapter: fake.factory }, fake };
}

/** Codex over the fake adapter, on a subscription. */
export function fakeCodex({ build = 'server', attempts = [] }: FakeBuild = {}): BuiltFake<
  'codex',
  'subscription'
> {
  const fake = new FakeHarness({ declaration: codex, attempts: [...attempts] });
  return { harness: { id: 'codex', build, auth: 'subscription', adapter: fake.factory }, fake };
}
