// The fake as a contract adapter (D2, D3): its scripts stand in for recordings, one per case. Test-only.
import type { HarnessDeclaration } from '../../src/contracts.js';
import { FakeHarness } from '../../src/testing/harness.js';
import {
  answer,
  failsBeforeAck,
  oneShot,
  type FakeAttempt,
  type FakeStep,
} from '../../src/testing/script.js';
import type { ContractAdapter } from '../contract/cases/case.js';

/** The top session's `session_create` of children on the contract category, at tooling `none`. */
const create = (...prompts: string[]): FakeStep => ({
  type: 'toolCall',
  name: 'session_create',
  args: { sessions: prompts.map((prompt) => ({ prompt, model: 'contract', tooling: 'none' })) },
});

/** An attempt cut off `transient` after its acknowledgement, at its built-in shell call (D3, D29 S5). */
const cutOff = (): FakeAttempt => ({
  turns: [
    [{ type: 'acknowledged' }, { type: 'builtinToolCall' }, { type: 'error', kind: 'transient' }],
  ],
});

export const fakeScripts: Readonly<Record<string, readonly FakeAttempt[]>> = {
  'tooling-none': [oneShot('ok')],
  'tooling-read': [oneShot('ok')],
  'tooling-all': [oneShot('ok')],
  'tooling-full': [oneShot('ok')],
  'tool-args': [
    { turns: [[{ type: 'toolCall', name: 'record', args: { value: 42 } }, ...answer('done')]] },
  ],
  'output-valid': [{ turns: [answer('{"sum":5}', { output: { sum: 5 } })] }],
  'output-invalid': [{ turns: [answer('{"sum":5}', { output: { sum: 5 } })] }],
  'input-text': [oneShot('PONG')],
  'input-image': [oneShot('red')],
  'ack-before-builtin': [
    { turns: [[{ type: 'builtinToolCall' }, ...answer('@galanov-and-co/agent')]] },
  ],
  'error-limit': [failsBeforeAck('limit')],
  'error-limit-reset': [failsBeforeAck('limit', { resetsAt: '2026-10-03T12:00:00.000Z' })],
  // The cut-off attempt, then its retry on the same session, answered.
  'retry-transient': [cutOff(), oneShot('ok')],
  // The cut-off attempt and its three retries.
  'error-transient': [cutOff(), cutOff(), cutOff(), cutOff()],
  'error-auth': [failsBeforeAck('auth')],
  'error-refusal': [failsBeforeAck('refusal')],
  'error-invalid': [failsBeforeAck('invalid')],
  'subscription-guard': [failsBeforeAck('auth')],
  release: [oneShot('ok')],
  // The top session is mid-turn when the child's report arrives.
  message: [
    {
      messages: [{ accepted: true }],
      turns: [[create('ok'), { type: 'delay', ms: 50 }, ...answer('ok')]],
    },
    oneShot('ok'),
  ],
  'steer-refused': [
    {
      messages: [{ accepted: false }],
      turns: [[create('ok'), { type: 'delay', ms: 50 }, ...answer('waited')], answer('waited')],
    },
    oneShot('ok'),
  ],
  'message-after-end': [oneShot('ok')],
  // The first report wakes the idle top session; the second arrives during the woken turn's `hold` call, which the
  // case's gates pace.
  wake: [
    {
      messages: [{ accepted: true }],
      turns: [
        [create('one', 'two'), ...answer('started')],
        [{ type: 'toolCall', name: 'hold', args: {} }, ...answer('both')],
      ],
    },
    // Each child acknowledges at once, so session_create returns before either works (D29 S1).
    { turns: [[{ type: 'acknowledged' }, ...answer('one')]] },
    { turns: [[{ type: 'acknowledged' }, ...answer('two')]] },
  ],
  continue: [oneShot('ok'), oneShot('KIWI')],
  'continue-undelivered': [
    { turns: [[create('ok'), ...answer('started')]] },
    oneShot('ok'),
    oneShot('ok'),
  ],
  stop: [{ turns: [[{ type: 'text', delta: '1' }, { type: 'hold' }]] }],
  kill: [{ turns: [[{ type: 'text', delta: '1' }, { type: 'hold' }]] }],
  // The gate holds the acknowledgement, so the stop in start()'s tick finds the attempt before it.
  'stop-before-output': [{ gate: 'manual', turns: [answer('never')] }],
};

export function fakeAdapter(
  declaration: HarnessDeclaration,
  extra: Partial<ContractAdapter> = {},
): ContractAdapter {
  return {
    declaration,
    model: 'fake-model',
    auth: 'subscription',
    harness: (name) => {
      const script = fakeScripts[name];
      if (script === undefined)
        return { missing: `no script for ${name} in tests/contract/fake.contract.test.ts` };
      return new FakeHarness({ declaration, attempts: structuredClone([...script]) }).factory;
    },
    // The fake's "vendor" reports the tools its spec gives it: the declared list for the level, and ours.
    observedTools: (spec) => [
      ...(spec.builtin === null ? [] : (declaration.tools[spec.builtin].server ?? [])),
      ...spec.tools.specs.map((tool) => tool.name),
      // The fake runs no MCP client; it reports the echo fixture's one tool for each of the agent's servers.
      ...(spec.tooling === 'full' ? Object.keys(spec.mcp).map((server) => `${server}/ping`) : []),
    ],
    ...extra,
  };
}
