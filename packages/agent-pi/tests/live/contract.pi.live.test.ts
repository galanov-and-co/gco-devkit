// The contract suite on the pinned Pi over fal's OpenRouter endpoint (D3), with the owner's fal key and the decoys
// set: every text case runs, or is refused by design from tests/contract/by-design/pi.ts. All four triggers are
// `before` triggers: Pi's transcript holds the turn before the request goes out, so a request that fails at a closed
// port is retried on a transcript that exists (D29 S5). `AGENT_RECORD=1` (`pnpm test:record`) writes each case's
// chat requests with their responses, or the connection failure each met.
import {
  Harness,
  watchEvents,
  type AgentEvent,
  type SnapshotEvent,
} from '@earendil-works/pi-durable';
import { join } from 'node:path';
import { afterEach, beforeEach, expect, it } from 'vitest';

import type { SessionSpec } from '../../../agent/src/contracts.js';
import { pi } from '../../../agent/src/declarations/pi.js';
import { fal } from '../../../agent/src/providers/fal/provider.js';
import { writeProbe } from '../../../agent/tests/contract/record.js';
import { closedPort, observedTools } from '../../../agent/tests/contract/replay/pi-server.js';
import {
  contractSuite,
  live,
  type ContractAdapter,
  type Triggers,
} from '../../../agent/tests/contract/suite.js';
import { falKey } from '../../../agent/tests/live/credentials.js';
import { chatsSince, piRecorder, toFal } from '../../../agent/tests/live/pi-fetch.js';
import { fetched } from '../../../agent/tests/live/setup.js';
import { createPiHarness } from '../../src/adapter.server.js';
import { byDesign } from '../contract/by-design/pi.js';

export const PI_PACKAGE = '@earendil-works/pi-durable';
export const PI_VERSION = '1.0.3';

const recorder = piRecorder();
/** A base URL on a port nothing listens on: a request to it fails with a real `ECONNREFUSED`. */
const refused = `http://127.0.0.1:${String(await closedPort())}/v1`;

/** The spec with its endpoint's base URL replaced. */
function onBaseUrl(spec: SessionSpec, baseUrl: string): SessionSpec {
  if (spec.access.kind !== 'apiKey') return spec;
  return { ...spec, access: { ...spec.access, endpoint: { ...spec.access.endpoint, baseUrl } } };
}

/** One `watchEvents` attachment of a case: the snapshot it started from and every batch it delivered. */
interface Watched {
  readonly conversation: number;
  readonly snapshot: SnapshotEvent;
  readonly batches: AgentEvent[][];
}
let watched: Watched[] = [];
const FIXTURES = join(import.meta.dirname, '../fixtures');

const adapter: ContractAdapter = {
  declaration: pi,
  // The cheapest model fal's endpoint serves that proves the cases.
  model: 'openai/gpt-5-nano',
  effort: 'low',
  auth: { provider: 'fal', apiKey: live ? falKey() : 'no-live-key' },
  providers: [fal],
  harness: () => {
    recorder.reset();
    watched = [];
    return createPiHarness({
      open: (storage, options, context) => Harness.open(storage, options, context),
      fetch: recorder.fetch,
      // Each attachment's snapshot and the batches it delivered: the case's event fixture.
      watch: async (harness, id, context) => {
        const stream = await watchEvents(harness, id, context);
        const entry: Watched = { conversation: Number(id), snapshot: stream.snapshot, batches: [] };
        watched.push(entry);
        return {
          snapshot: stream.snapshot,
          start: (listener) =>
            stream.start((events, at) => {
              entry.batches.push(structuredClone(events) as AgentEvent[]);
              return listener(events, at);
            }),
          stop: () => stream.stop(),
          closed: stream.closed,
        };
      },
    });
  },
  observedTools: () => observedTools(recorder.frames()),
  watchOutput: (listener) => recorder.watchOutput(listener),
  recorded: () => ({
    vendor: PI_PACKAGE,
    version: PI_VERSION,
    recorded: { frames: recorder.frames() },
  }),
  // The last request that got an error status, with its body.
  errorFrame: () => {
    const failed = recorder
      .frames()
      .filter((frame) => 'response' in frame && frame.response.status !== 200)
      .at(-1);
    return failed === undefined
      ? undefined
      : { vendor: PI_PACKAGE, version: PI_VERSION, frames: [failed] };
  },
};

const triggers: Triggers = {
  'error-auth': {
    before: (spec) =>
      spec.access.kind === 'apiKey'
        ? { spec: { ...spec, access: { ...spec.access, apiKey: 'wrong-key-0' } } }
        : {},
  },
  'error-invalid': {
    before: (spec) => ({ spec: { ...spec, model: 'openai/does-not-exist-zz9' } }),
  },
  // The first start's request refused at the connection, after the acknowledgement; the retry reaches fal.
  'retry-transient': {
    before: (spec) => (spec.resumeId === undefined ? { spec: onBaseUrl(spec, refused) } : {}),
  },
  // Every start's.
  'error-transient': { before: (spec) => ({ spec: onBaseUrl(spec, refused) }) },
};

/** The chat requests each case sent to fal, by the case's name, in the order the cases ran. */
const sentToFal: { name: string; requests: number }[] = [];
let from = 0;
beforeEach(() => {
  from = fetched.length;
});
afterEach((test) => {
  sentToFal.push({ name: test.task.name, requests: chatsSince(from).filter(toFal).length });
  // Record mode: a passed case that attached to a conversation leaves its events as a unit fixture.
  if (process.env['AGENT_RECORD'] !== '1' || test.task.result?.state === 'fail') return;
  if (watched.length === 0) return;
  const name = test.task.name.replace(/^pi /, '');
  const written = writeProbe({
    adapter: 'pi-events',
    name,
    dir: FIXTURES,
    probe: { source: 'live', vendor: PI_PACKAGE, version: PI_VERSION, case: name, watched },
    liveKeys: [falKey()],
  });
  watched = [];
  if (!written.written)
    throw new Error(`pi ${name}: events fixture not written: ${written.reason}`);
});

contractSuite(adapter, 'live', { byDesign, triggers });

// `pi stop-before-output` has no pid limb, since Pi has no process: its reading is the logging `fetch`, which
// recorded no request to fal's chat endpoint in that case though it recorded one in a case before it, the positive
// control. So the file runs whole, with no `-t` filter.
it.skipIf(!live)('pi stop-before-output sent no chat request to fal', () => {
  const at = sentToFal.findIndex((entry) => entry.name === 'pi stop-before-output');
  expect(at, 'pi stop-before-output did not run').toBeGreaterThan(0);
  const before = sentToFal.slice(0, at).filter((entry) => entry.requests > 0);
  console.log(
    `pi stop-before-output: ${String(sentToFal[at]!.requests)} chat requests to fal; before it, ${JSON.stringify(before)}`,
  );
  console.log(`pi contract chat requests to fal per case ${JSON.stringify(sentToFal)}`);
  expect(sentToFal[at]!.requests).toBe(0);
  expect(before).not.toEqual([]);
});
