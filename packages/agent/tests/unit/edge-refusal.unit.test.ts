// The edge entry on a host whose file system does not show how it reads a path: the look src/runtime-fs.ts makes
// is refused, as under Node's permission model with the root directory unreadable. `createAgent` refuses there, as
// the package's own error and before anything starts, so no run begins and no request leaves.
import { afterEach, describe, expect, it, vi } from 'vitest';

import type * as edgeEntry from '../../src/edge.js';
import { fakePi, KEY } from '../fake/built.js';

// Pi as its package builds it for the edge, over the fake adapter: the refusal comes before any harness is read.
const withPi = { harnesses: { pi: fakePi(KEY, { build: 'edge' }).harness } };

/** src/edge.ts over a `node:fs` whose look at the escaped dot answers as `look` does; its calls are in `calls`. */
async function edgeOver(look: () => never): Promise<{
  edge: typeof edgeEntry;
  calls: string[];
}> {
  const calls: string[] = [];
  vi.resetModules();
  vi.doMock('node:fs', async () => {
    const actual = await vi.importActual<Record<string, unknown>>('node:fs');
    const written = Object.keys(actual).map((name): [string, (path: unknown) => void] => [
      name,
      (path) => void calls.push(`${name} ${String(path)}`),
    ]);
    return {
      ...Object.fromEntries(written),
      constants: actual['constants'],
      lstatSync: (path: string) => {
        calls.push(`lstatSync ${path}`);
        return look();
      },
    };
  });
  return { edge: await import('../../src/edge.js'), calls };
}

afterEach(() => {
  vi.doUnmock('node:fs');
  vi.resetModules();
  vi.unstubAllGlobals();
});

describe('the edge entry where the look at the file system does not decide', () => {
  it('createAgent refuses as the package’s own error, and nothing starts: no request, no file', async () => {
    const requests: unknown[] = [];
    vi.stubGlobal('fetch', (input: unknown) => {
      requests.push(input);
      return Promise.reject(new Error('no request leaves this test'));
    });
    const denied = Object.assign(new Error('Access to this API has been restricted'), {
      code: 'ERR_ACCESS_DENIED',
    });
    const { edge, calls } = await edgeOver(() => {
      throw denied;
    });

    let thrown: unknown;
    try {
      edge.createAgent(withPi);
    } catch (error) {
      thrown = error;
    }
    // Told from any other error without its message: the package's error, of the kind its other refusals of a
    // configuration have, and the cause by its name.
    expect(thrown).toMatchObject({
      name: 'AgentError',
      kind: 'invalid',
      cause: { name: 'RuntimeUnknownError', cause: denied },
    });
    expect((thrown as Error).message).toBe(
      'the edge build cannot start: it cannot tell how this runtime’s node:fs reads a path',
    );
    expect(requests).toEqual([]);
    // The look, and no other call of the file system.
    expect(calls).toEqual(['lstatSync /%2e']);
  });

  it('createAgent accepts where the look decides: a path that is not found is a plain path', async () => {
    const { edge, calls } = await edgeOver(() => {
      throw Object.assign(new Error('ENOENT'), { code: 'ENOENT' });
    });
    expect(() => edge.createAgent(withPi)).not.toThrow();
    expect(calls).toEqual(['lstatSync /%2e', 'lstatSync /%2E']);
  });
});
