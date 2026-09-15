// The seven `install-scripts` cases of proposal §3, one test each, plus the failure exits.

import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';

import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { EXIT_CANNOT_RUN, EXIT_OK, EXIT_REFUSED } from '../src/gh.js';
import { ITEM_VERBS } from '../src/usage.js';
import { planInstall, scriptBlock } from '../src/verbs/install-scripts.js';
import { run } from './helpers.js';

let sandbox: string;
let manifest: string;

beforeEach(() => {
  sandbox = mkdtempSync(path.join(tmpdir(), 'gco-issues-install-'));
  manifest = path.join(sandbox, 'package.json');
});

afterEach(() => rmSync(sandbox, { recursive: true, force: true }));

const install = (...flags: string[]) => run(['install-scripts', ...flags], {}, { cwd: sandbox });
const read = (): string => readFileSync(manifest, 'utf8');
const scriptsOf = (text: string): Record<string, string> =>
  (JSON.parse(text) as { scripts: Record<string, string> }).scripts;

const BLOCK = scriptBlock();

describe('the canonical block', () => {
  it('is one `pnpm exec issues <verb>` script per item verb, generated from the verb list', () => {
    expect(Object.keys(BLOCK)).toEqual(ITEM_VERBS.map((verb) => `issues:${verb}`));
    expect(BLOCK['issues:capture']).toBe('pnpm exec issues capture');
    expect(Object.keys(BLOCK)).toHaveLength(10);
    expect(Object.keys(BLOCK)).not.toContain('issues:install-scripts');
  });
});

