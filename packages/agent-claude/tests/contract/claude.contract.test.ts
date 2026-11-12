// The contract suite on Claude's recordings (D3): the replay double plays each case's recording into the adapter.
// A case on `by-design/claude.ts` replays its docs or probe frame. Beside the suite: each credential variable's
// guard frame ends `auth` before any prompt is sent, and the stored login's passes (D15).
import type { SDKMessage, SDKUserMessage } from '@anthropic-ai/claude-agent-sdk';
import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';

import type { HarnessEvent, SessionSpec } from '../../../agent/src/contracts.js';
import { claude } from '../../../agent/src/declarations/claude.js';
import { RECORDINGS_DIR } from '../../../agent/tests/contract/record.js';
import { contractSuite, type ContractAdapter } from '../../../agent/tests/contract/suite.js';
import { createClaudeHarness } from '../../src/adapter.js';
import type { ClaudeFrame } from '../live/claude-query.js';
import { byDesign } from './by-design/claude.js';
import { framesOf, observedTools, replayQuery, type ReplayQuery } from './replay/claude.js';

/** The recording a case replays: its own, or the frame its by-design entry names. */
const FRAME_OF: Readonly<Record<string, string>> = {
  'subscription-guard': 'guard-anthropic-api-key',
};

/** Cases the core refuses on the declaration alone: no vendor call, so no recording (D3). */
const NO_CALL = new Set(['steer-refused']);

let frames: ClaudeFrame[] = [];
let replay: ReplayQuery | undefined;
/** Every case's double, so the mismatch check reads them all. */
const replays: ReplayQuery[] = [];

const adapter: ContractAdapter = {
  declaration: claude,
  model: 'haiku',
  effort: 'low',
  auth: 'subscription',
  harness: (caseName) => {
    if (NO_CALL.has(caseName)) {
      frames = [];
      replay = replayQuery(frames);
      return createClaudeHarness({ query: replay.query });
    }
    const name = FRAME_OF[caseName] ?? caseName;
    if (!existsSync(join(RECORDINGS_DIR, 'claude', `${name}.json`)))
      return { missing: `tests/contract/recordings/claude/${name}.json` };
    frames = framesOf(name);
    replay = replayQuery(frames);
    replays.push(replay);
    return createClaudeHarness({ query: replay.query });
  },
  observedTools: (spec) => observedTools(frames, spec),
};

contractSuite(adapter, 'replay', { byDesign });

/** The mismatches the doubles recorded: the check below, and its positive control. */
const mismatchesOf = (doubles: readonly ReplayQuery[]) => doubles.flatMap((d) => d.mismatches);

describe('claude replay double', () => {
  it('found no recorded tool result our handlers answer differently, in any case', () => {
    expect(replays.length).toBeGreaterThan(1);
    expect(mismatchesOf(replays)).toEqual([]);
  });

  it('reports a recorded tool result our handler answers differently (positive control)', async () => {
    // tool-args with its recorded result edited: our `record` handler answers "recorded".
    const tampered = framesOf('tool-args').map((frame): ClaudeFrame => {
      if (!('out' in frame) || frame.out.type !== 'user') return frame;
      return JSON.parse(
        JSON.stringify(frame).replaceAll('"text":"recorded"', '"text":"tampered"'),
      ) as ClaudeFrame;
    });
    expect(JSON.stringify(tampered)).toContain('tampered');
    const double = replayQuery(tampered);
    const spec: SessionSpec = {
      model: 'haiku',
      access: { kind: 'subscription' },
      tooling: 'none',
      builtin: null,
      tools: {
        specs: [
          {
            name: 'record',
            description: 'Records a value.',
            input: { type: 'object', properties: { value: { type: 'string' } } },
          },
        ],
        call: () => Promise.resolve({ ok: true, text: 'recorded' }),
      },
      workspace: false,
      mcp: {},
      keepTranscript: true,
    };
    const session = createClaudeHarness({ query: double.query })({ runId: 'r' }).start(spec, 'go');
    for await (const event of session.events) if (event.type === 'turnEnd') break;
    await session.close();
    expect(mismatchesOf([double])).toEqual([
      { tool: 'record', recorded: 'tampered', replayed: 'recorded' },
    ]);
    expect(() => expect(mismatchesOf([double])).toEqual([])).toThrow();
  });
});

