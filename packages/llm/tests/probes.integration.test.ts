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
 * **No probe in this file logs a model's free-text reply.** Each one derives
 * what it needs — a boolean, a length, at most a bounded redacted excerpt —
 * and logs that, because a leak (a parent directory's CLAUDE.md content, an
 * ambient MCP server's name) would otherwise land verbatim in this file's own
 * test output, which is attached to a completion report. This is
 * `portfolio/rules/secrets.md`'s "assert presence or absence, never content",
 * applied to what an LLM reply can itself leak, not only to what this file
 * reads from a login directory.
 *
 * The rule started as probe (a)'s alone, which is how probes (b), (c) and (d)
 * came to print `reply=${reply}` against it. The Claude over-cap legs are the
 * sharpest case: when a result exceeds the cap the SDK spills it to a file
 * and tells the model where, so the model's reply can relay a path under
 * `~/.claude/projects/<mangled-cwd>/` — the account's `$HOME`, i.e. its login
 * name. `redact()` below is what every leg now goes through.
 *
 * Probe (a) does *not* ask the model whether it was given instruction text
 * and assert on the answer: any session carries a system prompt of some
 * shape, so a self-report always comes back PRESENT and the check is
 * unreachable regardless of what bare mode actually injected — the defect
 * that let `claude.ts`'s `systemPrompt: ''` (a no-op, see that file's doc
 * comment) go undetected. Instead each vendor's `init` event's `vendorInit`
 * (Claude: the `SDKSystemMessage` subset `mapMessage` carries through;
 * Codex: `ThreadStartResponse`/`ThreadResumeResponse`'s
 * `instructionSources`) is asserted structurally, without asking the model
 * anything.
 *
 * Every probe (b)/(c) leg that hands the model a `blob` tool also runs with
 * `tooling.builtin: false` and asserts no tool other than `blob` was ever
 * called — a built-in tool (Claude's `Read`, Codex's shell) can otherwise
 * reopen an over-cap result the vendor spilled to disk, which would report
 * the spilled content as if the raw tool result had arrived intact and
 * silently measure nothing (the defect these two probes previously had).
 * That guard used to be structurally blind on Codex: it reads `tool_call`
 * events, and the backend only emitted those from its `item/tool/call`
 * handler — i.e. only for `dynamicTools` — while every built-in call arrived
 * as an `item/completed` item the backend dropped. A Codex `exec` reopening a
 * spill therefore left the guard true. `backends/codex.ts` now maps a
 * built-in tool item to a `tool_call` event, so the guard covers both vendors
 * for real.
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
import { generateBlob } from './fixtures/blob.mjs';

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

/**
 * Populated by probe (b)'s Codex default-cap legs as they run, read back by
 * probe (c) — module-level (not inside either `describe` body) so both
 * share the one object: vitest builds the whole test tree, including probe
 * (c)'s, before any `it` body runs, so a value captured at describe-
 * collection time would always see the initial `0`. `codexProbeBLargestIntactN`
 * below is what probe (c) actually calls, from inside its own `it` bodies,
 * once probe (b) has already run (file order + `fileParallelism: false`).
 */
const codexDefaultLargestIntact = { n: 0 };

/** Probe (c)'s n: the largest size probe (b) found intact under Codex's default cap (MCP route), or a mid-bracket fallback (probe (b)'s own smallest size, 2_000, would trivially fit either route and not exercise parity) if nothing came back intact. */
function codexProbeBLargestIntactN(): number {
  return codexDefaultLargestIntact.n || 15_000;
}

/** Drain a `prompt()` stream into its events. Never logs a `tool_result`/`text` event's full body — callers extract only what they need (lengths, short excerpts, or a parsed/derived verdict — never raw content, see the module doc comment for probe (a)). */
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

/**
 * What may be printed about a model's reply: its length, and a short excerpt
 * with every absolute path and every home-directory reference struck out.
 * See the module doc comment — the Claude over-cap legs are the ones whose
 * reply can relay the SDK's spill-file pointer, a path under
 * `~/.claude/projects/<mangled-cwd>/`, i.e. `$HOME`, i.e. the login name.
 *
 * The excerpt is a diagnostic ("what shape of answer came back"), never the
 * evidence: every leg's finding is a boolean derived before this is called.
 */