describe('issues install-scripts', () => {
  it('case 1 — no `scripts` key: creates it, adds the block, reports what it added', async () => {
    writeFileSync(manifest, '{\n  "name": "consumer",\n  "private": true\n}\n');
    const { code, text } = await install();
    expect(code).toBe(EXIT_OK);
    expect(scriptsOf(read())).toEqual(BLOCK);
    for (const name of Object.keys(BLOCK)) expect(text).toContain(`added ${name}: ${BLOCK[name]}`);
  });

  it('case 2 — no `issues:*` scripts: adds the block after the existing scripts', async () => {
    writeFileSync(manifest, '{\n  "name": "consumer",\n  "scripts": {\n    "test": "vitest"\n  }\n}\n');
    const { code } = await install();
    expect(code).toBe(EXIT_OK);
    const scripts = scriptsOf(read());
    expect(Object.keys(scripts)).toEqual(['test', ...Object.keys(BLOCK)]);
  });

  it('case 3 — some present and identical: adds the missing ones, leaves the present ones untouched', async () => {
    writeFileSync(
      manifest,
      JSON.stringify({ scripts: { 'issues:set': 'pnpm exec issues set', lint: 'eslint .', 'issues:capture': 'pnpm exec issues capture' } }, null, 2) + '\n',
    );
    const { code, text } = await install();
    expect(code).toBe(EXIT_OK);
    const keys = Object.keys(scriptsOf(read()));
    // The present ones keep their positions; the missing ones are appended in verb order.
    expect(keys.slice(0, 3)).toEqual(['issues:set', 'lint', 'issues:capture']);
    expect(keys.slice(3)).toEqual(Object.keys(BLOCK).filter((name) => !['issues:set', 'issues:capture'].includes(name)));
    expect(text).not.toContain('issues:set:');
    expect(text).toContain('added issues:park');
  });

  it('case 4 — all present and identical: file bytes unchanged, reports up to date', async () => {
    // Tabs, key order, an inline array and no trailing newline — none of which a
    // re-serialisation would reproduce — must all survive a no-op byte for byte.
    const original = `{\n\t"files": ["dist", "README.md"],\n\t"scripts": {\n${Object.entries(BLOCK)
      .reverse()
      .map(([name, value]) => `\t\t"${name}": "${value}"`)
      .join(',\n')}\n\t}\n}`;
    writeFileSync(manifest, original);
    const { code, text } = await install();
    expect(code).toBe(EXIT_OK);
    expect(read()).toBe(original);
    expect(text).toContain('is up to date (10 issues:* scripts)');
    // The planner's own contract too, which a caller other than this verb relies on.
    expect(planInstall(original)).toEqual({ changes: [], text: original });
  });

  it('case 5 — present with a different value: rewritten to canonical in place, each named', async () => {
    writeFileSync(
      manifest,
      JSON.stringify({ scripts: { 'issues:log': 'node scripts/work.mjs log', other: 'x' } }, null, 2) + '\n',
    );
    const { code, text } = await install();
    expect(code).toBe(EXIT_OK);
    const scripts = scriptsOf(read());
    expect(scripts['issues:log']).toBe('pnpm exec issues log');
    expect(Object.keys(scripts)[0]).toBe('issues:log');
    expect(text).toContain('rewrote issues:log: pnpm exec issues log (was: node scripts/work.mjs log)');
  });

  it('case 6 — scripts outside `issues:*` are never touched; key order, indentation and trailing newline kept', async () => {
    const original = {
      name: 'consumer',
      scripts: { 'work:capture': 'node scripts/work.mjs capture', build: 'tsc', test: 'vitest run' },
      devDependencies: { typescript: '^6.0.0' },
    };
    writeFileSync(manifest, JSON.stringify(original, null, 4) + '\n');
    await install();
    const text = read();
    const written = JSON.parse(text) as typeof original;
    expect(Object.keys(written)).toEqual(['name', 'scripts', 'devDependencies']);
    expect(Object.entries(written.scripts).slice(0, 3)).toEqual(Object.entries(original.scripts));
    expect(written.devDependencies).toEqual(original.devDependencies);
    expect(text).toMatch(/^ {4}"name"/m);
    expect(text.endsWith('}\n')).toBe(true);

    // And the absent trailing newline stays absent.
    writeFileSync(manifest, JSON.stringify(original, null, 2));
    await install();
    expect(read().endsWith('}')).toBe(true);
  });

  describe('case 7 — --check', () => {
    it('writes nothing and exits 1 when a change would be made', async () => {
      const original = '{\n  "scripts": {\n    "issues:log": "old"\n  }\n}\n';
      writeFileSync(manifest, original);
      const { code, text } = await install('--check');
      expect(code).toBe(EXIT_REFUSED);
      expect(read()).toBe(original);
      expect(text).toContain('is out of date. Nothing was written.');
      expect(text).toContain('would rewrite issues:log');
      expect(text).toContain('would add issues:capture');
    });

    it('exits 0 when the block is up to date', async () => {
      writeFileSync(manifest, JSON.stringify({ scripts: BLOCK }, null, 2) + '\n');
      const { code } = await install('--check');
      expect(code).toBe(EXIT_OK);
    });

    it('agrees with a real install: --check passes straight after one', async () => {
      writeFileSync(manifest, '{}\n');
      expect((await install()).code).toBe(EXIT_OK);
      expect((await install('--check')).code).toBe(EXIT_OK);
      expect((await install()).text).toContain('up to date');
    });
  });

  it('exits 2 when there is no package.json to read', async () => {
    const { code, text } = await install();
    expect(code).toBe(EXIT_CANNOT_RUN);
    expect(text).toContain('could not read');
  });

  it.each([
    ['malformed JSON', '{ not json'],
    ['a manifest that is not an object', '[]'],
    ['a `scripts` that is not an object', '{ "scripts": ["a"] }'],
  ])('exits 2 on %s, writing nothing', async (_name, text) => {
    writeFileSync(manifest, text);
    const result = await install();
    expect(result.code).toBe(EXIT_CANNOT_RUN);
    expect(read()).toBe(text);
  });

  it('exits 2 when package.json is a directory', async () => {
    // EISDIR, not a permission bit: a chmod-based probe passes when the suite runs as root.
    mkdirSync(manifest);
    const { code, text } = await install();
    expect(code).toBe(EXIT_CANNOT_RUN);
    expect(text).toContain('EISDIR');
  });

  it('plans without touching the disk', () => {
    const planned = planInstall('{"scripts":{}}');
    expect(planned.changes).toHaveLength(10);
    expect(planned.text).toContain('"issues:link": "pnpm exec issues link"');
  });
});
