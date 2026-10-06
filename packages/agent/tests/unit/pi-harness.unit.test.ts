// Pi's declaration and what the core refuses from it (D9, D10, D25, D28).
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';

import { pi } from '../../src/harnesses/pi/harness.js';
import { serverRegistry } from '../../src/registry.server.js';
import { createAgent } from '../../src/server.js';
import { byDesign } from '../contract/by-design/pi.js';

describe('the Pi declaration', () => {
  it('declares an API-key harness on openai-chat for the server build', () => {
    expect(pi).toEqual({
      id: 'pi',
      builds: ['server'],
      needs: 'Node',
      auth: ['apiKey'],
      textProtocols: ['openai-chat'],
      toolLevels: ['read', 'all'],
      tools: {
        read: { server: ['read'] },
        all: { server: ['read', 'write', 'edit', 'bash'] },
      },
      knownGaps: [
        'the `read` level has no search tool',
        'the `read` tool refuses an image file (`unsupported_image`)',
        'a process a command detaches itself (`nohup … &`, `setsid`) outlives the turn and `close()`',
      ],
      midTurnInput: true,
      steerRefusal: false,
      structuredOutput: true,
      workspace: false,
      mcp: false,
      env: [],
    });
  });

  it('is in the server registry with its adapter', () => {
    expect(serverRegistry.harnesses.map((d) => d.id)).toContain('pi');
    expect(typeof serverRegistry.adapters['pi']).toBe('function');
  });

  it('does not accept a subscription', () => {
    expect(() => createAgent({ harnesses: { pi: { auth: 'subscription' as never } } })).toThrow(
      'pi does not accept a subscription; it accepts: API key',
    );
  });

  it('a Pi session at full on an agent with mcp servers is refused, naming builtin (D9)', () => {
    const agent = createAgent({
      harnesses: { pi: { auth: { provider: 'fal', apiKey: 'a-key' } } },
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
    const pi = { pi: { auth: { provider: 'fal', apiKey: 'a-key' } } } as const;
    expect(() =>
      createAgent({ harnesses: pi }).run({ input: 'x', model, tooling: 'full' }).kill(),
    ).not.toThrow();
    expect(() =>
      createAgent({ harnesses: pi, workspace: true }).run({ input: 'x', model, tooling: 'full' }),
    ).toThrow("pi does not support workspace settings or mcp servers; start it at 'builtin'");
  });
});

describe('Pi’s cases that do not arise (D3)', () => {
  const absent = byDesign.flatMap((entry) => (entry.reason === 'does not arise' ? [entry] : []));

  /** Every line range a reason cites, with the vendor and the file named last before it. */
  function citations(why: string): { vendor?: string; file?: string; from: number; to: number }[] {
    const ranges: { vendor?: string; file?: string; from: number; to: number }[] = [];
    let vendor: string | undefined;
    let file: string | undefined;
    const tokens = /`(pi-ai|pi-durable)`|`(dist\/[\w./-]+\.js)`|\bl\.(\d+)(?:-(\d+))?/g;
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

  it.each(absent.map((entry) => [entry.case, entry.why] as const))(
    '%s cites lines of a file the pinned vendor package holds, in every range of every file it names',
    (_case, why) => {
      const cited = citations(why);
      expect(cited.length).toBeGreaterThan(0);
      // No number after an `l.` goes unread.
      expect(cited).toHaveLength(why.match(/\bl\./g)?.length ?? 0);
      for (const { vendor, file, from, to } of cited) {
        expect(vendor, `the vendor of l.${String(from)}`).toBeDefined();
        expect(file, `the file of l.${String(from)}`).toBeDefined();
        const path = join(
          import.meta.dirname,
          '../../node_modules/@earendil-works',
          vendor!,
          file!,
        );
        const lines = readFileSync(path, 'utf8').split('\n').length;
        expect(from, `${file!} l.${String(from)}`).toBeGreaterThan(0);
        expect(to, `${file!} l.${String(from)}-${String(to)}`).toBeGreaterThanOrEqual(from);
        expect(to, `${file!} l.${String(to)} of ${String(lines)}`).toBeLessThanOrEqual(lines);
      }
    },
  );
});