describe('the replay double keeps the recording’s order across queries', () => {
  /** Drains `count` messages from each query at once, logging each one's text; the first query is pulled first. */
  async function order(recorded: ClaudeFrame[], counts: readonly number[]): Promise<string[]> {
    const double = replayQuery(recorded);
    const seen: string[] = [];
    const empty: AsyncIterable<SDKUserMessage> = {
      [Symbol.asyncIterator]: () => ({ next: () => new Promise(() => undefined) }),
    };
    const queries = counts.map(() => double.query({ prompt: empty, options: {} }));
    await Promise.all(
      queries.map(async (query, q) => {
        for (let i = 0; i < counts[q]!; i += 1) {
          const next = await query.next();
          seen.push(`${String(q)}:${(next.value as { text: string }).text}`);
        }
        query.close();
      }),
    );
    return seen;
  }
  const out = (q: number, text: string): ClaudeFrame => ({
    q,
    out: { text } as unknown as SDKMessage,
  });

  it('a frame waits for every earlier frame of the other queries', async () => {
    const recorded = [
      { q: 0, start: {} },
      { q: 1, start: {} },
      out(1, 'a'),
      out(0, 'b'),
      out(1, 'c'),
      out(0, 'd'),
    ];
    expect(await order(recorded, [2, 2])).toEqual(['1:a', '0:b', '1:c', '0:d']);
  });

  it('a query that ends frees the frames recorded after its own', async () => {
    const recorded = [
      { q: 0, start: {} },
      { q: 1, start: {} },
      out(0, 'a'),
      out(0, 'never read'),
      out(1, 'b'),
    ];
    expect(await order(recorded, [1, 1])).toEqual(['0:a', '1:b']);
  });
});

describe('the replay double maps minted ids one to one', () => {
  const X1 = '11111111-1111-4111-8111-111111111111';
  const X2 = '22222222-2222-4222-8222-222222222222';
  const Y1 = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
  const Y2 = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';
  /**
   * tool-args with two `record` calls in one message, recorded as answering `recorded[i]`; our handler answers
   * `replayed[i]` in turn. Returns what the double reported.
   */
  const mismatchesFor = async (recorded: [string, string], replayed: [string, string]) => {
    const frames = framesOf('tool-args').map((frame): ClaudeFrame => {
      if (!('out' in frame) || (frame.out.type !== 'assistant' && frame.out.type !== 'user'))
        return frame;
      const message = frame.out.message as {
        content: { type: string; id?: string; tool_use_id?: string }[];
      };
      const [first] = message.content;
      if (first?.type === 'tool_use') {
        message.content = [0, 1].map((i) => ({ ...first, id: `${first.id!}${String(i)}` }));
      } else if (first?.type === 'tool_result') {
        message.content = [0, 1].map((i) => ({
          ...first,
          tool_use_id: `${first.tool_use_id!}${String(i)}`,
          content: [{ type: 'text', text: recorded[i] }],
        }));
      }
      return frame;
    });
    const double = replayQuery(frames);
    let call = 0;
    const spec: SessionSpec = {
      model: 'haiku',
      access: { kind: 'subscription' },
      tooling: 'none',
      builtin: null,
      tools: {
        specs: [
          {
            name: 'record',
            description: 'Records a value.',
            input: { type: 'object', properties: { value: { type: 'string' } } },
          },
        ],
        call: () => Promise.resolve({ ok: true, text: replayed[call++]! }),
      },
      workspace: false,
      mcp: {},
      keepTranscript: true,
    };
    const session = createClaudeHarness({ query: double.query })({ runId: 'r' }).start(spec, 'go');
    for await (const event of session.events) if (event.type === 'turnEnd') break;
    await session.close();
    expect(call).toBe(2);
    return double.mismatches;
  };
  const id = (value: string) => JSON.stringify({ id: value });

  it('two recorded ids replayed as two others match (the control)', async () => {
    expect(await mismatchesFor([id(X1), id(X2)], [id(Y1), id(Y2)])).toEqual([]);
  });

  it('a recorded id replayed as another id later is a mismatch', async () => {
    expect(await mismatchesFor([id(X1), id(X1)], [id(Y1), id(Y2)])).not.toEqual([]);
  });

  it('two recorded ids replayed as one id are a mismatch', async () => {
    expect(await mismatchesFor([id(X1), id(X2)], [id(Y1), id(Y1)])).not.toEqual([]);
  });

  it('a recorded id replayed as itself, then as another id, is a mismatch', async () => {
    expect(await mismatchesFor([id(X1), id(X1)], [id(X1), id(Y1)])).not.toEqual([]);
  });

  it('a replayed id standing for itself, then for another recorded id, is a mismatch', async () => {
    expect(await mismatchesFor([id(X1), id(X2)], [id(X1), id(X1)])).not.toEqual([]);
  });

  it('a recorded id replayed as itself each time matches', async () => {
    expect(await mismatchesFor([id(X1), id(X1)], [id(X1), id(X1)])).toEqual([]);
  });
});

