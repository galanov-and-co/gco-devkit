// G2: what `@galanov-and-co/agent/testing` builds, in process. tests/integration/testing-export.integration.test.ts
// drives the same export from an installed tarball.
import { describe, expect, it } from 'vitest';

import { routingTable } from '../../src/declarations/routing.js';
import { AgentError as CoreError } from '../../src/errors.js';
import { onEvent } from '../../src/log.js';
import {
  AgentError,
  TEST_KEY,
  createTestAgent,
  finished,
  oneShot,
  testHarness,
  testTable,
} from '../../src/testing.server.js';

describe('createTestAgent', () => {
  it('routes every category of the package’s table, of the same kind, to the fake', () => {
    expect(Object.keys(testTable)).toEqual(Object.keys(routingTable));
    for (const [category, row] of Object.entries(testTable)) {
      expect(row.kind).toBe(routingTable[category as keyof typeof routingTable].kind);
      expect(row.cells).toEqual([
        expect.objectContaining({ harness: 'fake', model: `fake-${category}`, priority: 0 }),
      ]);
    }
  });

  it('runs a text category on the fake harness, which received the run’s input', async () => {
    const { agent, harness } = createTestAgent({ attempts: [oneShot('scripted')] });
    let done: unknown;
    for await (const event of agent.run({ input: 'hi', model: 'implementation' }))
      if (event.type === 'done') done = event.text;
    expect(done).toBe('scripted');
    expect(harness.callsOf('start').map((call) => call.spec.model)).toEqual([
      'fake-implementation',
    ]);
  });

  it('starts an image job on the fake provider, with the declared key, and finds it by id', async () => {
    const { agent, media } = createTestAgent({ media: { poll: [finished()] } });
    const job = await agent.image({ model: 'image-high', input: { prompt: 'p' } });
    expect(job.meta).toMatchObject({ provider: 'fake-media', endpoint: 'fake-image-high' });
    expect((await agent.image.get(job.id).status()).status).toBe('finished');
    expect(media.calls.map((call) => [call.method, call.key])).toEqual([
      ['submit', TEST_KEY],
      ['poll', TEST_KEY],
    ]);
  });

  it('takes an exact model on the harness fake, and the rest of createAgent’s config', async () => {
    const seen: string[] = [];
    const { agent } = createTestAgent({
      attempts: [oneShot('exact')],
      config: { eventLog: [onEvent((event) => void seen.push(event.type))] },
    });
    const run = agent.run({ input: 'hi', model: { harness: testHarness.id, id: 'any-model' } });
    for await (const event of run) void event;
    expect(seen).toContain('run.started');
  });

  it('exports the package’s own error class, so a scripted failure is the core’s', () => {
    expect(AgentError).toBe(CoreError);
  });
});
