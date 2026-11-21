// Codex's live case on the local mock provider (phase-4-codex.md, QA L23): the pinned `codex app-server` on a temp
// `CODEX_HOME` whose `config.toml` points at a local Responses server, so no login and no spend. Its own file, so it
// runs alone: a live run is a whole file, and `codex.live.test.ts`'s other cases use the machine's ChatGPT login. Live,
// not integration: Codex runs the command under bubblewrap on Linux, which a container under Docker's default
// seccomp profile, the CI fleet's, refuses (D29).
import { existsSync, mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { expect, it } from 'vitest';

import type { SessionSpec } from '../../../agent/src/contracts.js';
import { live } from '../../../agent/tests/contract/suite.js';
import { execCall, startMockResponses } from '../../../agent/tests/fixtures/mock-responses.js';
import {
  descendants,
  innermost,
  runningCommand,
  survivors,
  until,
  type ProcessEntry,
} from '../../../agent/tests/live/processes.js';
import { appendCaptured } from '../../../agent/tests/live/processes.js';
import { liveTempDir } from '../../../agent/tests/live/residue.js';
import { startParams, turnParams } from '../../src/config.js';
import { RpcFailure, stdioTransport } from '../../src/transport.js';
import { PACKAGE_VERSION } from '../package-version.js';

const MODEL = { id: 'gpt-5.6-luna', effort: 'low' } as const;

/** What the model's call `callId` returned, as the turn's last request body carries it back: the command's own output. */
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
  const parts = Array.isArray(item.output) ? (item.output as { text?: string }[]) : [];
  return parts.map((part) => part.text ?? '').join('\n');
}

// No thread or user config refused it on 0.157.1, where it was measured, so the adapter cleans the thread's
// background terminals when a turn completes (D29 Phase 4 execution); this pins that the vendor's clean ends the
// command, as the adapter calls it.
it.skipIf(!live)(
  'codex L23 a command left running outlives turn/completed until the clean ends it',
  async () => {
    const scratch = liveTempDir('agent-live-c23');
    const home = join(scratch, 'home');
    mkdirSync(home);
    const mock = await startMockResponses();
    writeFileSync(
      join(home, 'config.toml'),
      [
        'model_provider = "mock"',
        '[model_providers.mock]',
        'name = "mock"',
        `base_url = "${mock.baseUrl}"`,
        'wire_api = "responses"',
        'request_max_retries = 0',
        'stream_max_retries = 0',
        '',
      ].join('\n'),
    );
    const marker = join(scratch, 'marker');
    const pidFile = join(scratch, 'shell.pid');
    const cmd = `echo $$ > ${pidFile}; sleep 20; echo done > ${marker}`;
    const spec: SessionSpec = {
      model: MODEL.id,
      effort: MODEL.effort,
      access: { kind: 'subscription' },
      tooling: 'builtin',
      builtin: 'all',
      tools: { specs: [], call: () => Promise.resolve({ ok: false, text: 'no tools' }) },
      workspace: false,
      mcp: {},
      keepTranscript: true,
    };
    const transport = stdioTransport()({ childEnv: { CODEX_HOME: home } });
    // This case spawns its app-server itself, not through the recording transport, which captures the others'.
    if (transport.pid !== undefined) appendCaptured(transport.pid);
    transport.onRequest(() => Promise.reject(new RpcFailure(-32601, 'not answered in this test')));
    let completed: (params: unknown) => void = () => undefined;
    const turnDone = new Promise<unknown>((resolve) => (completed = resolve));
    transport.onNotification((method, params) => {
      if (method === 'turn/completed') completed(params);
    });
    const exited = new Promise((resolve) => transport.onExit(resolve));
    // What the app-server spawned, listed as it closes: none of it may outlive it.
    let children: ProcessEntry[] = [];
    try {
      await transport.request('initialize', {
        clientInfo: { name: '@galanov-and-co/agent', title: null, version: PACKAGE_VERSION },
        capabilities: { experimentalApi: true, requestAttestation: false },
      });
      transport.notify('initialized');
      // Undefined, `descendants()` would search from this test process instead.
      const appServer = transport.pid;
      if (appServer === undefined) throw new Error('the app-server has no pid');
      const started = (await transport.request(
        'thread/start',
        startParams(spec, { inherited: [], cwd: scratch }),
      )) as { thread: { id: string } };
      const threadId = started.thread.id;
      mock.queue.push(
        execCall(
          'call_bg',
          `const r = await tools.exec_command({ cmd: ${JSON.stringify(cmd)}, yield_time_ms: 500 }); text(JSON.stringify(r));`,
        ),
      );
      await transport.request('turn/start', {
        threadId,
        input: [{ type: 'text', text: 'Reply ok.', text_elements: [] }],
        ...turnParams(spec),
      });
      const turn = (await turnDone) as { turn: { status: string; error: unknown } };
      expect(turn.turn.status, JSON.stringify(turn.turn.error)).toBe('completed');
      // The command's shell writes the file as it starts, which under load can be after the call yielded; the command
      // runs for 20 s, so the file appears within that or the call failed, and its output says why.
      expect(
        await until(() => existsSync(pidFile), 10_000),
        callOutput(mock.bodies, 'call_bg'),
      ).toBe(true);
      // Linux's sandbox runs the command in its own pid namespace, where `$$` is not this host's pid. Found once by
      // its command line, the shell is then tracked by pid and start, with what it runs (the `sleep`): the command
      // ends in a builtin, so the shell cannot `exec` it. On macOS a clean that ended only the shell leaves the
      // `sleep`; under Linux's sandbox the namespace ends with its shell, so there the `sleep` goes with it.
      const running = runningCommand(appServer, cmd);
      const shells = innermost(running);
      expect(shells, JSON.stringify(running)).toHaveLength(1);
      // The `sleep` itself: during its login startup the shell forks short-lived `(zsh)` children first.
      const sleeping = () =>
        descendants(shells[0]!.pid).some((entry) => entry.command === 'sleep 20');
      expect(await until(sleeping, 10_000)).toBe(true);
      const tracked = [...running, ...descendants(shells[0]!.pid)];
      const listed = (await transport.request('thread/backgroundTerminals/list', { threadId })) as {
        data: { command: string }[];
      };
      expect(listed.data.map((terminal) => terminal.command)).toEqual([cmd]);
      await transport.request('thread/backgroundTerminals/clean', { threadId });
      const cleaned = Date.now();
      const after = (await transport.request('thread/backgroundTerminals/list', { threadId })) as {
        data: unknown[];
      };
      expect(after.data).toEqual([]);
      // The clean answers once it has signalled the command; its processes are reaped after that.
      const reaped = await until(() => survivors(tracked).length === 0, 2_000);
      console.log(
        `codex L23 tracked ${JSON.stringify(tracked.map((entry) => entry.command.slice(0, 40)))}: ${reaped ? `all gone by ${String(Date.now() - cleaned)} ms after the clean answered, polled every 100 ms` : 'not all gone 2 s after the clean answered'}`,
      );
      expect(survivors(tracked)).toEqual([]);
    } finally {
      const pid = transport.pid;
      if (pid !== undefined) children = descendants(pid);
      transport.endInput();
      await exited;
      await mock.close();
    }
    expect(survivors(children)).toEqual([]);
    expect(existsSync(marker)).toBe(false);
  },
);
