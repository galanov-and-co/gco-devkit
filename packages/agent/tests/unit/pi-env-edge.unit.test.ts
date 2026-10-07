// Pi's edge environment on Node: the cases `workerd` also runs (tests/workers/env-edge.workers.test.ts), here on a
// scratch directory and beside `pi-durable`'s own Node environment, which the record of its answers
// (tests/workers/env-matrix.node.json) is measured against; and the edge build's tool levels.
import { BACKGROUND_CONTEXT } from '@earendil-works/chord/context';
import { NodeExecutionEnv } from '@earendil-works/pi-durable/env/node';
import { mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { homedir, tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { pi } from '../../src/harnesses/pi/harness.js';
import { builtinTools } from '../../src/harnesses/pi/tools.js';
import { envEdgeCases } from '../workers/env-edge.cases.js';
import { measure, ROWS, type Measured } from '../workers/env-matrix.js';

// The real path: macOS's temporary directory is behind a link, and the cases compare resolved paths.
const scratch = realpathSync(mkdtempSync(join(tmpdir(), 'agent-env-edge-test-')));
afterAll(() => rmSync(scratch, { recursive: true, force: true }));

const nodeEnv = (cwd: string): NodeExecutionEnv => new NodeExecutionEnv({ cwd });

// Writes the record anew from the Node environment on this machine, before the cases read it.
if (process.env['AGENT_ENV_MATRIX_WRITE'] === '1')
  beforeAll(async () => {
    const answers: Record<string, Measured> = {};
    for (const [index, row] of ROWS.entries())
      answers[row.key] = await measure(row, `${scratch}/write-${String(index)}`, nodeEnv);
    writeFileSync(
      new URL('../workers/env-matrix.node.json', import.meta.url),
      `${JSON.stringify(answers, null, 2)}\n`,
    );
  });

// A case here is about a millisecond of file-system calls, and under load its time is the file system's: while
// another process wrote a dependency tree to the same volume (a `pnpm install`), one rename by the Node environment
// was held for 6.4 s and one case took 13.2 s, past the tier's 10 s. So these cases wait longer.
const HELD_BY_THE_FILE_SYSTEM_MS = 60_000;

describe('Pi’s edge environment, on Node', { timeout: HELD_BY_THE_FILE_SYSTEM_MS }, () => {
  envEdgeCases(() => scratch, { runtime: 'node', reference: nodeEnv });

  it('pi-durable’s Node environment reads ~ as the home directory, which the edge has none of', async () => {
    const answered = await nodeEnv(scratch).absolutePath('~/x', BACKGROUND_CONTEXT);
    expect(answered).toMatchObject({ ok: true, value: join(homedir(), 'x') });
  });
});

describe('Pi’s tools per build', () => {
  const names = (level: 'read' | 'all', build: 'server' | 'edge'): string[] =>
    builtinTools(level, build).map((tool) => tool.name);

  it('the edge build has read at the read level, and read, write and edit at all: no bash', () => {
    expect(pi.tools.read.edge).toEqual(['read']);
    expect(pi.tools.all.edge).toEqual(['read', 'write', 'edit']);
    expect(names('read', 'edge')).toEqual(['read']);
    expect(names('all', 'edge')).toEqual(['read', 'write', 'edit']);
  });

  it('the server build keeps bash at all', () => {
    expect(names('read', 'server')).toEqual(['read']);
    expect(names('all', 'server')).toEqual(['read', 'write', 'edit', 'bash']);
  });

  it('no level means no tool, in either build', () => {
    expect(builtinTools(null, 'edge')).toEqual([]);
    expect(builtinTools(null, 'server')).toEqual([]);
  });
});
