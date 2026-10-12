// Two Pi runs in two Durable Objects at once. Every Durable Object a Worker's namespace holds shares one isolate, as
// nightale's `Household` objects do, one agent each: nothing one object's run makes may be touched by the other's.
// Both runs write their note, wait on a held model reply, read the note back and end `done`.
import { env } from 'cloudflare:workers';
import type { DurableObjectNamespace } from 'cloudflare:workers';
import { describe, expect, it } from 'vitest';

import { NOTE, type ScenarioLog } from './script.js';
import type { Start } from './worker.js';

const WAITER = env['WAITER'] as DurableObjectNamespace;
const SCRIPT = 'https://fal-script.test';
const CHAT_HOLD_MS = 3000;

async function control(path: string, body?: object): Promise<ScenarioLog> {
  const response = await fetch(
    `${SCRIPT}${path}`,
    body === undefined ? undefined : { method: 'POST', body: JSON.stringify(body) },
  );
  expect(response.status).toBe(200);
  return (await response.json()) as ScenarioLog;
}

async function start(body: Start): Promise<void> {
  const response = await WAITER.get(WAITER.idFromName(body.scenario)).fetch(
    'https://waiter/start',
    {
      method: 'POST',
      body: JSON.stringify(body),
    },
  );
  expect(response.status).toBe(200);
}

describe('two Durable Objects in one isolate', () => {
  it('runs a Pi run in each at the same time, both ending done', async () => {
    const names = ['twin-a', 'twin-b'];
    for (const name of names) await control('/scenario', { name, chatHoldMs: CHAT_HOLD_MS });
    // No job: each object's work is its run alone, the timer only ends `#work` while the run goes on.
    for (const name of names)
      await start({ scenario: name, heartbeat: true, run: true, sleepMs: 0 });

    const logs = await Promise.all(
      names.map((name) => control(`/until?name=${name}&report=run&ms=30000`)),
    );
    for (const log of logs) {
      const run = log.reports.find((entry) => entry['report'] === 'run');
      expect(run).toMatchObject({ last: { type: 'done', text: 'noted' }, note: NOTE });
      expect(log.requests.filter((request) => request.step === 'chat')).toHaveLength(3);
    }
    // The runs overlapped: each sent its first model request before the other's held reply let its last one go.
    const [a, b] = logs.map((log) => log.requests.filter((request) => request.step === 'chat'));
    expect(b![0]!.at).toBeLessThan(a![2]!.at);
    expect(a![0]!.at).toBeLessThan(b![2]!.at);
  });
});
