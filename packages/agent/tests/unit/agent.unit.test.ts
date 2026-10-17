import { describe, expect, it } from 'vitest';

import { createAgentFrom, type AgentConfig } from '../../src/agent.js';
import { eventLogDir } from '../../src/log.server.js';
import { serverRegistry } from '../../src/registry.server.js';
import { createAgent } from '../../src/server.js';
import { fakeDeclaration } from '../../src/testing/harness.js';
import { oneShot } from '../../src/testing/script.js';
import { builtin, defineTool, type ToolSet } from '../../src/tools/presets.js';
import { collect, exact, fakeSetup, final, hostInternals, types } from '../fake/agent.js';
import { fakeRegistry } from '../fake/registry.js';

const subscription = fakeDeclaration({ id: 'fake-a' });
const keyed = fakeDeclaration({ id: 'fake-k', auth: ['apiKey'], textProtocols: ['openai-chat'] });
const serverOnly = fakeDeclaration({
  id: 'fake-s',
  builds: ['server'],
  needs: 'Node and the fake binary',
});

const registry = fakeRegistry({ harnesses: [subscription, keyed, serverOnly] });
const create = (config: AgentConfig): unknown =>
  createAgentFrom(registry, config as never, hostInternals);

const imageTools: ToolSet = { kind: 'set', name: 'imageTools', tools: [], needs: 'image' };
const echo = defineTool({
  name: 'echo',
  description: 'echo',
  input: { type: 'object' },
  handler: () => 'ok',
});

describe('createAgentFrom on a fake registry', () => {
  it('runs a one-shot to done: one start(spec, input), no turn() before it, one close() after run.stopped', async () => {
    const { agent, fake, timeline } = fakeSetup({ attempts: [oneShot('hello')] });
    const events = await collect(agent.run({ input: 'the input', model: exact() }));
    expect(final(events)).toMatchObject({ type: 'done', text: 'hello' });
    const starts = fake.callsOf('start');
    expect(starts).toHaveLength(1);
    expect(starts[0]).toMatchObject({ type: 'start', input: 'the input' });
    expect(fake.calls[0]?.type).toBe('start');
    expect(fake.callsOf('turn')).toHaveLength(0);
    expect(fake.callsOf('close')).toHaveLength(1);
    expect(timeline.indexOf('fake-a:close#0')).toBeGreaterThan(timeline.indexOf('run.stopped'));
  });
});

describe('createAgent', () => {
  it('is createAgentFrom bound to the server registry', () => {
    const known = serverRegistry.harnesses.map((d: { id: string }) => d.id).join(', ') || 'none';
    expect(known).toBe('claude, codex, pi');
    // @ts-expect-error nope is not a declared harness
    expect(() => createAgent({ harnesses: { nope: { auth: 'subscription' } } })).toThrow(
      `unknown harness 'nope': known harnesses are ${known}`,
    );
  });
});

