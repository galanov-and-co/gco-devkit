// The live cases' captured events (tests/fixtures/pi-events/, saved by the record mode), replayed through the adapter
// on the fake: each watch's attach snapshot and its batches, in order. What the adapter reports is checked against
// the raw events: a turn per `run_end`, with the last model message's text and the ledger's growth.
import type { AgentEvent, SnapshotEvent, UsageState } from '@earendil-works/pi-durable';
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';

import type { HarnessEvent, SessionSpec } from '../../../agent/src/contracts.js';
import { fal } from '../../../agent/src/providers/fal/provider.js';
import { createPiHarness } from '../../src/adapter.server.js';
import { fakePi } from '../fake/pi.js';

const DIR = join(import.meta.dirname, '../fixtures/pi-events');

interface Watched {
  readonly conversation: string;
  readonly snapshot: SnapshotEvent;
  readonly batches: AgentEvent[][];
}
interface Fixture {
  readonly source: string;
  readonly case: string;
  readonly watched: Watched[];
}

const fixtures = readdirSync(DIR)
  .filter((name) => name.endsWith('.json'))
  .map((name) => JSON.parse(readFileSync(join(DIR, name), 'utf8')) as Fixture);

const spec: SessionSpec = {
  model: 'openai/gpt-5-nano',
  access: { kind: 'apiKey', provider: 'fal', apiKey: 'the-key', endpoint: fal.text },
  tooling: 'none',
  builtin: null,
  tools: { specs: [], call: () => Promise.resolve({ ok: true, text: 'ok' }) },
  workspace: false,
  mcp: {},
  keepTranscript: false,
};

type Model = Extract<AgentEvent, { type: 'message_end' }>['entry']['model'];
const textOf = (model: Model): string | undefined => {
  const message = model?.[0];
  if (message?.role !== 'assistant') return undefined;
  return message.content.flatMap((part) => (part.type === 'text' ? [part.text] : [])).join('');
};
const tokens = (usage: UsageState, field: 'input' | 'output'): number =>
  [...Object.values(usage.models), ...Object.values(usage.tools)].reduce(
    (sum, entry) => sum + entry[field],
    0,
  );

/** What the raw events say the session reports: each run's text and token growth, or the failure that ends it. */
function expected(watched: Watched, first: number) {
  const turns: { text: string; input: number; output: number }[] = [];
  let failed = false;
  let text = '';
  let ledger = watched.snapshot.usage;
  let baseline = ledger;
  for (const batch of watched.batches) {
    let ended = false;
    for (const event of batch) {
      if (event.type === 'usage_changed') ledger = event.usage;
      if (event.type === 'message_start' && event.message.role === 'assistant') text = '';
      if (event.type === 'message_end') {
        const said = textOf(event.entry.model);
        if (said !== undefined) text = said;
        const stop = (event.entry.model?.[0] as { stopReason?: string } | undefined)?.stopReason;
        if (stop === 'error' || stop === 'aborted') failed = true;
      }
      if (
        event.type === 'submission' &&
        event.record.status === 'unanswered' &&
        Number(event.record.id) === first
      )
        failed = true;
      if (event.type === 'run_end') ended = true;
    }
    if (!ended) continue;
    if (failed) return { turns, failed };
    turns.push({
      text,
      input: tokens(ledger, 'input') - tokens(baseline, 'input'),
      output: tokens(ledger, 'output') - tokens(baseline, 'output'),
    });
    baseline = ledger;
    text = '';
  }
  return { turns, failed };
}

async function replayed(watched: Watched, first: number): Promise<HarnessEvent[]> {
  const fake = fakePi();
  fake.nextSubmission = first;
  const id = Number(watched.conversation);
  fake.conversation(id).snapshot = watched.snapshot;
  const session = createPiHarness(fake.deps)({ runId: 'r1' }).start(
    { ...spec, resumeId: watched.conversation },
    'the input',
  );
  const events: HarnessEvent[] = [];
  const ended = (async () => {
    for await (const event of session.events) events.push(event);
  })();
  while (fake.conversation(id).submitted.length === 0)
    await new Promise((resolve) => setImmediate(resolve));
  for (const batch of watched.batches) await fake.conversation(id).batch(batch);
  session.kill();
  await ended;
  await session.close();
  return events;
}

/** The id of the watch's first input: the one the replayed start is given. */
const firstInput = (watched: Watched): number | undefined => {
  for (const event of watched.batches.flat())
    if (event.type === 'run_start') return Number(event.inputs[0]);
  return undefined;
};

describe('the live cases’ Pi events through the adapter', () => {
  it('there is a fixture for a one-turn case, a tool case, a failed case and a cut one', () => {
    const names = fixtures.map((fixture) => fixture.case);
    expect(names).toEqual(
      expect.arrayContaining(['input-text', 'tool-args', 'error-auth', 'stop']),
    );
    for (const fixture of fixtures) expect(fixture.source).toBe('live');
  });

  it('the comparison is not empty: a one-turn case holds one turn with text and tokens, a failed case none', () => {
    const of = (name: string) => fixtures.find((fixture) => fixture.case === name)!.watched[0]!;
    const one = expected(of('input-text'), firstInput(of('input-text'))!);
    expect(one.failed).toBe(false);
    expect(one.turns).toHaveLength(1);
    expect(one.turns[0]!.text).not.toBe('');
    expect(one.turns[0]!.input).toBeGreaterThan(0);
    expect(one.turns[0]!.output).toBeGreaterThan(0);
    const refused = expected(of('error-auth'), firstInput(of('error-auth'))!);
    expect(refused).toEqual({ turns: [], failed: true });
  });

  const watches = fixtures.flatMap((fixture) =>
    fixture.watched.map((watched, i) => ({ name: `${fixture.case} #${String(i + 1)}`, watched })),
  );

  it.each(watches)('$name: a turn per run_end, its text and its tokens', async ({ watched }) => {
    const first = firstInput(watched);
    // A watch that saw no run (attached and stopped) reports nothing to compare.
    if (first === undefined) {
      expect(watched.batches.flat().some((event) => event.type === 'run_end')).toBe(false);
      return;
    }
    const want = expected(watched, first);
    const events = await replayed(watched, first);
    const turns = events.filter((event) => event.type === 'turnEnd');
    expect(turns.map((turn) => turn.text)).toEqual(want.turns.map((turn) => turn.text));
    expect(turns.map((turn) => [turn.usage.input + turn.usage.cached, turn.usage.output])).toEqual(
      want.turns.map((turn) => [turn.input, turn.output]),
    );
    // Every streamed delta is part of its turn's text, in order.
    let streamed = '';
    for (const event of events) {
      if (event.type === 'text') streamed += event.delta;
      if (event.type === 'turnEnd') {
        expect(streamed).toBe(event.text);
        streamed = '';
      }
    }
    const last = events.at(-1);
    expect(last?.type).toBe('error');
    if (want.failed && last?.type === 'error') expect(last.error.kind).not.toBe('unknown');
  });
});
