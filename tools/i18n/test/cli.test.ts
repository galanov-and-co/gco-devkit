import { spawnSync } from 'node:child_process';
import path from 'node:path';

import { describe, expect, it } from 'vitest';

import { copyFixture, read, translatedFixture, write } from './helpers.js';

const CLI = path.join(import.meta.dirname, '..', 'dist', 'cli.js');
const run = (...args: string[]): { status: number | null; stdout: string; stderr: string } => {
  const result = spawnSync(process.execPath, [CLI, ...args], { encoding: 'utf8' });
  return { status: result.status, stdout: result.stdout, stderr: result.stderr };
};

describe('gco-i18n', () => {
  it('sync writes, then writes nothing; check exits 0 on a translated product', () => {
    const root = copyFixture('web-only');
    expect(run('sync', '--root', root)).toMatchObject({ status: 0, stdout: expect.stringMatching(/^i18n sync: [1-9]\d* written, 0 removed\n$/) });
    expect(run('sync', '--root', root)).toMatchObject({ status: 0, stdout: 'i18n sync: 0 written, 0 removed\n' });
    expect(run('check', '--root', translatedFixture('web-only'))).toEqual({ status: 0, stdout: '', stderr: '' });
  });

  it('check exits 1 with the report on stderr, or the problems as JSON on stdout', () => {
    const root = copyFixture('web-only');
    run('sync', '--root', root);
    const text = run('check', '--root', root);
    expect(text.status).toBe(1);
    expect(text.stderr).toMatch(/^i18n: \d+ problems, check failed\n/);
    const json = run('check', '--json', '--root', root);
    expect(json.status).toBe(1);
    const { problems } = JSON.parse(json.stdout) as { problems: { file: string; problem: string; fix: string }[] };
    expect(problems.length).toBeGreaterThan(0);
    expect(problems[0]).toMatchObject({ file: expect.any(String), problem: expect.any(String), fix: expect.any(String) });
  });

  it('preflight --json reports a missing brief; sync refuses and changes nothing', () => {
    const root = copyFixture('web-only');
    run('sync', '--root', root);
    write(root, 'i18n/brief.md', '');
    const json = run('preflight', '--json', '--root', root);
    expect(json.status).toBe(1);
    expect(JSON.parse(json.stdout)).toEqual({ problems: [{ file: 'i18n/brief.md', problem: 'empty.', fix: 'write the product brief.' }] });
    const refused = run('sync', '--root', root);
    expect(refused).toEqual({
      status: 1,
      stdout: '',
      stderr: 'i18n: 1 problem, nothing was changed\n\n  i18n/brief.md\n    empty.\n    fix: write the product brief.\n',
    });
  });

  it('lock import prints the changed pairs, nothing on a re-import, and refuses a missing file with exit 2', () => {
    const source = translatedFixture('web-mobile-worker');
    const target = translatedFixture('web-only');
    const from = path.join(source, 'i18n/translate.lock');
    const first = run('lock', 'import', '--from', from, '--root', target);
    expect(first.status).toBe(0);
    expect(first.stdout).toMatch(/^fr app\.tab\.home\n/);
    expect(run('lock', 'import', '--from', from, '--root', target)).toEqual({ status: 0, stdout: '', stderr: '' });
    const lock = read(target, 'i18n/translate.lock');
    const missing = path.join(target, 'none.lock');
    expect(run('lock', 'import', '--from', missing, '--root', target)).toEqual({
      status: 2,
      stdout: '',
      stderr: `gco-i18n: ${missing}: no such lock; lock import creates no file\n`,
    });
    expect(run('lock', 'import', '--from', from, '--into', missing)).toMatchObject({ status: 2, stderr: `gco-i18n: ${missing}: no such lock; lock import creates no file\n` });
    expect(read(target, 'i18n/translate.lock')).toBe(lock);
  });

  it('exits 2 with the usage on an unknown command', () => {
    const result = run('frobnicate');
    expect(result.status).toBe(2);
    expect(result.stderr).toMatch(/^usage: gco-i18n sync \| check .* \| translate --go-ahead <id>/);
  });

  it('translate without its go-ahead and caps exits 2 with its usage, before creating a model client', () => {
    expect(run('translate', '--root', copyFixture('web-only'))).toEqual({
      status: 2,
      stdout: '',
      stderr: 'usage: gco-i18n translate --go-ahead <id> --max-calls <n> --max-output-tokens <n> [--only <tag,…>] [--category <row>] [--issues-dry-run] [--root <dir>]\n',
    });
  });
});
