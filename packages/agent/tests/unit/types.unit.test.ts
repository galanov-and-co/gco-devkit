// Type tests, checked by `lint:tsc` on tsconfig.test.json: each `@ts-expect-error` fails the build if its line
// compiles (D28). The runtime assertions keep the file a real test.
import { describe, expect, it } from 'vitest';

import { createAgentFrom } from '../../src/agent.js';
import type { HarnessDeclaration } from '../../src/contracts.js';
import type { LogEvent } from '../../src/events.js';
import { fakeDeclaration } from '../../src/testing/harness.js';
import { hostInternals } from '../fake/agent.js';
import { fakeRegistry } from '../fake/registry.js';

const subscriptionOnly = fakeDeclaration({ id: 'fake-a', auth: ['subscription'] });
const keyOnly = fakeDeclaration({ id: 'fake-k', auth: ['apiKey'], textProtocols: ['openai-chat'] });

describe('types', () => {
  it('rejects an API key on a subscription-only declaration', () => {
    const registry = fakeRegistry({ harnesses: [subscriptionOnly, keyOnly] });
    expect(() =>
      createAgentFrom(
        registry,
        {
          // @ts-expect-error fake-a accepts only a subscription
          harnesses: { 'fake-a': { auth: { provider: 'test', apiKey: 'k' } } },
        },
        hostInternals,
      ),
    ).toThrow('fake-a does not accept an API key; it accepts: subscription');
    expect(() =>
      createAgentFrom(
        registry,
        {
          harnesses: { 'fake-k': { auth: { provider: 'test', apiKey: 'k' } } },
        },
        hostInternals,
      ),
    ).not.toThrow();
  });

  it('requires a model on run()', () => {
    const agent = createAgentFrom(
      fakeRegistry({ harnesses: [subscriptionOnly] }),
      {
        harnesses: { 'fake-a': { auth: 'subscription' } },
      },
      hostInternals,
    );
    // @ts-expect-error model is required
    expect(() => agent.run({ input: 'x' })).toThrow();
  });

  it('rejects an unknown event field', () => {
    const event: LogEvent = {
      seq: 1,
      at: '2026-10-03T00:00:00.000Z',
      runId: 'r1',
      type: 'run.stopped',
      outcome: 'done',
      // @ts-expect-error not a field of run.stopped
      extra: 1,
    };
    expect(event.type).toBe('run.stopped');
  });

  it('rejects a harness declaration missing knownGaps', () => {
    // @ts-expect-error knownGaps is required (D28)
    const missing: HarnessDeclaration = {
      id: 'x',
      builds: ['server'],
      needs: 'Node',
      auth: ['subscription'],
      textProtocols: [],
      toolLevels: [],
      tools: { read: {}, all: {} },
      midTurnInput: false,
      steerRefusal: false,
      structuredOutput: false,
      workspace: false,
      mcp: false,
      env: [],
    };
    expect(missing.id).toBe('x');
  });

  it('has no session.started event and no resume field (D29 S1, S2)', () => {
    // @ts-expect-error session.started left the event table (D29 S1)
    const removed: LogEvent['type'] = 'session.started';
    const declaration: HarnessDeclaration = {
      ...fakeDeclaration({ id: 'x' }),
      // @ts-expect-error resume left HarnessDeclaration (D29 S2)
      resume: true,
    };
    expect(removed).toBe('session.started');
    expect(declaration.id).toBe('x');
  });
});
