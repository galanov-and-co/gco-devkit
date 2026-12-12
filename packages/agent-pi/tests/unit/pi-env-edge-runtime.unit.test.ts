// The edge environment and the one place a path becomes the runtime's (the core's src/runtime-fs.ts): src/env-edge.ts
// loads no `node:` module of its own, so every file call it makes goes through the core's refusal of a path holding
// `%` or `\`, which it answers as `invalid`. The core's tests/unit/runtime-fs.unit.test.ts holds the refusal itself.
import { BACKGROUND_CONTEXT } from '@earendil-works/chord/context';
import { mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import ts from 'typescript';
import { afterAll, describe, expect, it } from 'vitest';

import { EdgeExecutionEnv } from '../../src/env-edge.js';

const FILE = join(import.meta.dirname, '../../src/env-edge.ts');
const scratch = realpathSync(mkdtempSync(join(tmpdir(), 'agent-pi-env-edge-runtime-test-')));
afterAll(() => rmSync(scratch, { recursive: true, force: true }));

describe('src/env-edge.ts', () => {
  it('reaches node:fs through the core’s edge kit alone', () => {
    const imported = ts
      .createSourceFile(FILE, readFileSync(FILE, 'utf8'), ts.ScriptTarget.Latest, true)
      .statements.filter(ts.isImportDeclaration)
      .map((each) => each.moduleSpecifier.getText().slice(1, -1));
    expect(imported.filter((specifier) => specifier.startsWith('node:'))).toEqual([]);
    expect(imported).toContain('@galanov-and-co/agent/harness/edge');
  });

  it('answers a path holding % or \\ as invalid, naming the path, and writes nothing', async () => {
    const env = new EdgeExecutionEnv({ cwd: scratch, tmp: scratch });
    for (const name of ['my%20notes.txt', 'a\\b.txt']) {
      const written = await env.writeFile(name, 'x', BACKGROUND_CONTEXT);
      expect(written.ok).toBe(false);
      if (!written.ok) {
        expect(written.error.code).toBe('invalid');
        expect(written.error.message).toContain(`'${scratch}/${name}'`);
      }
    }
    expect(readdirSync(scratch)).toEqual([]);
  });
});
