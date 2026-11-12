// The contract suite on the pinned `codex app-server` (D3), on the machine's ChatGPT login: every text case runs, or
// is refused by design from tests/contract/by-design/codex.ts. The triggers provoke the failures a live call can
// (D3). `AGENT_RECORD=1` (`pnpm test:record`) writes each case's recording, one section per app-server spawn.
import { codex } from '../../../agent/src/declarations/codex.js';
import { processSections } from '../../../agent/tests/contract/record.js';
import {
  contractSuite,
  type ContractAdapter,
  type Triggers,
} from '../../../agent/tests/contract/suite.js';
import { liveTempDir } from '../../../agent/tests/live/residue.js';
import { createCodexHarness } from '../../src/adapter.js';
import { byDesign } from '../contract/by-design/codex.js';
import { observedTools } from '../contract/replay/codex.js';
import { CODEX_PACKAGE, CODEX_VERSION, receivedOf, recordingTransport } from './codex-transport.js';

const recorder = recordingTransport();

/** Whether a received frame is a failure: an error answer, a failed turn, or an `error` notification. */
function failed(message: Record<string, unknown>): boolean {
  if (message['error'] !== undefined) return true;
  if (message['method'] === 'error') return true;
  const turn = (message['params'] as { turn?: { status?: string } } | undefined)?.turn;
  return message['method'] === 'turn/completed' && turn?.status === 'failed';
}

const adapter: ContractAdapter = {
  declaration: codex,
  model: 'gpt-5.6-luna',
  effort: 'low',
  auth: 'subscription',
  harness: () => {
    recorder.reset();
    return createCodexHarness({ transport: recorder.transport });
  },
  observedTools: (spec) => observedTools(recorder.frames(), spec),
  watchOutput: (listener) => recorder.watchOutput(listener),
  // The app-servers still running: a retry's killed one has exited, so the retried one is the only one (D29 S5).
  vendorPids: () =>
    recorder.transports.flatMap((transport) =>
      transport.exited || transport.pid === undefined ? [] : [transport.pid],
    ),
  recorded: () => ({
    vendor: CODEX_PACKAGE,
    version: CODEX_VERSION,
    recorded: processSections(recorder.spawns),
  }),
  // The last spawn's frames from its last failure on.
  errorFrame: () => {
    const last = recorder.spawns.at(-1);
    if (last === undefined) return undefined;
    const received = receivedOf(last.frames);
    const from = received.map(failed).lastIndexOf(true);
    return from < 0
      ? undefined
      : { vendor: CODEX_PACKAGE, version: CODEX_VERSION, frames: received.slice(from) };
  },
};

const triggers: Triggers = {
  // No login in an empty `CODEX_HOME`, as L12.
  'error-auth': {
    before: () => ({ env: { CODEX_HOME: liveTempDir('agent-live-codex-home') } }),
  },
  'error-invalid': { before: (spec) => ({ spec: { ...spec, model: 'gpt-no-such-model-0' } }) },
  // The app-server killed from outside the adapter at the fresh start's first output, the case's `sleep 6` command
  // item, as L19; nothing on the retry.
  'retry-transient': {
    during: (ctx) => {
      if (ctx.at === 'output' && ctx.spec.resumeId === undefined)
        process.kill(ctx.vendorPid(), 'SIGKILL');
    },
  },
  // There too, and at each retried start's acknowledgement, as Claude's do (D3, D29 S5).
  'error-transient': {
    during: (ctx) => {
      const fresh = ctx.spec.resumeId === undefined;
      if ((fresh && ctx.at === 'output') || (!fresh && ctx.at === 'acknowledged'))
        process.kill(ctx.vendorPid(), 'SIGKILL');
    },
  },
};

contractSuite(adapter, 'live', { byDesign, triggers });