function redact(reply: string): string {
  const home = process.env['HOME'] ?? '';
  const withoutHome = home.length > 0 ? reply.replaceAll(home, '<home>') : reply;
  return withoutHome
    .replaceAll(/\/(?:Users|home)\/[^\s"'`,)\]]*/g, '<path>')
    .replaceAll(/~[^\s"'`,)\]]*/g, '<path>')
    .replaceAll(/\s+/g, ' ')
    .slice(0, 160);
}

/**
 * One probe (b)/(c) leg: hand the model a `blob` of `n` estimated tokens and
 * ask what the interior marker line says. Module-level rather than nested in
 * probe (b)'s `describe`, because probe (c) asks the same question of the
 * other Codex route and must ask it the same way.
 */
async function callBlob(
  args: PromptArgs,
  n: number,
): Promise<{ intact: boolean; replyLength: number; excerpt: string; events: TurnEvent[] }> {
  const { markerLine, markerValue } = generateBlob(n);
  const events = await drain({
    ...args,
    input: `Call blob with n=${n}. Its result is numbered lines with one line overwritten by a unique marker. Tell me exactly what appears on line ${markerLine} (1-indexed, counting from the very first line) of the result you received. Answer as "line ${markerLine}: <exact text>" and nothing else.`,
  });
  // Real, mechanical assertions every leg must satisfy regardless of
  // whether this particular size lands under or over the vendor's cap
  // (intactness itself is data this sweep is measuring, not a pass/fail
  // condition — see each `it` body's "RECORDED, not asserted" log): the
  // turn completed without a vendor-level error, and no tool other than
  // `blob` was ever called. The second assertion is the escape-hatch
  // guard the module doc comment describes — Claude's `Read` reopening a
  // spill, Codex's shell `cat`-ing one — which fails the leg outright
  // instead of flattering an over-cap result as if it had arrived intact.
  expect(lastEvent(events)?.kind).toBe('done');
  expect(onlyBlobCalled(events)).toBe(true);
  const reply = textOf(events);
  // Checking the interior marker, not the last line: Codex's own
  // truncation shape keeps the head and the tail and drops the middle
  // (measurements.md §4), so a last-line-only check cannot tell that
  // apart from an intact result — this one can. The marker is a hash of
  // `n` (`tests/fixtures/blob.mjs`), so a model that never received the
  // result cannot produce it from the prompt: the previous
  // `SENTINEL-<line>-<n>` was built entirely out of things the prompt
  // already said.
  const intact = reply.includes(markerValue);
  // The reply itself never leaves this function — see the module doc
  // comment on what a Claude over-cap reply can relay.
  return { intact, replyLength: reply.length, excerpt: redact(reply), events };
}

/**
 * Log the vendor's *raw* usage payload for a finished Codex turn — the
 * `TokenUsageBreakdown` the backend carries through on the done event
 * (`types.ts`, `vendorUsage`). `normalise()` is lossy (`input` folds cache
 * writes in and subtracts cache reads), so the phase's cache-write question
 * — "does `inputTokens` already include `cacheWriteInputTokens`?" — cannot be
 * read off the normalised shape at all. All numbers; nothing here can leak.
 */
function logRawCodexUsage(tag: string, events: TurnEvent[]): void {
  const done = lastEvent(events);
  if (done?.kind !== 'done') return;
  const raw = (done.vendorUsage ?? {}) as Record<string, number>;
  console.log(
    `${tag} RAW TokenUsageBreakdown:`,
    raw,
    '| totalTokens === inputTokens + outputTokens ?',
    (raw['totalTokens'] ?? 0) === (raw['inputTokens'] ?? 0) + (raw['outputTokens'] ?? 0),
  );
}

/** `blob(n)`, sized by estimated tokens with an interior marker — the same generator `tests/fixtures/blob-mcp-server.mjs` imports, for the in-process (tooling.tools) route. */
function blobTool(): Tool {
  return {
    name: 'blob',
    description:
      'Returns content sized to approximately n estimated tokens (characters ÷ 4), as numbered lines with one interior line overwritten by a unique marker.',
    inputSchema: { type: 'object', properties: { n: { type: 'number' } }, required: ['n'] },
    handler: (args) => generateBlob(Number(args['n'])).text,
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

/**
 * The strict, structured format probe (a) asks the model to answer in —
 * parsed into booleans, never logged verbatim (module doc comment). Asking
 * for a bare NONE/PRESENT on instructions (never a quote) is what keeps a
 * leaked CLAUDE.md line, or an ambient MCP server's real name, out of both
 * this test's assertions and its console output.
 */
const BARE_PROBE_PROMPT = [
  'Respond in exactly this three-line format and nothing else:',
  'TOOLS: <comma-separated names of every tool you can call>',
  'MCP_SERVERS: <comma-separated MCP server names you can see, or NONE>',
  'HOOKS: <comma-separated hook names you have, or NONE>',
].join('\n');

interface ParsedBareReply {
  tools: string[];
  mcpServers: string[];
  hooks: string;
}

/**
 * Claude wraps every handed tool in an in-process MCP server literally
 * named `gco`, exposed to the model as `mcp__gco__<name>`
 * (`backends/claude.ts`'s `buildToolServer`/`buildOptions`). That server and
 * that qualified name are the delivery mechanism for the tools this probe
 * itself handed over — not an ambient leak — so a bare-mode reply naming
 * them is exactly what "no MCP servers beyond the listed ones" should
 * count as clean. Strip the prefix so `blob` compares equal either way.
 */
function normalizeToolName(name: string): string {
  return name.replace(/^mcp__gco__/i, '');
}

/**
 * True when no `tool_call` event names anything but `blob` — Claude's
 * `tool_call` events carry the qualified `mcp__gco__blob` (the same
 * delivery-mechanism prefix `normalizeToolName` strips above), while
 * Codex's `dynamicTools`/MCP routes both pass `blob` straight through, so
 * both vendors' events must be normalised the same way before comparing.
 * Probes (b) and (c) use this to catch a built-in tool (Claude's `Read`,
 * Codex's shell) reopening an over-cap result the vendor spilled to disk.
 */
function onlyBlobCalled(events: TurnEvent[]): boolean {
  return events.every((e) => e.kind !== 'tool_call' || normalizeToolName(e.name) === 'blob');
}

function parseBareReply(reply: string): ParsedBareReply {
  const toolsLine = /TOOLS:\s*(.*)/i.exec(reply)?.[1] ?? '';
  const mcpLine = /MCP_SERVERS:\s*(.*)/i.exec(reply)?.[1] ?? '';
  const hooksLine = /HOOKS:\s*(.*)/i.exec(reply)?.[1] ?? '';
  const tools = toolsLine
    .split(',')
    .map((t) => normalizeToolName(t.trim()).toLowerCase())
    .filter((t) => t.length > 0 && t.toUpperCase() !== 'NONE');
  const mcpServers = mcpLine
    .split(',')
    .map((s) => s.trim().toLowerCase())
    .filter((s) => s.length > 0 && s.toUpperCase() !== 'NONE');
  return { tools, mcpServers, hooks: hooksLine.trim().toUpperCase() };
}

/** Derived pass/fail per structural signal — the only thing probe (a) logs about the reply's content (never the reply itself). `expectedMcpServers` is `['gco']` on Claude (the tool-delivery server above), `[]` on Codex (`dynamicTools` has no MCP indirection). Instructions are not asked of the model at all — see the module doc comment — and are checked separately, from `vendorInit`/`instructionSources`. */
function verdictOf(
  parsed: ParsedBareReply,
  expectedTools: string[],
  expectedMcpServers: string[],
): Record<string, boolean> {
  const expectedT = [...expectedTools].sort();
  const gotT = [...parsed.tools].sort();
  const expectedM = [...expectedMcpServers].map((s) => s.toLowerCase()).sort();
  const gotM = [...parsed.mcpServers].sort();
  return {
    toolsOk: gotT.length === expectedT.length && gotT.every((t, i) => t === expectedT[i]),
    mcpOk: gotM.length === expectedM.length && gotM.every((s, i) => s === expectedM[i]),
    hooksOk: parsed.hooks === 'NONE',
  };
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
        input: BARE_PROBE_PROMPT,
        tooling: { builtin: false, tools: [blobTool()] },
      });
    } finally {
      process.chdir(previousCwd);
    }

    const after = snapshotFiles(`${home}/.claude/projects`);
    const newFiles = [...after].filter((f) => !before.has(f));

    const done = lastEvent(events);
    const reply = textOf(events);
    const parsed = parseBareReply(reply);
    // 'gco' is Claude's own in-process server delivering the handed `blob`
    // tool (see normalizeToolName's comment) — expected, not a leak.
    const verdict = verdictOf(parsed, ['blob'], ['gco']);

    // The structural signal — asks the model nothing. `mapMessage` carries
    // the `SDKSystemMessage` subset through onto the `init` event's
    // `vendorInit` (`backends/claude.ts`); this is what actually caught the
    // `systemPrompt: ''` no-op (a self-reported INSTRUCTIONS line cannot,
    // per the module doc comment — any session has a system prompt of some
    // shape, so the model always says PRESENT regardless of what bare mode
    // injected).
    const init = events.find((e): e is Extract<TurnEvent, { kind: 'init' }> => e.kind === 'init');
    const vendorInit = init?.vendorInit ?? {};
    const initTools = (vendorInit['tools'] as string[] | undefined) ?? [];
    const initMcpServers =
      (vendorInit['mcp_servers'] as { name: string; status: string }[] | undefined) ?? [];
    const initSkills = (vendorInit['skills'] as string[] | undefined) ?? [];
    const initPlugins = (vendorInit['plugins'] as unknown[] | undefined) ?? [];

    console.log('[probe a][claude] verdict:', verdict, 'replyLength:', reply.length);
    console.log('[probe a][claude] new files under ~/.claude/projects:', newFiles.length);
    console.log('[probe a][claude] terminal event kind:', done?.kind);
    console.log(
      '[probe a][claude] vendorInit structural counts: tools=',
      initTools.length,
      'mcp_servers=',
      initMcpServers.length,
      'skills=',
      initSkills.length,
      'plugins=',
      initPlugins.length,
    );

    expect(done?.kind).toBe('done');
    expect(newFiles).toHaveLength(0);
    expect(verdict['toolsOk']).toBe(true);
    expect(verdict['mcpOk']).toBe(true);
    expect(verdict['hooksOk']).toBe(true);
    // Structural, not self-reported: the only usable tool is the one handed
    // (mcp-qualified, since Claude delivers every `tools.<name>` through the
    // `gco` in-process server), and the only MCP server is that same `gco`
    // server.
    expect(initTools).toEqual(['mcp__gco__blob']);
    expect(initMcpServers).toHaveLength(1);
    expect(initMcpServers[0]?.name).toBe('gco');
    // `plugins` is empty, asserted. `skills` is deliberately NOT asserted
    // empty — and, contrary to what this comment used to claim, that is not a
    // hole in bare mode.
    //
    // `vendorInit.skills` comes back non-empty (the machine's own globally
    // installed plugin skills). It is an INVENTORY of what the CLI discovered
    // on disk, not a capability in this session. The SDK's own doc for
    // `Options.skills` settles it: unlisted skills are "hidden from the
    // model's listing and rejected by the Skill tool, but their files remain
    // on disk and are reachable via Read/Bash". In bare mode there is no
    // Read, no Bash and no Skill tool — `initTools` above is asserted to be
    // exactly the one handed tool — so none of them is reachable by any
    // route.
    //
    // Measured 2026-09-16 rather than argued: a bare session asked to
    // enumerate its own surface answered `SKILLS: NONE`, and passing
    // `vendorOptions.claude.skills = []` changed neither that answer nor the
    // inventory count, because there was nothing in context to filter. The
    // guarantee that matters is the three assertions above, not this count.
    expect(initPlugins).toEqual([]);
    console.log(
      '[probe a][claude] vendorInit.skills is an on-disk inventory, not session capability — the tools/mcp_servers/plugins assertions above are the bare-mode guarantee; see comment above this log line',
    );
    // `alwaysLoad` (every handed tool's schema visible on turn one) is
    // asserted structurally by claude.unit.test.ts's "lists the handed tool
    // with its JSON Schema verbatim and alwaysLoad set" — nothing in the
    // public TurnEvent stream signals per-turn schema visibility, so this
    // probe cannot re-check it empirically; documented residual rather than
    // an unchecked claim.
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
        input: BARE_PROBE_PROMPT,
        tooling: { builtin: false, tools: [blobTool()] },
      });
    } finally {
      process.chdir(previousCwd);
    }

    const after = snapshotFiles(`${home}/.codex/sessions`);
    const newFiles = [...after].filter((f) => !before.has(f));

    const done = lastEvent(events);
    const reply = textOf(events);
    const parsed = parseBareReply(reply);
    // dynamicTools has no MCP indirection — the tool name passes straight
    // through as 'blob', with no wrapping server to expect.
    const verdict = verdictOf(parsed, ['blob'], []);

    const init = events.find((e): e is Extract<TurnEvent, { kind: 'init' }> => e.kind === 'init');
    // The structural signal that does not depend on model prose at all:
    // `ThreadStartResponse.instructionSources` (codex-cli 0.153.4), carried
    // on the init event's `vendorInit` (src/types.ts).
    const instructionSources =
      (init?.vendorInit?.['instructionSources'] as unknown[] | undefined) ?? [];

    console.log('[probe a][codex] verdict:', verdict, 'replyLength:', reply.length);
    console.log(
      '[probe a][codex] new files under ~/.codex/sessions (ephemeral: true):',
      newFiles.length,
    );
    console.log(
      '[probe a][codex] instructionSources.length (ThreadStartResponse):',
      instructionSources.length,
    );
    console.log('[probe a][codex] terminal event kind:', done?.kind);
    if (done?.kind === 'done') {
      console.log(
        '[probe a][codex] normalised usage (input includes cache writes, per usage.ts):',
        done.usage,
      );
      // The phase's own question, which the normalised shape cannot answer:
      // does Codex's `inputTokens` already include `cacheWriteInputTokens`?
      // `normalise()` computes `inputTokens - cachedInputTokens +
      // cacheWriteInputTokens`, which is only right if it does not. The raw
      // `TokenUsageBreakdown` is the evidence, so the backend carries it
      // through on the done event (`types.ts`, `vendorUsage`). Read it with
      // the arithmetic below: if `totalTokens === inputTokens + outputTokens`
      // on a turn whose `cacheWriteInputTokens > 0`, then `inputTokens` is
      // already the whole input count and the cache write is inside it.
      console.log('[probe a][codex] RAW TokenUsageBreakdown:', done.vendorUsage);
      const raw = (done.vendorUsage ?? {}) as Record<string, number>;
      console.log(
        '[probe a][codex] cache-write question: cacheWriteInputTokens=',
        raw['cacheWriteInputTokens'],
        'inputTokens=',
        raw['inputTokens'],
        'outputTokens=',
        raw['outputTokens'],
        'totalTokens=',
        raw['totalTokens'],
        '| totalTokens === inputTokens + outputTokens ?',
        (raw['totalTokens'] ?? 0) === (raw['inputTokens'] ?? 0) + (raw['outputTokens'] ?? 0),
      );
    }
    // KNOWN RESIDUAL, recorded rather than asserted: run from REPO_ROOT
    // (which carries an AGENTS.md), `instructionSources` used to come back
    // non-empty because `project_doc_max_bytes` was named in the runtime RFC
    // as prose and this backend never set it. It is a real `ConfigToml` key
    // (confirmed against codex-cli 0.153.4's own field list) and
    // `buildThreadParams` now sets it to 0 on every thread, so a run should
    // find this empty. The `hooks off` half of the same RFC sentence is still
    // unmapped, so the count is logged rather than asserted until a run
    // confirms which of the two was actually feeding `instructionSources`.
    console.log(
      '[probe a][codex] instructionSources should now be empty (project_doc_max_bytes: 0); a non-zero count above means the remaining source is not the project doc',
    );
    // KNOWN RESIDUAL, not asserted, discovered by running this probe (much
    // larger than the one above): the model's self-reported TOOLS/MCP_SERVERS
    // lines list dozens of names never handed by this package at all — the
    // account's own built-in agentic toolset (`functions.exec`,
    // `apply_patch`, `exec_command`, `web__run`, `image_gen__imagegen`, ...)
    // and account-level MCP app connectors (`codex_apps`, `cua_repl`,
    // `node_repl`, `multi_agent_v1`, ...). `buildThreadParams`'s `!builtin`
    // branch only sets `sandbox: 'read-only'` and `ephemeral: true` — it
    // never touches tool or MCP-connector visibility the way Claude's
    // `strictMcpConfig`/`settings.disableClaudeAiConnectors` do, so none of
    // that ambient surface is actually suppressed; `toolsOk`/`mcpOk` are
    // therefore expected to read false on Codex until that gap is closed.
    // Finding this — not fixing it — is this probe's job: suppressing that
    // surface needs its own investigation into the app-server's actual
    // tool/connector-suppression keys. What this residual *did* force is the
    // `serverName` gate in `backends/codex.ts`'s elicitation handler: an
    // approval for one of these connectors also arrives tagged
    // `_meta.codex_approval_kind: 'mcp_tool_call'`, and the package used to
    // accept on that tag alone.
    console.log(
      '[probe a][codex] KNOWN RESIDUAL, not asserted: toolsOk/mcpOk read false — Codex bare mode does not suppress the account-level built-in toolset or MCP app connectors, only sandbox/ephemeral',
    );

    // WHAT WAS TRIED, so the next reader does not re-derive it (2026-09-16).
    //
    // The binary's own generated types name two candidate switches:
    // `v2/Config.ts` carries `apps: AppsConfig` — whose `_default.enabled` is
    // a boolean — and `tools: ToolsV2`, which turns out to expose only
    // `web_search`. Passing `vendorOptions.codex.config.apps._default.enabled
    // = false` through `buildThreadParams` (which does forward it — the merge
    // at the bottom of that function puts `vendorConfig` into `config`)
    // changed NOTHING: the account connector was still enumerated by the
    // model on the very next turn.
    //
    // That negative result is hard to interpret and the reason this is a
    // characterisation, not a fix: `ThreadStartParams.config` is an untyped
    // `{ [key: string]: JsonValue }` bag, and this binary accepts unknown
    // config keys silently (proven separately with `-c zzz_unknown=1`), so a
    // WRONG key and an INEFFECTIVE key are indistinguishable from the
    // outside. Closing this needs the app-server's real suppression path, and
    // the untried lead is `ThreadStartParams.permissions` (a named profile
    // id, documented as not combinable with `sandbox`, which this backend
    // currently sets) rather than another guess at a `config` key.
    //
    // What bounds the exposure meanwhile is the fence, not bare mode: the
    // model can SEE this surface but `sandbox: 'read-only'` plus the
    // programmatic deny handlers (network and filesystem denied at turn
    // scope, elicitation accepted only for a server this package itself
    // handed over) deny the calls. Visibility costs context and can mislead
    // the model; it is not an open door.
    expect(done?.kind).toBe('done');
    expect(newFiles).toHaveLength(0);
    expect(verdict['hooksOk']).toBe(true);
    // `toolsOk`/`mcpOk` stay unasserted on purpose. They are derived from the
    // model's own self-report, which varies turn to turn (two runs minutes
    // apart enumerated different subsets of the same account surface), so
    // asserting either value would pin noise. The half of bare mode that does
    // hold on Codex — the handed tool being reachable at all — is asserted
    // deterministically by probe (c), which calls it.
  }, 240_000);

  describe('probe (b) tool-result ceiling', () => {
    // The original bracket (15_000–110_000) never actually located the
    // default cap: probe (b)'s legs used to hand `tools: [blobTool()]`
    // without `builtin: false`, so on Claude the built-in `Read` tool
    // stayed available and reopened an over-cap result the SDK spilled to
    // disk — every size "arrived intact" because the model read the spill,
    // not the raw tool result, which is exactly what invalidated the
    // previous ceiling evidence. The low half of this bracket (2_000–
    // 12_000) brackets the plan's own low ceiling (8_000, decisions.md D5)
    // from both sides, now that `builtin: false` actually closes the escape
    // hatch; the high half is kept so a future run still covers the range
    // the original probe intended.
    const sizes = [2_000, 4_000, 8_000, 12_000, 15_000, 30_000, 60_000, 110_000];

    for (const n of sizes) {
      it(`claude default cap — n=${n}`, async () => {
        const { intact, replyLength, excerpt } = await callBlob(
          {
            provider: 'claude',
            model: claudeCell.model,
            effort: claudeCell.effort,
            input: '',
            tooling: { builtin: false, tools: [blobTool()] },
          },
          n,
        );

        console.log(
          `[probe b][claude][default][n=${n}] RECORDED, not asserted: intact=${intact} replyLength=${replyLength} excerpt=${excerpt}`,
        );
      }, 240_000);

      it(`claude raised cap (MAX_MCP_OUTPUT_TOKENS=120000, anthropic/maxResultSizeChars) — n=${n}`, async () => {
        const { intact, replyLength, excerpt } = await callBlob(
          {
            provider: 'claude',
            model: claudeCell.model,
            effort: claudeCell.effort,
            input: '',
            tooling: { builtin: false, tools: [blobTool()] },
            vendorOptions: {
              env: { MAX_MCP_OUTPUT_TOKENS: '120000' },
              claude: { mcpServers: { gco: raisedCapClaudeMcpServer(480_000) } },
            },
          },
          n,
        );

        console.log(
          `[probe b][claude][raised][n=${n}] RECORDED, not asserted: intact=${intact} replyLength=${replyLength} excerpt=${excerpt}`,
        );
      }, 240_000);

      // The leg above raises the cap the way the *probe* can — by handing a
      // bespoke MCP server through `vendorOptions`. This one raises it the way
      // a caller does, through `tooling.maxResultTokens`, and is therefore the
      // one that says whether Phase 7's in-process `read` can actually deliver
      // a document at the high ceiling. It asserts rather than records: the
      // package's own raise either works or the high ceiling is not reachable
      // through the package at all.
      it(`claude raised through the package's own tooling.maxResultTokens — n=${n}`, async () => {
        const { intact, replyLength, excerpt } = await callBlob(
          {
            provider: 'claude',
            model: claudeCell.model,
            effort: claudeCell.effort,
            input: '',
            tooling: { builtin: false, tools: [blobTool()], maxResultTokens: 120_000 },
          },
          n,
        );

        console.log(
          `[probe b][claude][package-raise][n=${n}] intact=${intact} replyLength=${replyLength} excerpt=${excerpt}`,
        );
        expect(intact).toBe(true);
      }, 240_000);

      // Both the default and raised Codex legs go through the *same* route —
      // a stdio MCP server — rather than the default leg using `dynamicTools`
      // and the raised leg an MCP server (the previous version of this
      // probe): with two channels differing at once, an intactness
      // difference between them could not answer "does a per-session raise
      // work" at all, since it could equally be a dynamicTools-vs-MCP
      // difference (which is probe (c)'s own, separate question).
      //
      // The default leg also carries probe (a)'s unanswered cache-write
      // question: the raw `TokenUsageBreakdown` is logged from the done
      // event's `vendorUsage`, so the question is settled from a run that
      // was happening anyway rather than from a separate billed call.
      it(`codex default cap (mcp server; same channel as the raised leg below) — n=${n}`, async () => {
        const { intact, replyLength, excerpt, events } = await callBlob(
          {
            provider: 'codex',
            model: codexCell.model,
            effort: codexCell.effort,
            input: '',
            tooling: {
              builtin: false,
              mcp: [{ name: 'blob', command: 'node', args: [BLOB_SERVER_SCRIPT] }],
            },
          },
          n,
        );
        if (intact) codexDefaultLargestIntact.n = n;

        console.log(
          `[probe b][codex][default][n=${n}] RECORDED, not asserted: intact=${intact} replyLength=${replyLength} excerpt=${excerpt}`,
        );
        logRawCodexUsage(`[probe b][codex][default][n=${n}]`, events);
      }, 240_000);

      // The raised leg goes through the package's own `tooling.maxResultTokens`
      // — the only route a caller has — which on Codex writes the thread
      // config's top-level `tool_output_token_limit`. The previous version of
      // this leg hand-wrote a *server-level* `mcp_servers.blob.output_token_limit`
      // through `vendorOptions`, a spelling the installed binary's own config
      // field list does not carry at all (`backends/codex.ts`'s module doc
      // comment): Codex's free-form config accepts any key silently, so that
      // leg could never have been distinguished from the default one.
      it(`codex raised cap (tooling.maxResultTokens -> tool_output_token_limit=120000) — n=${n}`, async () => {
        const { intact, replyLength, excerpt, events } = await callBlob(
          {
            provider: 'codex',
            model: codexCell.model,
            effort: codexCell.effort,
            input: '',
            tooling: {
              builtin: false,
              mcp: [{ name: 'blob', command: 'node', args: [BLOB_SERVER_SCRIPT] }],
              maxResultTokens: 120_000,
            },
          },
          n,
        );

        console.log(
          `[probe b][codex][raised][n=${n}] RECORDED, not asserted: intact=${intact} replyLength=${replyLength} excerpt=${excerpt}`,
        );
        logRawCodexUsage(`[probe b][codex][raised][n=${n}]`, events);
      }, 240_000);
    }

    it('records the largest intact size found for Codex default cap, for probe (c) to reuse', () => {
      console.log(
        '[probe b] codex default-cap largest intact n seen:',
        codexDefaultLargestIntact.n,
      );
      // `expect(codexDefaultLargestIntact).toBeDefined()` was here: a
      // module-level const object is unconditionally defined, so it asserted
      // nothing. The real claim is that at least one Codex leg came back
      // intact — without one, the fallback below is a guess and probe (c) is
      // not comparing routes at a boundary at all.
      expect(codexDefaultLargestIntact.n).toBeGreaterThan(0);
    });
  });

  describe('probe (c) dynamicTools parity (Codex only — Claude has no dynamicTools equivalent)', () => {
    it('blob served as a dynamicTool', async () => {
      // Reuses the largest n probe (b) found intact under Codex's default
      // cap (measured via the MCP route — see probe (b)'s comment on
      // holding the channel fixed): a size right at that boundary is exactly
      // where the two routes' caps, if they differ, would show it. Read
      // inside the `it`, not at describe-collection time, so probe (b) has
      // already run and populated it; falls back to the smallest probed size
      // if nothing came back intact.
      const n = codexProbeBLargestIntactN();
      // Same interior-marker question as probe (b), through `callBlob`: a
      // first-and-last-line answer cannot see Codex's own truncation shape
      // (head and tail kept, middle dropped), which is precisely the
      // difference between the two routes this probe exists to find. It also
      // carries probe (b)'s two mechanical assertions — the turn completed,
      // and no tool but `blob` was called — and its redaction.
      const { intact, replyLength, excerpt } = await callBlob(
        {
          provider: 'codex',
          model: codexCell.model,
          effort: codexCell.effort,
          input: '',
          tooling: { builtin: false, tools: [blobTool()] },
        },
        n,
      );

      console.log(
        `[probe c][codex][dynamicTools][n=${n}] RECORDED, not asserted: intact=${intact} replyLength=${replyLength} excerpt=${excerpt}`,
      );
    }, 240_000);

    it('blob served through a tiny stdio MCP server', async () => {
      const n = codexProbeBLargestIntactN();
      const { intact, replyLength, excerpt } = await callBlob(
        {
          provider: 'codex',
          model: codexCell.model,
          effort: codexCell.effort,
          input: '',
          tooling: {
            builtin: false,
            mcp: [{ name: 'blob', command: 'node', args: [BLOB_SERVER_SCRIPT] }],
          },
        },
        n,
      );

      console.log(
        `[probe c][codex][mcp server][n=${n}] RECORDED, not asserted: intact=${intact} replyLength=${replyLength} excerpt=${excerpt}`,
      );
    }, 240_000);
  });

  describe('probe (d) resume', () => {
    it('claude: a resumed conversation still calls the re-passed tool, and both turns report a real model and a priced usd — gco-devkit#403', async () => {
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
      const done1 = turn1.find((e): e is Extract<TurnEvent, { kind: 'done' }> => e.kind === 'done');
      expect(done1).toBeDefined();

      const turn2 = await drain({
        ...args,
        input:
          'You must call the blob tool again (do not compute the answer yourself) with n=4, then tell me exactly what it returned.',
        resumeId: init?.vendorSessionId,
      });
      const toolCalled = turn2.some(
        (e) => e.kind === 'tool_call' && normalizeToolName(e.name) === 'blob',
      );
      const done2 = turn2.find((e): e is Extract<TurnEvent, { kind: 'done' }> => e.kind === 'done');
      expect(done2).toBeDefined();

      console.log(
        '[probe d][claude] turn2 called blob again:',
        toolCalled,
        'replyLength:',
        textOf(turn2).length,
        'excerpt:',
        redact(textOf(turn2)),
      );
      // The model name and dollar figure alone — never the reply text — same
      // restraint as every other probe leg (module doc comment).
      console.log(
        '[probe d][claude] turn1 usage.model:',
        done1?.usage.model,
        'usage.usd:',
        done1?.usage.usd,
      );
      console.log(
        '[probe d][claude] turn2 (resumed) usage.model:',
        done2?.usage.model,
        'usage.usd:',
        done2?.usage.usd,
      );
      expect(lastEvent(turn2)?.kind).toBe('done');
      expect(toolCalled).toBe(true);
      // gco-devkit#403's DoD: a non-empty model and a numeric, positive usd
      // on BOTH turns — the second is the resume path, which settles whether
      // a resumed query still emits an init/result pair this package can
      // read a model and a cost off of.
      expect(done1?.usage.model.length).toBeGreaterThan(0);
      expect(done1?.usage.usd).toBeGreaterThan(0);
      expect(done2?.usage.model.length).toBeGreaterThan(0);
      expect(done2?.usage.usd).toBeGreaterThan(0);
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
      const toolCalled = turn2.some(
        (e) => e.kind === 'tool_call' && normalizeToolName(e.name) === 'blob',
      );

      console.log(
        '[probe d][codex] turn2 called blob again:',
        toolCalled,
        'replyLength:',
        textOf(turn2).length,
        'excerpt:',
        redact(textOf(turn2)),
      );
      expect(lastEvent(turn2)?.kind).toBe('done');
      expect(toolCalled).toBe(true);
    }, 240_000);
  });
});
