// The tools Codex sends the model at each effective level (phase-4-codex.md step 13, D10, D11): the pinned binary,
// driven over `transport.ts` with `config.ts`'s thread and turn params, on a temp `CODEX_HOME` whose `config.toml`
// points at a local Responses server that records each request body. No login is needed, and nothing reaches the
// network: the app-server starts with its plugin sync refused (D29), and the model is the local server.
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import type { SessionSpec } from '../../../agent/src/contracts.js';
import { codex } from '../../../agent/src/declarations/codex.js';
import {
  execCall,
  startMockResponses,
  type MockResponses,
} from '../../../agent/tests/fixtures/mock-responses.js';
import {
  alive,
  descendants,
  stillRunning,
  untilExited,
  type ProcessEntry,
} from '../../../agent/tests/live/processes.js';
import { startParams, turnParams } from '../../src/config.js';
import { RpcFailure, stdioTransport } from '../../src/transport.js';
import { PACKAGE_VERSION } from '../package-version.js';

const ECHO_FIXTURE = resolve(import.meta.dirname, '../../../agent/tests/fixtures/mcp-echo.mjs');
const LOGGER_FIXTURE = resolve(import.meta.dirname, '../fixtures/mcp-resource-log.mjs');
const scratch = realpathSync(mkdtempSync(join(tmpdir(), 'agent-codex-mock-')));
const home = join(scratch, 'home');
/**
 * The app-servers' `HOME`, whose `.zshrc` leaves a mark when sourced: Codex's shell snapshot, refused now (D29),
 * sourced it from a `zsh -lc` per thread, and the shell it left could outlive the app-server.
 */
const userHome = join(scratch, 'user');
const rcSourced = join(scratch, 'zshrc-sourced');
const realHome = process.env['HOME'];
let mock: MockResponses;
/** Every `CODEX_HOME` the file made: `home`, and one per case that adds to its `config.toml`. */
const homes: string[] = [home];

/** The `config.toml` lines that point Codex at the mock provider. */
const providerLines = (): string[] => [
  'model_provider = "mock"',
  '[model_providers.mock]',
  'name = "mock"',
  `base_url = "${mock.baseUrl}"`,
  'wire_api = "responses"',
  'request_max_retries = 0',
  'stream_max_retries = 0',
];

/** A fresh `CODEX_HOME` on the mock provider whose `config.toml` also holds `extra`: a user's own settings. */
function codexHome(extra: readonly string[]): string {
  const dir = realpathSync(mkdtempSync(join(scratch, 'home-')));
  homes.push(dir);
  writeFileSync(join(dir, 'config.toml'), [...providerLines(), ...extra, ''].join('\n'));
  return dir;
}

beforeAll(async () => {
  mock = await startMockResponses();
  mkdirSync(home);
  mkdirSync(userHome);
  writeFileSync(join(userHome, '.zshrc'), `print -r -- sourced >> '${rcSourced}'\n`);
  process.env['HOME'] = userHome;
  writeFileSync(join(home, 'config.toml'), [...providerLines(), ''].join('\n'));
});

/**
 * What each app-server spawned, listed as it closes. The plugin sync's `git ls-remote` and clone, refused now (D29),
 * outlived the app-server and went on writing under `CODEX_HOME`: removing `home` before they ended raced them.
 */
const spawned = new Map<number, ProcessEntry>();
/** What a closed thread left running once its app-server had exited. */
const lingered: string[] = [];

/** The curated-plugin clone, its marker and its lock, as the plugin sync writes them under each `CODEX_HOME/.tmp`. */
function pluginSync(): string[] {
  return homes.flatMap((dir) => {
    const tmp = join(dir, '.tmp');
    return existsSync(tmp)
      ? readdirSync(tmp)
          .filter((name) => name.startsWith('plugins'))
          .map((name) => join(tmp, name))
      : [];
  });
}

