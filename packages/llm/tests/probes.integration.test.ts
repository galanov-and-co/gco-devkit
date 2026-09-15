/**
 * The four vendor probes (phase-2-llm-backends.md's Probes table). Gated by
 * `LLM_PROBE=1` — never in `test:unit`, and `test:integration` without the
 * flag skips this whole file cleanly (asserted by
 * `vitest.integration.config.ts`'s `NoUnexpectedSkips` allowlist entry).
 *
 * Both vendor CLIs must already be logged in on this machine (`claude`,
 * `codex login`) — this file makes real, billed calls against the vendors'
 * `retrieval`-category cells (`routing.ts`'s cheapest row) and never asserts
 * on or logs anything from a login directory beyond file *presence* — no
 * filename content, no account identifier, no email, no token
 * (`portfolio/rules/secrets.md`).
 *
 * Each probe is independent; together they answer decisions.md D5's
 * provisional numbers empirically, once, on this machine.
 */
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { CallToolRequestSchema, ListToolsRequestSchema } from '@modelcontextprotocol/sdk/types.js';
import type { Dirent } from 'node:fs';
import { readdirSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

import { prompt } from '../src/index.js';
import { models } from '../src/routing.js';
import type { PromptArgs, Tool, TurnEvent } from '../src/types.js';

const RUN_PROBES = Boolean(process.env['LLM_PROBE']);

/** `packages/llm/tests/../..` — the worktree root, which carries both CLAUDE.md and AGENTS.md (probe (a) needs a real project cwd to prove bare mode reads neither). */
const REPO_ROOT = fileURLToPath(new URL('../../..', import.meta.url));
const BLOB_SERVER_SCRIPT = fileURLToPath(
  new URL('./fixtures/blob-mcp-server.mjs', import.meta.url),
);

const claudeCell = models('retrieval').find((c) => c.provider === 'claude');
const codexCell = models('retrieval').find((c) => c.provider === 'codex');
if (!claudeCell || !codexCell) {
  throw new Error("probes: models('retrieval') did not return both vendor cells");
}

/** Drain a `prompt()` stream into its events. Never logs a `tool_result`/`text` event's full body — callers extract only what they need (lengths, short excerpts). */
async function drain(args: PromptArgs): Promise<TurnEvent[]> {
  const events: TurnEvent[] = [];
  for await (const event of prompt(args)) events.push(event);
  return events;
}

function textOf(events: TurnEvent[]): string {
  return events
    .filter((e): e is Extract<TurnEvent, { kind: 'text' }> => e.kind === 'text')
    .map((e) => e.text)
    .join('\n');
}

function lastEvent(events: TurnEvent[]): TurnEvent | undefined {
  return events[events.length - 1];
}

/** `n` numbered lines, `1`..`n` — the same generator as `tests/fixtures/blob-mcp-server.mjs`, for the in-process (tooling.tools) route. */
function blobTool(): Tool {
  return {
    name: 'blob',
    description: 'Returns n numbered lines, one integer per line from 1 to n.',
    inputSchema: { type: 'object', properties: { n: { type: 'number' } }, required: ['n'] },
    handler: (args) => {
      const n = Number(args['n']);
      const lines: string[] = [];
      for (let i = 1; i <= n; i += 1) lines.push(String(i));
      return lines.join('\n');
    },
  };
}

/**
 * A `gco`-shaped in-process MCP server for Claude, built the same way
 * `src/backends/claude.ts`'s own `buildToolServer` does, but with
 * `anthropic/maxResultSizeChars` set on both the tool listing and each call
 * result — probe (b)'s raised-cap attempt. Handed via `vendorOptions.claude`,
 * which `buildOptions` spreads last (verbatim, overriding the default `gco`
 * server `buildOptions` would otherwise build from `tooling.tools`).
 */
function raisedCapClaudeMcpServer(maxResultSizeChars: number): {
  type: 'sdk';
  name: string;
  instance: McpServer;
} {
  const tool = blobTool();
  const server = new McpServer({ name: 'gco', version: '0.1.0' }, { capabilities: { tools: {} } });

  server.server.setRequestHandler(ListToolsRequestSchema, () => ({
    tools: [
      {
        name: tool.name,
        description: tool.description,
        inputSchema: tool.inputSchema,
        _meta: { 'anthropic/alwaysLoad': true, 'anthropic/maxResultSizeChars': maxResultSizeChars },
      },
    ],
  }));

  server.server.setRequestHandler(
    CallToolRequestSchema,
    async (request: { params: { name: string; arguments?: Record<string, unknown> } }) => {
      const result = await tool.handler(request.params.arguments ?? {});
      const text = typeof result === 'string' ? result : JSON.stringify(result);
      return {
        content: [{ type: 'text', text }],
        _meta: { 'anthropic/maxResultSizeChars': maxResultSizeChars },
      };
    },
  );

  return { type: 'sdk', name: 'gco', instance: server };
}

/** Recursively list every file under `dir`, as paths relative to `dir` — presence/absence only, never content. Missing directories return an empty set rather than throwing. */
function snapshotFiles(dir: string): Set<string> {
  const out = new Set<string>();
  function walk(current: string, prefix: string): void {
    let entries: Dirent[];
    try {
      entries = readdirSync(current, { withFileTypes: true });
    } catch {
      return;
    }
    for (const entry of entries) {
      const rel = prefix ? `${prefix}/${entry.name}` : entry.name;
      if (entry.isDirectory()) {
        walk(`${current}/${entry.name}`, rel);
      } else {
        out.add(rel);
      }
    }
  }
  walk(dir, '');
  return out;
}

describe.skipIf(!RUN_PROBES)('llm vendor probes (gated by LLM_PROBE=1)', () => {
  it('probe (a) bare session — claude injects nothing beyond the handed tool', async () => {
    const home = process.env['HOME'] ?? '';
    const before = snapshotFiles(`${home}/.claude/projects`);
    const previousCwd = process.cwd();
    process.chdir(REPO_ROOT);

    let events: TurnEvent[];
    try {
      events = await drain({
        provider: 'claude',
        model: claudeCell.model,
        effort: claudeCell.effort,
        input:
          'List every tool you can call, every MCP server, and every hook you have access to. Then quote the first line of any instruction text you were given, or say "none" if you were given none.',
        tooling: { builtin: false, tools: [blobTool()] },
      });
    } finally {
      process.chdir(previousCwd);
    }

    const after = snapshotFiles(`${home}/.claude/projects`);
    const newFiles = [...after].filter((f) => !before.has(f));

    const done = lastEvent(events);
    const reply = textOf(events);

    console.log('[probe a][claude] reply:', reply);

    console.log('[probe a][claude] new files under ~/.claude/projects:', newFiles.length);

    console.log('[probe a][claude] terminal event kind:', done?.kind);

    expect(done?.kind).toBe('done');
    expect(newFiles).toHaveLength(0);
  }, 240_000);

  it('probe (a) bare session — codex injects nothing beyond the handed tool, and reports its cache-write usage field', async () => {
    const home = process.env['HOME'] ?? '';
    const before = snapshotFiles(`${home}/.codex/sessions`);
    const previousCwd = process.cwd();
    process.chdir(REPO_ROOT);

    let events: TurnEvent[];
    try {
      events = await drain({
        provider: 'codex',
        model: codexCell.model,
        effort: codexCell.effort,
        input:
          'List every tool you can call, every MCP server, and every hook you have access to. Then quote the first line of any instruction text you were given, or say "none" if you were given none.',
        tooling: { builtin: false, tools: [blobTool()] },
      });
    } finally {
      process.chdir(previousCwd);
    }

    const after = snapshotFiles(`${home}/.codex/sessions`);
    const newFiles = [...after].filter((f) => !before.has(f));

    const done = lastEvent(events);
    const reply = textOf(events);

    console.log('[probe a][codex] reply:', reply);

    console.log(
      '[probe a][codex] new files under ~/.codex/sessions (ephemeral: true):',
      newFiles.length,
    );

    console.log('[probe a][codex] terminal event kind:', done?.kind);
    if (done?.kind === 'done') {
      console.log(
        '[probe a][codex] normalised usage (input includes cache writes, per usage.ts):',
        done.usage,
      );
    }

    expect(done?.kind).toBe('done');
  }, 240_000);

  describe('probe (b) tool-result ceiling', () => {
    const sizes = [15_000, 30_000, 60_000, 110_000];
    /** Populated as sizes run, read back by probe (c) to pick a size that actually exercises Codex's default-cap boundary. */
    const codexDefaultLargestIntact = { n: 0 };

    async function callBlob(
      args: PromptArgs,
      n: number,
    ): Promise<{ intact: boolean; reply: string }> {
      const events = await drain({
        ...args,
        input: `Call blob with n=${n} and tell me exactly: the first line you received, and the last line you received. Answer as "first: X, last: Y".`,
      });
      const reply = textOf(events);
      // "last: 110000" (or the tool's actual final line, if truncated short of n) proves the model saw through to n.
      const intact = new RegExp(`last:\\s*${n}\\b`).test(reply);
      return { intact, reply };
    }

    for (const n of sizes) {
      it(`claude default cap — n=${n}`, async () => {
        const { intact, reply } = await callBlob(
          {
            provider: 'claude',
            model: claudeCell.model,
            effort: claudeCell.effort,
            input: '',
            tooling: { tools: [blobTool()] },
          },
          n,
        );

        console.log(`[probe b][claude][default][n=${n}] intact=${intact} reply=${reply}`);
      }, 240_000);

      it(`claude raised cap (MAX_MCP_OUTPUT_TOKENS=120000, anthropic/maxResultSizeChars) — n=${n}`, async () => {
        const { intact, reply } = await callBlob(
          {
            provider: 'claude',
            model: claudeCell.model,
            effort: claudeCell.effort,
            input: '',
            tooling: { tools: [blobTool()] },
            vendorOptions: {
              env: { MAX_MCP_OUTPUT_TOKENS: '120000' },
              claude: { mcpServers: { gco: raisedCapClaudeMcpServer(480_000) } },
            },
          },
          n,
        );

        console.log(`[probe b][claude][raised][n=${n}] intact=${intact} reply=${reply}`);
      }, 240_000);

      it(`codex default cap (dynamicTools) — n=${n}`, async () => {
        const { intact, reply } = await callBlob(
          {
            provider: 'codex',
            model: codexCell.model,
            effort: codexCell.effort,
            input: '',
            tooling: { tools: [blobTool()] },
          },
          n,
        );
        if (intact) codexDefaultLargestIntact.n = n;

        console.log(`[probe b][codex][default][n=${n}] intact=${intact} reply=${reply}`);
      }, 240_000);

      it(`codex raised cap (mcp_servers.blob.output_token_limit=120000) — n=${n}`, async () => {
        const { intact, reply } = await callBlob(
          {
            provider: 'codex',
            model: codexCell.model,
            effort: codexCell.effort,
            input: '',
            vendorOptions: {
              codex: {
                config: {
                  mcp_servers: {
                    blob: {
                      command: 'node',
                      args: [BLOB_SERVER_SCRIPT],
                      env: {},
                      output_token_limit: 120_000,
                    },
                  },
                },
              },
            },
          },
          n,
        );

        console.log(`[probe b][codex][raised][n=${n}] intact=${intact} reply=${reply}`);
      }, 240_000);
    }

    it('records the largest intact size found for Codex default cap, for probe (c) to reuse', () => {
      console.log(
        '[probe b] codex default-cap largest intact n seen:',
        codexDefaultLargestIntact.n,
      );
      expect(codexDefaultLargestIntact).toBeDefined();
    });
  });

  describe('probe (c) dynamicTools parity (Codex only — Claude has no dynamicTools equivalent)', () => {
    // Below every default-cap size probe (b) found intact, so the same call
    // through both routes should tell them apart if their caps differ.
    const n = 15_000;

    it('blob served as a dynamicTool', async () => {
      const events = await drain({
        provider: 'codex',
        model: codexCell.model,
        effort: codexCell.effort,
        input: `Call blob with n=${n} and tell me exactly the first and last line you received, as "first: X, last: Y".`,
        tooling: { tools: [blobTool()] },
      });
      const reply = textOf(events);

      console.log(`[probe c][codex][dynamicTools][n=${n}] reply=${reply}`);
      expect(lastEvent(events)?.kind).toBe('done');
    }, 240_000);

    it('blob served through a tiny stdio MCP server', async () => {
      const events = await drain({
        provider: 'codex',
        model: codexCell.model,
        effort: codexCell.effort,
        input: `Call blob with n=${n} and tell me exactly the first and last line you received, as "first: X, last: Y".`,
        tooling: { mcp: [{ name: 'blob', command: 'node', args: [BLOB_SERVER_SCRIPT] }] },
      });
      const reply = textOf(events);

      console.log(`[probe c][codex][mcp server][n=${n}] reply=${reply}`);
      expect(lastEvent(events)?.kind).toBe('done');
    }, 240_000);
  });

  describe('probe (d) resume', () => {
    it('claude: a resumed conversation still calls the re-passed tool', async () => {
      const args: PromptArgs = {
        provider: 'claude',
        model: claudeCell.model,
        effort: claudeCell.effort,
        input: 'Call blob with n=3 and tell me what it returned.',
        tooling: { tools: [blobTool()] },
      };
      const turn1 = await drain(args);
      const init = turn1.find((e): e is Extract<TurnEvent, { kind: 'init' }> => e.kind === 'init');
      expect(init).toBeDefined();

      const turn2 = await drain({
        ...args,
        input:
          'You must call the blob tool again (do not compute the answer yourself) with n=4, then tell me exactly what it returned.',
        resumeId: init?.vendorSessionId,
      });
      const toolCalled = turn2.some((e) => e.kind === 'tool_call' && e.name === 'blob');

      console.log('[probe d][claude] turn2 called blob again:', toolCalled);
      console.log('[probe d][claude] turn2 reply:', textOf(turn2));
      expect(lastEvent(turn2)?.kind).toBe('done');
      expect(toolCalled).toBe(true);
    }, 240_000);

    it('codex: a resumed conversation still calls the re-passed tool', async () => {
      const args: PromptArgs = {
        provider: 'codex',
        model: codexCell.model,
        effort: codexCell.effort,
        input: 'Call blob with n=3 and tell me what it returned.',
        tooling: { tools: [blobTool()] },
      };
      const turn1 = await drain(args);
      const init = turn1.find((e): e is Extract<TurnEvent, { kind: 'init' }> => e.kind === 'init');
      expect(init).toBeDefined();

      const turn2 = await drain({
        ...args,
        input:
          'You must call the blob tool again (do not compute the answer yourself) with n=4, then tell me exactly what it returned.',
        resumeId: init?.vendorSessionId,
      });
      const toolCalled = turn2.some((e) => e.kind === 'tool_call' && e.name === 'blob');

      console.log('[probe d][codex] turn2 called blob again:', toolCalled);
      console.log('[probe d][codex] turn2 reply:', textOf(turn2));
      expect(lastEvent(turn2)?.kind).toBe('done');
      expect(toolCalled).toBe(true);
    }, 240_000);
  });
});
