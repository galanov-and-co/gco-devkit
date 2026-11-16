/**
 * The real `composeBuildEnv` and `build-cache` against a Docker that fails mid-file: only
 * `execFile` is replaced, so every docker call the turn makes is seen here.
 */
import { afterEach, describe, expect, it, vi } from 'vitest';

type Callback = (error: Error | null, stdout: string, stderr: string) => void;

type Answer = (args: readonly string[]) => { code: number; out: string };

const hoisted = vi.hoisted(() => {
  const answer: Answer = () => ({ code: 0, out: '' });
  return { calls: [] as string[][], answer };
});

vi.mock('node:child_process', async (original) => ({
  ...(await original<typeof import('node:child_process')>()),
  execFile: (file: string, args: readonly string[], _opts: unknown, callback: Callback) => {
    hoisted.calls.push([file, ...args]);
    const { code, out } = hoisted.answer(args);
    if (code === 0) callback(null, out, '');
    else callback(Object.assign(new Error(out), { code }), '', out);
  },
}));
vi.mock('../../../start-stack/src/compose-bake-workaround.js', () => ({
  readComposeShortVersion: () => '5.6.1',
  bakeWorkaroundEnv: () => ({}),
}));

const { composeBuildEnv, reserveImageFile } = await import('./compose-build-env.js');
const { builderContainer, heldTurn, releaseTurn } = await import('./build-cache.js');

const BUILDER = 'gco-acceptance-aaaaaa-33-1000';
const DF = '1024-blocks Used Available Capacity Mounted on\n/dev/vda1 1 1 52428800 1% /x';

afterEach(() => {
  releaseTurn();
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
  hoisted.calls.length = 0;
});

describe('a docker ps that fails mid-file', () => {
  it('cannot fail a build or stop the builder: the turn holder asks Docker nothing', async () => {
    vi.spyOn(console, 'log').mockImplementation(() => undefined);
    vi.stubEnv('BUILDX_BUILDER', BUILDER);
    let lists = 0;
    hoisted.answer = (args) => {
      if (args[0] === 'ps' && args[1] === '-q') return { code: 0, out: '' };
      if (args[0] === 'ps') return { code: 0, out: lists++ === 0 ? '' : `${builderContainer(BUILDER)}\n` };
      if (args[0] === 'exec') return { code: 0, out: DF };
      return { code: 0, out: '' };
    };
    await reserveImageFile();
    expect(heldTurn()).toBe(BUILDER);
    const turnCalls = hoisted.calls.length;
    // Mid-file, every docker call fails: an API socket restart, a `ps` past its timeout.
    hoisted.answer = () => ({ code: 1, out: 'error during connect' });
    for (let build = 0; build < 20; build++) await composeBuildEnv();
    expect(hoisted.calls).toHaveLength(turnCalls);
    expect(hoisted.calls.some((call) => call[1] === 'buildx' && call[2] === 'stop')).toBe(false);
  });
});
