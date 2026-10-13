// Pi's declaration and what the core refuses from it (D9, D10, D25, D28).
import { readFileSync, realpathSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';

import { pi as declaration } from '../../../agent/src/declarations/pi.js';
import { edgeRegistry } from '../../../agent/src/registry.edge.js';
import { serverRegistry } from '../../../agent/src/registry.server.js';
import { createAgent } from '../../../agent/src/server.js';
import * as atTheEdge from '../../src/edge.js';
import { pi } from '../../src/index.js';
import { byDesign } from '../contract/by-design/pi.js';

describe('the Pi declaration', () => {
  it('declares an API-key harness on openai-chat for both builds, with no bash at the edge', () => {
    expect(declaration).toEqual({
      id: 'pi',
      builds: ['server', 'edge'],
      needs: 'Node',
      auth: ['apiKey'],
      textProtocols: ['openai-chat'],
      toolLevels: ['read', 'all'],
      tools: {
        read: { server: ['read'], edge: ['read'] },
        all: { server: ['read', 'write', 'edit', 'bash'], edge: ['read', 'write', 'edit'] },
      },
      knownGaps: [
        'the `read` level has no search tool',
        'the `read` tool refuses an image file (`unsupported_image`)',
        'server build: a process a command detaches itself (`nohup … &`, `setsid`) outlives the turn and `close()`',
        'edge build: the `all` level has no `bash`, so nothing runs a command',
        'edge build: files are the Worker request’s own temporary ones, gone when the request ends',
        'edge build: a file the Worker’s own code rewrites to the same size during a `read` is not seen as changed: the runtime keeps no modification time, and only the tools’ own writes set one',
        'edge build: a file whose name holds a backslash, a tab, a line break, a space or control character at its end, or a percent escape other than the upper-hex ones the runtime keeps (`%00`, `%2F`, and a byte that is part of no whole UTF-8 character, `%80`), is given to the runtime under another spelling, so the Worker’s own code does not reach it with the name the tools were given',
      ],
      midTurnInput: true,
      steerRefusal: false,
      structuredOutput: true,
      workspace: false,
      mcp: false,
      env: [],
    });
  });

  it('is in both registries, and its adapter comes built from this package, one for each build', () => {
    expect(serverRegistry.harnesses.map((d) => d.id)).toContain('pi');
    expect(edgeRegistry.harnesses.map((d) => d.id)).toContain('pi');
    const auth = { provider: 'fal', apiKey: 'a-key' };
    const server = pi({ auth });
    expect(server).toMatchObject({ id: 'pi', build: 'server', auth });
    expect(typeof server.adapter).toBe('function');
    expect(server.files).toBeUndefined();
    const edge = atTheEdge.pi({ auth });
    expect(edge).toMatchObject({ id: 'pi', build: 'edge', auth });
    expect(typeof edge.adapter).toBe('function');
    expect(edge.files).toBeDefined();
  });

  it('does not accept a subscription', () => {
    expect(() => createAgent({ harnesses: { pi: pi({ auth: 'subscription' as never }) } })).toThrow(
      'pi does not accept a subscription; it accepts: API key',
    );
  });

  it('a Pi session at full on an agent with mcp servers is refused, naming builtin (D9)', () => {
    const agent = createAgent({
      harnesses: { pi: pi({ auth: { provider: 'fal', apiKey: 'a-key' } }) },
      mcp: { echo: { command: 'node', args: ['echo.js'] } },
    });
    const model = { harness: 'pi', id: 'openai/gpt-5-nano' } as const;
    expect(() => agent.run({ input: 'x', model, tooling: 'full' })).toThrow(
      "pi does not support workspace settings or mcp servers; start it at 'builtin'",
    );
    // The same agent starts Pi at builtin: the refusal is the level's, not the agent's.
    expect(() => agent.run({ input: 'x', model, tooling: 'builtin' }).kill()).not.toThrow();
  });

  it('a Pi session at full on an agent with no workspace settings and no mcp servers starts, as at builtin', () => {
    const model = { harness: 'pi', id: 'openai/gpt-5-nano' } as const;
    const withPi = { pi: pi({ auth: { provider: 'fal', apiKey: 'a-key' } }) } as const;
    expect(() =>
      createAgent({ harnesses: withPi }).run({ input: 'x', model, tooling: 'full' }).kill(),
    ).not.toThrow();
    expect(() =>
      createAgent({ harnesses: withPi, workspace: true }).run({
        input: 'x',
        model,
        tooling: 'full',
      }),
    ).toThrow("pi does not support workspace settings or mcp servers; start it at 'builtin'");
  });
});

/** Every line range a text cites, with the vendor and the file named last before it. */
function citations(why: string): { vendor?: string; file?: string; from: number; to: number }[] {
  const ranges: { vendor?: string; file?: string; from: number; to: number }[] = [];
  let vendor: string | undefined;
  let file: string | undefined;
  const tokens =
    /`(pi-ai|pi-durable|openai)`|`((?:dist|lib)\/[\w./-]+\.m?js)`|\bl\.(\d+)(?:-(\d+))?/g;
  for (const [, named, path, from, to] of why.matchAll(tokens)) {
    if (named !== undefined) vendor = named;
    else if (path !== undefined) file = path;
    else
      ranges.push({
        ...(vendor === undefined ? {} : { vendor }),
        ...(file === undefined ? {} : { file }),
        from: Number(from),
        to: Number(to ?? from),
      });
  }
  return ranges;
}

const VENDORS = join(import.meta.dirname, '../../node_modules/@earendil-works');
/** A vendor package's folder: Pi's are the package's own dependencies, the OpenAI SDK is `pi-ai`'s. */
const vendorDir = (vendor: string): string =>
  vendor === 'openai'
    ? join(realpathSync(join(VENDORS, 'pi-ai')), '../../openai')
    : join(VENDORS, vendor);

/** Every range `text` cites names a vendor and a file the pinned package holds, and lines that file has. */
function expectCited(text: string): void {
  const cited = citations(text);
  expect(cited.length).toBeGreaterThan(0);
  // No number after an `l.` goes unread.
  expect(cited).toHaveLength(text.match(/\bl\./g)?.length ?? 0);
  for (const { vendor, file, from, to } of cited) {
    expect(vendor, `the vendor of l.${String(from)}`).toBeDefined();
    expect(file, `the file of l.${String(from)}`).toBeDefined();
    const lines = readFileSync(join(vendorDir(vendor!), file!), 'utf8').split('\n').length;
    expect(from, `${file!} l.${String(from)}`).toBeGreaterThan(0);
    expect(to, `${file!} l.${String(from)}-${String(to)}`).toBeGreaterThanOrEqual(from);
    expect(to, `${file!} l.${String(to)} of ${String(lines)}`).toBeLessThanOrEqual(lines);
  }
}

describe('Pi’s cases that do not arise (D3)', () => {
  const absent = byDesign.flatMap((entry) => (entry.reason === 'does not arise' ? [entry] : []));

  it.each(absent.map((entry) => [entry.case, entry.why] as const))(
    '%s cites lines of a file the pinned vendor package holds, in every range of every file it names',
    (_case, why) => expectCited(why),
  );
});

describe('the edge build’s vendor facts', () => {
  // Each file whose comments rest on a vendor file's lines.
  const CITING = [
    'src/env-edge.ts',
    'tests/unit/pi-provider-env.unit.test.ts',
    'tests/boundary/edge-node-builtins.unit.test.ts',
  ];

  it.each(CITING)('%s cites lines of files the pinned vendor packages hold', (file) => {
    expectCited(readFileSync(join(import.meta.dirname, '../..', file), 'utf8'));
  });

  it('a range past the end of its file fails the check', () => {
    expect(() => expectCited('`pi-ai` `dist/utils/provider-env.js` l.19-9999')).toThrow(
      /l\.9999 of/,
    );
    expect(() => expectCited('nothing is cited')).toThrow();
    expect(() => expectCited('l.3 names no file')).toThrow(/the vendor of l\.3/);
  });
});
