// The Codex binary comes from the pinned dependency, never from PATH: the platform package `@openai/codex`
// aliases, resolved from `@openai/codex`'s own location; a missing one is an immediate error naming it, which the
// adapter turns into the session's `error` (`start()` never rejects).
import { readFileSync } from 'node:fs';
import { isAbsolute, join, sep } from 'node:path';
import { describe, expect, it } from 'vitest';

import type { HarnessEvent, SessionSpec } from '../../../agent/src/contracts.js';
import { createCodexHarness } from '../../src/adapter.js';
import { CODEX_PLATFORMS, codexBinary } from '../../src/binary.js';
import { stdioTransport } from '../../src/transport.js';
import { fakeChild, fakeSpawn } from '../fake/codex-child.js';

const { dependencies } = JSON.parse(
  readFileSync(join(import.meta.dirname, '../../package.json'), 'utf8'),
) as { dependencies: Record<string, string> };
const PINNED_CODEX = dependencies['@openai/codex'] ?? '';

const missing = (id: string): string => {
  throw Object.assign(new Error(`Cannot find module '${id}'`), { code: 'MODULE_NOT_FOUND' });
};

const spec: SessionSpec = {
  model: 'gpt-5.6-luna',
  access: { kind: 'subscription' },
  tooling: 'none',
  builtin: null,
  tools: { specs: [], call: () => Promise.resolve({ ok: true, text: '' }) },
  workspace: false,
  mcp: {},
  keepTranscript: true,
};

async function eventsOf(events: AsyncIterable<HarnessEvent>): Promise<HarnessEvent[]> {
  const out: HarnessEvent[] = [];
  for await (const event of events) out.push(event);
  return out;
}

describe('codexBinary', () => {
  it('throws within 1 s, naming @openai/codex-<platform>, when the platform package is missing', () => {
    const started = Date.now();
    expect(() => codexBinary({ platform: 'darwin', arch: 'arm64', resolve: missing })).toThrow(
      /@openai\/codex-darwin-arm64/,
    );
    expect(Date.now() - started).toBeLessThan(1000);
  });

  it('names every platform package @openai/codex aliases', () => {
    expect(Object.values(CODEX_PLATFORMS).map((target) => target.pkg)).toEqual([
      '@openai/codex-linux-x64',
      '@openai/codex-linux-arm64',
      '@openai/codex-darwin-x64',
      '@openai/codex-darwin-arm64',
      '@openai/codex-win32-x64',
      '@openai/codex-win32-arm64',
    ]);
  });

  it('refuses a platform Codex ships no binary for', () => {
    expect(() => codexBinary({ platform: 'aix', arch: 'ppc64', resolve: missing })).toThrow(
      /no Codex binary for aix-ppc64/,
    );
  });

  it('resolves an absolute path inside the installed platform package, for this machine', () => {
    const path = codexBinary();
    const target = CODEX_PLATFORMS[`${process.platform}-${process.arch}`]!;
    expect(isAbsolute(path)).toBe(true);
    expect(path).toContain(`${sep}vendor${sep}${target.triple}${sep}bin${sep}codex`);
    expect(path.split(sep).join('/')).toContain(
      `node_modules/.pnpm/@openai+codex@${PINNED_CODEX}-${process.platform}-${process.arch}/node_modules/@openai/codex/`,
    );
  });

  it('builds the path from the resolved manifest, on Windows with .exe', () => {
    const resolve = (id: string): string => `/store/${id}`;
    expect(codexBinary({ platform: 'linux', arch: 'x64', resolve })).toBe(
      '/store/@openai/codex-linux-x64/vendor/x86_64-unknown-linux-musl/bin/codex',
    );
    expect(codexBinary({ platform: 'win32', arch: 'arm64', resolve })).toMatch(
      /aarch64-pc-windows-msvc[\\/]bin[\\/]codex\.exe$/,
    );
  });
});

describe('the transport spawns that binary', () => {
  it('hands the spawn double exactly the resolved absolute path', () => {
    const spawn = fakeSpawn(fakeChild());
    const transport = stdioTransport({ spawn })({});
    transport.kill();
    expect(spawn.calls.map((call) => call.command)).toEqual([codexBinary()]);
  });

  it('a missing platform package becomes the session’s error, and start() does not throw', async () => {
    const harness = createCodexHarness({
      transport: stdioTransport({ binary: () => codexBinary({ resolve: missing }) }),
    })({ runId: 'r' });
    const started = Date.now();
    const session = harness.start(spec, 'hello');
    const events = await eventsOf(session.events);
    expect(Date.now() - started).toBeLessThan(1000);
    expect(events).toHaveLength(1);
    expect(events[0]).toMatchObject({ type: 'error' });
    const error = (events[0] as Extract<HarnessEvent, { type: 'error' }>).error;
    expect(error.message).toMatch(/@openai\/codex-/);
    expect(error.kind).toBe('unknown');
    await session.close();
  });
});
