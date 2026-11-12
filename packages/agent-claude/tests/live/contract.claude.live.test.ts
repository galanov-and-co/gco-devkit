// The contract suite on the real Claude CLI (D3), on the machine's subscription login: every text case runs, or is
// refused by design from tests/contract/by-design/claude.ts. The triggers provoke the failures a live call can (D3).
// `AGENT_RECORD=1` (`pnpm test:record`) writes each case's recording.
import { claude } from '../../../agent/src/declarations/claude.js';
import {
  contractSuite,
  type ContractAdapter,
  type Triggers,
} from '../../../agent/tests/contract/suite.js';
import { vendorTracker, type VendorTracker } from '../../../agent/tests/live/processes.js';
import { liveTempDir } from '../../../agent/tests/live/residue.js';
import { createClaudeHarness } from '../../src/adapter.js';
import { byDesign } from '../contract/by-design/claude.js';
import { observedTools } from '../contract/replay/claude.js';
import { recordingQuery, SDK_PACKAGE, SDK_VERSION, VENDOR_COMMAND, outOf } from './claude-query.js';

const recorder = recordingQuery();
let tracker: VendorTracker | undefined;
/**
 * The case's vendor pids, read ahead: a transient kill at output must not wait on `ps`, or the turn ends first. A
 * retry spawns a new CLI, so the read goes on until the case's next harness.
 */
let ahead: number[] = [];
let polling: ReturnType<typeof setInterval> | undefined;

const adapter: ContractAdapter = {
  declaration: claude,
  model: 'haiku',
  effort: 'low',
  auth: 'subscription',
  harness: () => {
    recorder.reset();
    clearInterval(polling);
    ahead = [];
    const current = vendorTracker(VENDOR_COMMAND);
    tracker = current;
    polling = setInterval(() => {
      ahead = current.pids();
    }, 200);
    polling.unref();
    return createClaudeHarness({ query: recorder.query });
  },
  observedTools: (spec) => observedTools(recorder.frames, spec),
  watchOutput: (listener) => recorder.watchOutput(listener),
  vendorPids: () => (ahead.length > 0 ? ahead : (tracker?.pids() ?? [])),
  recorded: () => ({
    vendor: SDK_PACKAGE,
    version: SDK_VERSION,
    recorded: { frames: [...recorder.frames] },
  }),
  // The vendor's frames for the last error: from its last API-error assistant message, or its last result.
  errorFrame: () => {
    const out = outOf(recorder.frames);
    const marks = out.map(
      (m) => (m.type === 'assistant' && m.error !== undefined) || m.type === 'result',
    );
    const from = marks.lastIndexOf(true);
    return from < 0
      ? undefined
      : { vendor: SDK_PACKAGE, version: SDK_VERSION, frames: out.slice(from) };
  },
};

const triggers: Triggers = {
  // No login in an empty config dir (V probes/claude-p12-emptycfg.json), as L21.
  'error-auth': {
    before: () => ({
      env: { CLAUDE_CONFIG_DIR: liveTempDir('agent-live-emptycfg') },
    }),
  },
  'error-invalid': { before: (spec) => ({ spec: { ...spec, model: 'claude-no-such-model-0' } }) },
  // The CLI killed from outside the adapter at the fresh start's first output, the case's `Bash sleep 6` call, as
  // L22; nothing on the retry.
  'retry-transient': {
    during: (ctx) => {
      if (ctx.at === 'output' && ctx.spec.resumeId === undefined)
        process.kill(ctx.vendorPid(), 'SIGKILL');
    },
  },
  // There too, and at each retried start's acknowledgement: the transcript exists then, being a resume (D3).
  'error-transient': {
    during: (ctx) => {
      const fresh = ctx.spec.resumeId === undefined;
      if ((fresh && ctx.at === 'output') || (!fresh && ctx.at === 'acknowledged'))
        process.kill(ctx.vendorPid(), 'SIGKILL');
    },
  },
};

contractSuite(adapter, 'live', { byDesign, triggers });
