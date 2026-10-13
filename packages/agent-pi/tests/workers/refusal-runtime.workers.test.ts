// The edge entry inside `workerd`, with the look at the file system made to fail: `workerd` itself always
// decides, so src/runtime-fs.ts's answer is replaced by its refusal. `createAgent` refuses as the package's own
// error before anything starts, and the Worker's own `fetch` is not called. The case uses nothing of the tests'
// shared outbound service, which is the replayed run's alone (tests/unit/workers-outbound.unit.test.ts).
import * as edge from '@galanov-and-co/agent';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { pi } from '@galanov-and-co/agent-pi';

import type * as runtimeFs from '../../../agent/src/runtime-fs.js';

vi.mock('../../../agent/src/runtime-fs.js', async (original) => {
  const actual = await original<typeof runtimeFs>();
  return {
    ...actual,
    pathsAreUrls: (): never => {
      throw new actual.RuntimeUnknownError('the look is made to fail');
    },
  };
});

describe('the edge build in workerd, where the look does not decide', () => {
  afterEach(() => vi.restoreAllMocks());

  it('createAgent refuses as the package’s own error, and no request leaves the Worker', () => {
    const sent = vi.spyOn(globalThis, 'fetch');

    let thrown: unknown;
    try {
      edge.createAgent({ harnesses: { pi: pi({ auth: { provider: 'fal', apiKey: 'a-key' } }) } });
    } catch (error) {
      thrown = error;
    }
    expect(thrown).toMatchObject({
      name: 'AgentError',
      kind: 'invalid',
      message:
        'the edge build cannot start: it cannot tell how this runtime’s node:fs reads a path',
      cause: { name: 'RuntimeUnknownError' },
    });

    expect(sent).not.toHaveBeenCalled();
  });
});