afterAll(async () => {
  process.env['HOME'] = realHome;
  await mock.close();
  expect(lingered).toEqual([]);
  expect(pluginSync()).toEqual([]);
  expect(existsSync(rcSourced)).toBe(false);
  // A belt only: every recorded child has exited by now.
  const late = await untilExited([...spawned.values()], 20_000);
  if (late.length > 0)
    console.log(`killed after 20 s: ${late.map((entry) => entry.command).join('; ')}`);
  expect([...spawned.values()].filter((entry) => alive(entry.pid))).toEqual([]);
  rmSync(scratch, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
}, 30_000);

const ours = {
  name: 'lookup',
  description: 'Looks a word up.',
  input: { type: 'object', properties: { word: { type: 'string' } }, required: ['word'] },
};

function spec(over: Partial<SessionSpec>): SessionSpec {
  return {
    model: 'gpt-5.6-luna',
    effort: 'low',
    access: { kind: 'subscription' },
    tooling: 'none',
    builtin: null,
    tools: { specs: [ours], call: () => Promise.resolve({ ok: true, text: '' }) },
    workspace: false,
    mcp: {},
    keepTranscript: true,
    ...over,
  };
}

interface Thread {
  /** The request bodies the turn sent the model, in order. */
  readonly bodies: Record<string, unknown>[];
  readonly close: () => Promise<void>;
}

interface ThreadOptions {
  readonly cwd?: string;
  /** The app-server's `CODEX_HOME`; `home` by default. */
  readonly home?: string;
  /** The servers `config/read` would report for the cwd, which the thread config disables below full (D11). */
  readonly inherited?: readonly string[];
}

/** One thread with one turn on the pinned binary, run to `turn/completed`; the caller closes it. */
async function thread(session: SessionSpec, options: ThreadOptions = {}): Promise<Thread> {
  const transport = stdioTransport()({ childEnv: { CODEX_HOME: options.home ?? home } });
  transport.onRequest(() => Promise.reject(new RpcFailure(-32601, 'not answered in this test')));
  const ready = new Set<string>();
  let completed: (params: unknown) => void = () => undefined;
  const turnDone = new Promise<unknown>((resolve) => (completed = resolve));
  let serversSettled: () => void = () => undefined;
  const settled = new Promise<void>((resolve) => (serversSettled = resolve));
  const wanted = Object.keys(session.mcp);
  if (session.tooling !== 'full' || wanted.length === 0) serversSettled();
  transport.onNotification((method, params) => {
    if (method === 'turn/completed') completed(params);
    const status = params as { name?: string; status?: string };
    if (method === 'mcpServer/startupStatus/updated' && status.status === 'ready') {
      ready.add(status.name ?? '');
      if (wanted.every((name) => ready.has(name))) serversSettled();
    }
  });
  const exited = new Promise((resolve) => transport.onExit(resolve));
  const close = async () => {
    // Listed while the app-server is alive, so each child is still its descendant.
    const pid = transport.pid;
    const listed = pid === undefined ? [] : descendants(pid);
    transport.endInput();
    await exited;
    // A listed child still running keeps its own children as descendants after the app-server exits. Each is matched
    // on its pid, command and start time, so a recycled pid's process is neither walked nor counted.
    const mine = new Map(listed.map((entry) => [entry.pid, entry]));
    for (const entry of stillRunning(listed))
      for (const child of descendants(entry.pid)) mine.set(child.pid, child);
    for (const entry of mine.values()) spawned.set(entry.pid, entry);
    lingered.push(...stillRunning([...mine.values()]).map((entry) => entry.command));
  };
  await transport.request('initialize', {
    clientInfo: { name: '@galanov-and-co/agent', title: null, version: PACKAGE_VERSION },
    capabilities: { experimentalApi: true, requestAttestation: false },
  });
  transport.notify('initialized');
  const started = (await transport.request(
    'thread/start',
    startParams(session, { inherited: options.inherited ?? [], cwd: options.cwd ?? scratch }),
  )) as { thread: { id: string } };
  // The agent's own servers are up before the turn, so their tools could be offered.
  await settled;
  const before = mock.bodies.length;
  await transport.request('turn/start', {
    threadId: started.thread.id,
    input: [{ type: 'text', text: 'Reply ok.', text_elements: [] }],
    ...turnParams(session),
  });
  const turn = (await turnDone) as { turn: { status: string; error: unknown } };
  expect(turn.turn.status, JSON.stringify(turn.turn.error)).toBe('completed');
  return { bodies: mock.bodies.slice(before), close };
}

/** The first request body of one turn. */
async function bodyFor(session: SessionSpec, cwd?: string): Promise<Record<string, unknown>> {
  const run = await thread(session, cwd === undefined ? {} : { cwd });
  await run.close();
  return run.bodies[0]!;
}

interface Tool {
  readonly type?: string;
  readonly name?: string;
  readonly description?: string;
  readonly tools?: readonly Tool[];
}

/** The tools the request offers: its `tools`, and its `additional_tools` input item's namespaces, flattened. */
function offered(body: Record<string, unknown>): Tool[] {
  const items = (body['input'] ?? []) as { type?: string; tools?: Tool[] }[];
  const additional = items
    .filter((item) => item.type === 'additional_tools')
    .flatMap((item) => item.tools ?? []);
  return [...((body['tools'] ?? []) as Tool[]), ...additional].flatMap((tool) =>
    tool.type === 'namespace' ? (tool.tools ?? []) : [tool],
  );
}

const topNames = (body: Record<string, unknown>): string[] =>
  offered(body)
    .map((tool) => tool.name ?? tool.type ?? '?')
    .sort();

/** The tools nested in `exec`, as its description declares them: one `### \`name\`` section each. */
function nestedNames(body: Record<string, unknown>): string[] {
  const exec = offered(body).find((tool) => tool.name === 'exec');
  return [...(exec?.description ?? '').matchAll(/^### `([^`]+)`$/gm)].map((m) => m[1]!).sort();
}

const echo = { command: process.execPath, args: [ECHO_FIXTURE] };
const builtins = [...codex.tools.all.server].sort();
const mcpResources = ['list_mcp_resource_templates', 'list_mcp_resources', 'read_mcp_resource'];

describe('the tools Codex sends the model per effective level (D10)', () => {
  /** The tools nested in `exec` at each level: our tool, the level's built-ins, and the residue of Codex 0.169.0. */
  const level = async (session: SessionSpec, nested: readonly string[]): Promise<void> => {
    const body = await bodyFor(session);
    expect(topNames(body)).toEqual(['exec', 'wait']);
    expect(nestedNames(body)).toEqual([...nested].sort());
  };

  // Codex 0.169.0 has no tool or feature switch for two kinds of tool, so they are accepted residue, inert by design: `apply_patch`
  // on a thread with no environment, and the MCP resource tools at every level (the next describe proves both inert).
  // `view_image` is off where no built-in is given, so it is not among them.
  it.each([
    ['none', spec({}), ['apply_patch', ...mcpResources, ours.name]],
    [
      'full with no builtin entry',
      spec({ tooling: 'full', mcp: { echo } }),
      ['apply_patch', ...mcpResources, ours.name],
    ],
    [
      'read',
      spec({ tooling: 'builtin', builtin: 'read' }),
      [...builtins, ...mcpResources, ours.name],
    ],
    [
      'all',
      spec({ tooling: 'builtin', builtin: 'all' }),
      [...builtins, ...mcpResources, ours.name],
    ],
    [
      'full',
      spec({ tooling: 'full', builtin: 'all', mcp: { echo } }),
      [...builtins, ...mcpResources, ours.name],
    ],
  ] as const)(
    '%s: exec and wait, exec nesting the level’s tools',
    async (_level, session, nested) => {
      await level(session, nested);
    },
    60_000,
  );

  it('the read and all declarations list exactly the vendor tools those levels nest', () => {
    expect([...codex.tools.read.server].sort()).toEqual(builtins);
    expect(builtins).toEqual(['apply_patch', 'exec_command', 'view_image', 'write_stdin']);
  });

  it('an MCP server’s tools are deferred: exec’s description omits them and names ALL_TOOLS', async () => {
    const body = await bodyFor(spec({ tooling: 'full', builtin: 'all', mcp: { echo } }));
    const exec = offered(body).find((tool) => tool.name === 'exec')!;
    expect(exec.description).not.toContain('ping');
    expect(exec.description).toContain('`ALL_TOOLS`');
  }, 60_000);
});

/** What the model's call `callId` returned, as the turn's last request body carries it back. */
function callOutput(bodies: readonly Record<string, unknown>[], callId: string): string {
  const input = (bodies.at(-1)?.['input'] ?? []) as {
    type?: string;
    call_id?: string;
    output?: unknown;
  }[];
  const item = input.find(
    (entry) => entry.type === 'custom_tool_call_output' && entry.call_id === callId,
  );
  if (item === undefined) return `no output for ${callId} in the turn's last request`;
  if (typeof item.output === 'string') return item.output;
  const parts = Array.isArray(item.output) ? (item.output as { text?: string }[]) : [];
  return parts.map((part) => part.text ?? '').join('\n');
}

/** The JSON an `exec` script's `text()` returned, after the header Codex puts before it. */
function scriptResult(output: string): unknown {
  const start = output.indexOf('{');
  return start === -1 ? output : (JSON.parse(output.slice(start)) as unknown);
}

/** `exec` code that calls each `[label, call]` in turn and returns what each answered or threw, as JSON. */
const calling = (calls: readonly (readonly [string, string])[]): string =>
  [
    'const out = {};',
    ...calls.map(
      ([label, call]) =>
        `try { out[${JSON.stringify(label)}] = await ${call}; } catch (e) { out[${JSON.stringify(label)}] = 'threw: ' + String(e); }`,
    ),
    'text(JSON.stringify(out));',
  ].join('\n');

describe('the residue Codex 0.169.0 offers is inert (D10)', () => {
  it.each([
    ['none', spec({})],
    ['full with no builtin entry', spec({ tooling: 'full' })],
  ] as const)(
    '%s: an apply_patch call is refused for want of an environment and writes no file',
    async (_level, session) => {
      const cwd = realpathSync(mkdtempSync(join(scratch, 'patch-')));
      const patch = [
        '*** Begin Patch',
        '*** Add File: patched.txt',
        '+patched',
        '*** End Patch',
      ].join('\n');
      mock.queue.push(
        execCall('call_patch', calling([['patch', `tools.apply_patch(${JSON.stringify(patch)})`]])),
      );
      const run = await thread(session, { cwd });
      await run.close();
      const output = callOutput(run.bodies, 'call_patch');
      expect(scriptResult(output), output).toEqual({
        patch:
          'threw: No usable execution environment is available. Wait for an environment to become available before using this tool.',
      });
      expect(readdirSync(cwd)).toEqual([]);
    },
    60_000,
  );

  it.each([
    ['none', spec({})],
    ['read', spec({ tooling: 'builtin', builtin: 'read' })],
    ['all', spec({ tooling: 'builtin', builtin: 'all' })],
  ] as const)(
    '%s: the MCP resource tools reach no server, not even one the user configured',
    async (_level, session) => {
      const log = join(realpathSync(mkdtempSync(join(scratch, 'resources-'))), 'requests.log');
      const userHome = codexHome([
        '[mcp_servers.logger]',
        `command = ${JSON.stringify(process.execPath)}`,
        `args = [${JSON.stringify(LOGGER_FIXTURE)}, ${JSON.stringify(log)}]`,
      ]);
      mock.queue.push(
        execCall(
          'call_resources',
          calling([
            ['list', 'tools.list_mcp_resources({})'],
            ['templates', 'tools.list_mcp_resource_templates({})'],
            ['read', "tools.read_mcp_resource({ server: 'logger', uri: 'log://marker' })"],
          ]),
        ),
      );
      // The adapter disables what `config/read` reports by name below full (D11); the logger is that server here.
      const run = await thread(session, { home: userHome, inherited: ['logger'] });
      await run.close();
      const output = callOutput(run.bodies, 'call_resources');
      expect(existsSync(log), output).toBe(false);
      expect(scriptResult(output), output).toEqual({
        list: JSON.stringify({ resources: [] }),
        templates: JSON.stringify({ resourceTemplates: [] }),
        read: "threw: unknown MCP server 'logger'",
      });
    },
    60_000,
  );
});

describe('the workspace’s AGENTS.md (D11)', () => {
  const word = 'CODEXMOCKAGENTSWORD';
  const withDoc = () => {
    const dir = realpathSync(mkdtempSync(join(scratch, 'ws-')));
    writeFileSync(join(dir, 'AGENTS.md'), `The project codeword is ${word}.\n`);
    return dir;
  };

  it('is sent at full with a built-in level and workspace: true, and not at workspace: false', async () => {
    const dir = withDoc();
    const on = await bodyFor(spec({ tooling: 'full', builtin: 'read', workspace: true }), dir);
    expect(JSON.stringify(on)).toContain(word);
    const off = await bodyFor(spec({ tooling: 'full', builtin: 'read', workspace: false }), dir);
    expect(JSON.stringify(off)).not.toContain(word);
  }, 60_000);

  it('is not sent at full with no builtin entry: the thread has no environment', async () => {
    const body = await bodyFor(spec({ tooling: 'full', workspace: true }), withDoc());
    expect(JSON.stringify(body)).not.toContain(word);
  }, 60_000);
});