describe('createAgent checks (RFC §7.1)', () => {
  it('refuses a harness the build lacks', () => {
    const edge = fakeRegistry({ harnesses: [serverOnly], build: 'edge' });
    expect(() =>
      createAgentFrom(edge, { harnesses: { 'fake-s': { auth: 'subscription' } } }, hostInternals),
    ).toThrow('fake-s is not available in the edge build: it needs Node and the fake binary');
  });

  it('refuses an auth method the harness does not declare', () => {
    expect(() =>
      create({ harnesses: { 'fake-a': { auth: { provider: 'test', apiKey: 'k' } } } }),
    ).toThrow('fake-a does not accept an API key; it accepts: subscription');
    expect(() => create({ harnesses: { 'fake-k': { auth: 'subscription' } } } as never)).toThrow(
      'fake-k does not accept a subscription; it accepts: API key',
    );
    expect(() => create({ harnesses: { 'fake-a': { auth: 42 } } } as never)).toThrow(
      "fake-a: auth must be 'subscription' or { provider, apiKey }",
    );
  });

  it('refuses an unknown provider, or one not serving text', () => {
    expect(() =>
      create({ harnesses: { 'fake-k': { auth: { provider: 'x', apiKey: 'k' } } } }),
    ).toThrow("unknown provider 'x': known providers are test, test-media, test-image");
    expect(() =>
      create({ harnesses: { 'fake-k': { auth: { provider: 'test-image', apiKey: 'k' } } } }),
    ).toThrow("provider 'test-image' does not serve text, which fake-k needs; it serves: image");
  });

  it('refuses a provider whose protocol the harness cannot call, and an empty key', () => {
    const other = fakeDeclaration({ id: 'fake-o', auth: ['apiKey'], textProtocols: ['other'] });
    const reg = fakeRegistry({ harnesses: [other] });
    expect(() =>
      createAgentFrom(
        reg,
        {
          harnesses: { 'fake-o': { auth: { provider: 'test', apiKey: 'k' } } },
        },
        hostInternals,
      ),
    ).toThrow("fake-o cannot call provider 'test', which speaks openai-chat; fake-o calls: other");
    expect(() =>
      create({ harnesses: { 'fake-k': { auth: { provider: 'test', apiKey: '' } } } }),
    ).toThrow('fake-k: apiKey must be a non-empty string');
  });

  it('refuses imageTools without a harness on a provider that serves image', () => {
    expect(() =>
      create({ harnesses: { 'fake-a': { auth: 'subscription' } }, tools: [imageTools] }),
    ).toThrow(
      'imageTools need a harness on a provider that serves image, such as fake-k on test-media',
    );
    expect(() =>
      create({
        harnesses: { 'fake-k': { auth: { provider: 'test', apiKey: 'k' } } },
        tools: [imageTools],
      }),
    ).toThrow('imageTools need a harness on a provider that serves image');
    expect(() =>
      create({
        harnesses: { 'fake-k': { auth: { provider: 'test-media', apiKey: 'k' } } },
        tools: [imageTools],
      }),
    ).not.toThrow();
    const noExample = fakeRegistry({ harnesses: [subscription], providers: [] });
    expect(() =>
      createAgentFrom(
        noExample,
        {
          harnesses: { 'fake-a': { auth: 'subscription' } },
          tools: [imageTools],
        },
        hostInternals,
      ),
    ).toThrow(/^imageTools need a harness on a provider that serves image$/);
  });

  it('takes at most one eventLogDir', () => {
    expect(() =>
      create({
        harnesses: { 'fake-a': { auth: 'subscription' } },
        eventLog: [eventLogDir('/a'), eventLogDir('/b')],
      }),
    ).toThrow('eventLog takes at most one eventLogDir');
  });

  it('takes maxSteps as a positive integer or Infinity', () => {
    for (const maxSteps of [0, -1, 1.5, Number.NaN]) {
      expect(() => create({ harnesses: { 'fake-a': { auth: 'subscription' } }, maxSteps })).toThrow(
        'maxSteps must be a positive integer or Infinity',
      );
    }
    for (const maxSteps of [1, 200, Infinity]) {
      expect(() =>
        create({ harnesses: { 'fake-a': { auth: 'subscription' } }, maxSteps }),
      ).not.toThrow();
    }
  });

  it('refuses an unknown harness, no harness, two builtin entries and two tools under one name', () => {
    expect(() => create({ harnesses: { nope: { auth: 'subscription' } } } as never)).toThrow(
      "unknown harness 'nope': known harnesses are fake-a, fake-k, fake-s",
    );
    expect(() => create({ harnesses: {} })).toThrow('createAgent needs at least one harness');
    expect(() =>
      create({
        harnesses: { 'fake-a': { auth: 'subscription' } },
        tools: [builtin('read'), builtin('all')],
      }),
    ).toThrow('tools take at most one builtin entry');
    const other = defineTool({
      name: 'echo',
      description: 'another echo',
      input: { type: 'object' },
      handler: () => 'other',
    });
    expect(() =>
      create({ harnesses: { 'fake-a': { auth: 'subscription' } }, tools: [echo, other] }),
    ).toThrow("tool 'echo' is listed twice");
    // One definition listed twice, as two sets list the job_* tools, is one tool.
    expect(() =>
      create({ harnesses: { 'fake-a': { auth: 'subscription' } }, tools: [echo, echo] }),
    ).not.toThrow();
    expect(() => create({ harnesses: { 'fake-a': undefined } })).toThrow(
      'createAgent needs at least one harness',
    );
  });

  it('streams nothing for a refused run: the refusal throws from run()', async () => {
    const { agent } = fakeSetup({ attempts: [oneShot('x')] });
    expect(() => agent.run({ input: 'x', model: 'nope' })).toThrow(
      "nope has no model for this agent's harnesses",
    );
    const events = await collect(agent.run({ input: 'x', model: exact() }));
    expect(types(events).at(0)).toBe('run.started');
  });
});
