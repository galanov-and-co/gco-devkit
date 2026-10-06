// The edge entry inside `workerd`, with the look at the file system made to fail: `workerd` itself always
// decides, so src/runtime-fs.ts's answer is replaced by its refusal. `createAgent` refuses as the package's own
// error before anything starts, and the outbound service sees no request.
import { describe, expect, it, vi } from 'vitest';

import type { OutboundLog } from './outbound.js';
import * as edge from '../../src/edge.js';
import type * as runtimeFs from '../../src/runtime-fs.js';

vi.mock('../../src/runtime-fs.js', async (original) => {
  const actual = await original<typeof runtimeFs>();
  return {
    ...actual,
    pathsAreUrls: (): never => {
      throw new actual.RuntimeUnknownError('the look is made to fail');
    },
  };
});

describe('the edge build in workerd, where the look does not decide', () => {
  it('createAgent refuses as the package’s own error, and no request leaves the Worker', async () => {
    const loaded = await fetch('https://replay.test/load', { method: 'POST', body: '[]' });
    expect(await loaded.json()).toEqual({ loaded: 0 });

    let thrown: unknown;
    try {
      edge.createAgent({ harnesses: { pi: { auth: { provider: 'fal', apiKey: 'a-key' } } } });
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

    const log = (await (await fetch('https://replay.test/log')).json()) as OutboundLog;
    expect(log.requests).toEqual([]);
  });
});