describe('the Claude subscription guard on its probe frames (D15)', () => {
  const spec: SessionSpec = {
    model: 'haiku',
    access: { kind: 'subscription' },
    tooling: 'none',
    builtin: null,
    tools: { specs: [], call: () => Promise.resolve({ ok: true, text: '' }) },
    workspace: false,
    mcp: {},
    keepTranscript: true,
  };
  const run = async (name: string) => {
    const double = replayQuery(framesOf(name));
    const session = createClaudeHarness({ query: double.query })({ runId: 'r' }).start(spec, 'hi');
    const events: HarnessEvent[] = [];
    const reading = (async () => {
      for await (const event of session.events) {
        events.push(event);
        if (event.type === 'error') return;
      }
    })();
    await Promise.race([reading, new Promise((resolve) => setTimeout(resolve, 200))]);
    await session.close();
    await reading;
    return { events, prompts: double.prompts[0]! };
  };

  it.each([
    'guard-anthropic-api-key',
    'guard-anthropic-auth-token',
    'guard-claude-code-oauth-token',
  ])('%s ends auth before any prompt is sent', async (name) => {
    const { events, prompts } = await run(name);
    expect(events).toEqual([
      { type: 'error', error: expect.objectContaining({ kind: 'auth' }) as unknown },
    ]);
    expect(prompts).toEqual([]);
  });

  it('the stored login passes the guard: the first prompt is sent', async () => {
    const { events, prompts } = await run('guard-login');
    expect(events.filter((e) => e.type === 'error')).toEqual([]);
    expect(prompts.map((m) => m.message.content)).toEqual(['hi']);
  });
});

describe('the tools a replayed session reports (D10)', () => {
  const init = (tools: string[]): ClaudeFrame[] => [
    { q: 0, out: { type: 'system', subtype: 'init', tools } as unknown as SDKMessage },
  ];
  const reported = [
    'Read',
    'Skill',
    'mcp__gco__contract_probe',
    'mcp__echo__ping',
    'mcp__claude_ai_Docs__read',
  ];
  const spec = (workspace: boolean): SessionSpec =>
    ({ tooling: 'full', workspace, mcp: { echo: { command: 'node' } } }) as unknown as SessionSpec;

  it('outside the workspace a connector and Skill stay, so the tooling case sees the leak', () => {
    expect(observedTools(init(reported), spec(false))).toEqual([
      'Read',
      'Skill',
      'contract_probe',
      'echo/ping',
      'mcp__claude_ai_Docs__read',
    ]);
  });

  it("at the workspace the inherited ones are dropped and the agent's own server stays", () => {
    expect(observedTools(init(reported), spec(true))).toEqual([
      'Read',
      'contract_probe',
      'echo/ping',
    ]);
  });
});
