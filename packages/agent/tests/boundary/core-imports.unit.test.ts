import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';

import { ADAPTER_NAMES, VENDOR_SCOPES, coreFiles, importsOf, scanFile, scanTree } from './scan.js';
import * as entry from '../../src/server.js';

const SRC = path.join(import.meta.dirname, '../../src');
const FIXTURES = path.join(import.meta.dirname, 'fixtures/src');

const fixture = (name: string): ReturnType<typeof scanFile> =>
  scanFile(path.join(FIXTURES, name), FIXTURES);
const rules = (name: string): string[] => fixture(name).map((v) => `${v.rule} ${v.detail}`);

describe('the core boundary scan, on fixtures that break each rule', () => {
  it('passes a file holding typebox, a node: built-in, a sibling and adapter names in comments only', () => {
    expect(fixture('clean.ts')).toEqual([]);
  });

  it("fails `import '@anthropic-ai/claude-agent-sdk'` in a core file", () => {
    expect(rules('vendor-import.ts')).toEqual(['vendor-import @anthropic-ai/claude-agent-sdk']);
  });

  it('fails each vendor scope, whatever form names it, and the two fixtures cover all five', () => {
    expect(rules('vendor-forms.ts')).toEqual([
      'vendor-import @modelcontextprotocol/sdk/client/index.js',
      'vendor-import @fal-ai/client',
      'vendor-import @openai/codex-sdk',
      'vendor-import @openai/codex-sdk',
      'vendor-import @earendil-works/pi-ai',
    ]);
    const named = [...fixture('vendor-import.ts'), ...fixture('vendor-forms.ts')].map(
      (v) => v.detail,
    );
    for (const scope of VENDOR_SCOPES)
      expect(named.some((d) => d.startsWith(`${scope}/`))).toBe(true);
  });

  it('fails an import of an adapter folder', () => {
    expect(rules('adapter-folder.ts')).toEqual([
      'adapter-folder ./harnesses/claude/harness.js',
      'adapter-folder ./providers/fal/index.js',
    ]);
  });

  it("fails the string 'claude', and an adapter name inside a template", () => {
    expect(rules('adapter-string.ts')).toEqual([
      "adapter-name 'claude' in a string",
      "adapter-name 'codex' in a string",
    ]);
  });

  it('fails an adapter name as an identifier or a word of one', () => {
    expect(rules('adapter-identifier.ts')).toEqual([
      "adapter-name 'pi' in identifier piSession",
      "adapter-name 'claude' in identifier startClaude",
      "adapter-name 'fal' in identifier fal_queue",
    ]);
  });

  it('fails any library but typebox, and a built-in named without node:', () => {
    expect(rules('other-library.ts')).toEqual(['library zod', 'library fs']);
  });

  it('reports the line of each violation', () => {
    expect(fixture('adapter-string.ts').map((v) => v.line)).toEqual([1, 2]);
  });

  it('skips the adapter folders, the declarations and the registries', () => {
    expect(coreFiles(FIXTURES).map((file) => path.relative(FIXTURES, file))).toEqual([
      'adapter-folder.ts',
      'adapter-identifier.ts',
      'adapter-string.ts',
      'clean.ts',
      'other-library.ts',
      'other.ts',
      'vendor-forms.ts',
      'vendor-import.ts',
    ]);
  });

  it('names the four adapters', () => {
    expect([...ADAPTER_NAMES]).toEqual(['claude', 'codex', 'pi', 'fal']);
  });
});

describe('the core boundary (D18)', () => {
  it('holds over src/: no vendor import, no adapter folder, no adapter name, typebox the one library', () => {
    const { scanned, violations } = scanTree(SRC);
    const relative = scanned.map((file) => path.relative(SRC, file));
    expect(relative.length).toBeGreaterThan(0);
    expect(relative).toEqual(expect.arrayContaining(['run.ts', 'routing.ts']));
    expect(relative.some((file) => file.startsWith('declarations/'))).toBe(false);
    expect(relative).not.toContain('registry.server.ts');
    expect(violations).toEqual([]);
  });

  it('lists every form of import, so the built-in checks below cannot miss one', () => {
    expect(importsOf(path.join(FIXTURES, 'vendor-forms.ts'))).toEqual([
      '@modelcontextprotocol/sdk/client/index.js',
      '@fal-ai/client',
      '@openai/codex-sdk',
      '@openai/codex-sdk',
      '@earendil-works/pi-ai',
    ]);
  });

  // The review-time check (D21, D29): `grep -rln "from 'node:" src --include='*.ts' --exclude-dir=harnesses
  // --exclude-dir=providers` lists only runtime-fs.ts and `*.server.ts` files, and only the server entry reaches those.
  const outsideAdapters = (): string[] =>
    fs
      .readdirSync(SRC, { recursive: true, encoding: 'utf8' })
      .filter((file) => file.endsWith('.ts'))
      .filter((file) => !['harnesses', 'providers'].includes(file.split(path.sep)[0] ?? ''))
      .sort();
  const serverOnly = (file: string): boolean => file === 'server.ts' || file.endsWith('.server.ts');

  it('imports a Node built-in only in runtime-fs.ts and *.server.ts files (D21, D29)', () => {
    const withBuiltins = outsideAdapters().filter((file) =>
      importsOf(path.join(SRC, file)).some((spec) => spec.startsWith('node:')),
    );
    expect(withBuiltins).toEqual(expect.arrayContaining(['log.server.ts', 'runtime-fs.ts']));
    expect(
      withBuiltins.filter((file) => file !== 'runtime-fs.ts' && !file.endsWith('.server.ts')),
    ).toEqual([]);
    expect(
      importsOf(path.join(SRC, 'runtime-fs.ts')).filter((spec) => spec.startsWith('node:')),
    ).toEqual(['node:fs']);
  });

  it('reaches *.server.ts files from the server entry and other *.server.ts files only (D29)', () => {
    const reaching = outsideAdapters().filter((file) =>
      importsOf(path.join(SRC, file)).some((spec) => spec.endsWith('.server.js')),
    );
    expect(reaching).toContain('server.ts');
    expect(reaching.filter((file) => !serverOnly(file))).toEqual([]);
  });

  it('keeps resetBreaker out of the package entry (D19)', () => {
    expect(Object.keys(entry)).not.toContain('resetBreaker');
  });
});
