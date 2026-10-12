import { describe, expect, it } from 'vitest';

import type { SessionSpec, ToolingLevel } from '../../src/contracts.js';
import { oneShot } from '../../src/testing/script.js';
import { builtin, defineTool, type ToolEntry } from '../../src/tools/presets.js';
import { collect, exact, fakeSetup } from '../fake/agent.js';

const echo = defineTool({
  name: 'echo',
  description: 'echoes',
  input: { type: 'object', properties: { text: { type: 'string' } } },
  handler: () => 'ok',
  maxResultTokens: 10,
});

describe('builtin (RFC §8, D10)', () => {
  it("takes 'read' or 'all' and nothing else", () => {
    expect(builtin('read')).toEqual({ kind: 'builtin', level: 'read' });
    expect(builtin('all')).toEqual({ kind: 'builtin', level: 'all' });
    expect(() => builtin('write' as never)).toThrow("builtin takes 'read' or 'all', not 'write'");
  });
});

describe('defineTool (D13)', () => {
  it('returns the tool as given, JSON Schema in', () => {
    expect(echo).toMatchObject({
      kind: 'tool',
      name: 'echo',
      description: 'echoes',
      maxResultTokens: 10,
    });
  });

  it('refuses a schema keyword TypeBox cannot evaluate, naming the keyword and its path', () => {
    const tool = (input: Record<string, unknown>) => () =>
      defineTool({ name: 't', description: 'd', input, handler: () => '' });
    expect(tool({ type: 'string', nullable: true })).toThrow(
      "tool 't': schema keyword nullable (at #) is not supported",
    );
    expect(
      tool({ type: 'object', properties: { a: { type: 'string', discriminator: 'x' } } }),
    ).toThrow("tool 't': schema keyword discriminator (at #/properties/a) is not supported");
    expect(tool({ type: 'array', items: [{ type: 'string', example: 'x' }] })).toThrow(
      'schema keyword example (at #/items/0) is not supported',
    );
    expect(tool({ anyOf: [{ type: 'string' }, { type: 'number', x_custom: 1 }] })).toThrow(
      'schema keyword x_custom (at #/anyOf/1) is not supported',
    );
    expect(
      tool({
        type: 'object',
        title: 'T',
        description: 'D',
        default: {},
        $defs: { a: { type: 'string' } },
      }),
    ).not.toThrow();
  });

  it('refuses a bad name and a maxResultTokens that is not a positive integer', () => {
    expect(() =>
      defineTool({ name: 'has space', description: 'd', input: {}, handler: () => '' }),
    ).toThrow("tool name 'has space' must be 1-64 letters, digits, '_' or '-'");
    expect(() =>
      defineTool({ name: 'x'.repeat(65), description: 'd', input: {}, handler: () => '' }),
    ).toThrow('must be 1-64 letters');
    for (const maxResultTokens of [0, -1, 1.5]) {
      expect(() =>
        defineTool({ name: 't', description: 'd', input: {}, handler: () => '', maxResultTokens }),
      ).toThrow("tool 't': maxResultTokens must be a positive integer");
    }
  });
});

describe('the tooling matrix (RFC §8): the agent is the ceiling, a level only removes', () => {
  async function specsAt(
    tools: ToolEntry[],
    extra: { workspace?: boolean; mcp?: Record<string, { command: string }> },
  ) {
    const levels: ToolingLevel[] = ['none', 'builtin', 'full'];
    const { agent, fake } = fakeSetup({
      attempts: levels.map(() => oneShot('x')),
      config: { tools, ...extra },
    });
    for (const tooling of levels) await collect(agent.run({ input: 'x', model: exact(), tooling }));
    return fake.callsOf('start').map((call) => (call as { spec: SessionSpec }).spec);
  }
  const row = (spec: SessionSpec) => ({
    tooling: spec.tooling,
    ours: spec.tools.specs.map((t) => t.name),
    builtin: spec.builtin,
    mcp: Object.keys(spec.mcp),
    workspace: spec.workspace,
  });

  it('gives our tools at every level, built-ins from builtin, mcp and workspace only at full', async () => {
    const specs = await specsAt([builtin('all'), echo], {
      workspace: true,
      mcp: { s: { command: 'c' } },
    });
    expect(specs.map(row)).toEqual([
      { tooling: 'none', ours: ['echo'], builtin: null, mcp: [], workspace: false },
      { tooling: 'builtin', ours: ['echo'], builtin: 'all', mcp: [], workspace: false },
      { tooling: 'full', ours: ['echo'], builtin: 'all', mcp: ['s'], workspace: true },
    ]);
  });

  it('adds nothing the agent lacks: no builtin entry gives no built-ins, even at full', async () => {
    const specs = await specsAt([echo], {});
    expect(specs.map(row)).toEqual([
      { tooling: 'none', ours: ['echo'], builtin: null, mcp: [], workspace: false },
      { tooling: 'builtin', ours: ['echo'], builtin: null, mcp: [], workspace: false },
      { tooling: 'full', ours: ['echo'], builtin: null, mcp: [], workspace: false },
    ]);
  });

  it('defaults to full and hands adapters the result cap in characters', async () => {
    const { agent, fake } = fakeSetup({ attempts: [oneShot('x')], config: { tools: [echo] } });
    await collect(agent.run({ input: 'x', model: exact() }));
    const spec = (fake.callsOf('start')[0] as { spec: SessionSpec }).spec;
    expect(spec.tooling).toBe('full');
    expect(spec.tools.specs).toEqual([
      { name: 'echo', description: 'echoes', input: echo.input, maxResultChars: 40 },
    ]);
  });
});
