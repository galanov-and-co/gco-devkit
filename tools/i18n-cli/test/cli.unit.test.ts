import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { describe, expect, it } from 'vitest';

import { BUNDLE_INPUTS_USAGE, PSEUDO_SCAN_USAGE } from '../src/cli/gates.js';
import { TRANSLATE_USAGE } from '../src/cli/translate.js';
import { FROM_TOOL, copyFixture, leaveLanguage, read, translatedFixture, write } from './helpers.js';

const CLI = path.join(import.meta.dirname, '..', 'dist', 'cli.js');
const run = (...args: string[]): { status: number | null; stdout: string; stderr: string } => {
  const result = spawnSync(process.execPath, [CLI, ...args], { encoding: 'utf8' });
  return { status: result.status, stdout: result.stdout, stderr: result.stderr };
};

const { version: VERSION } = JSON.parse(readFileSync(path.join(import.meta.dirname, '..', 'package.json'), 'utf8')) as { version: string };
const TOP_USAGE = /^usage: gco-i18n sync \[--component <name>\]… \| check .* \| pseudo-scan ….*\n {7}gco-i18n \[<command>\] --help \| gco-i18n --version\n$/;
const CHECK_USAGE = /^usage: gco-i18n check \[--json\] .*\n$/;

describe('gco-i18n', () => {
  it('sync writes, then writes nothing; check exits 0 on a translated product', () => {
    const root = copyFixture('web-only');
    expect(run('sync', '--root', root)).toMatchObject({ status: 0, stdout: expect.stringMatching(/^i18n sync: [1-9]\d* written, 0 removed\n/) as string });
    expect(run('sync', '--root', root)).toMatchObject({ status: 0, stdout: `i18n sync: 0 written, 0 removed\n${FROM_TOOL('web')}` });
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
    expect(problems[0]).toMatchObject({ file: expect.any(String) as string, problem: expect.any(String) as string, fix: expect.any(String) as string });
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

  it('sync and lock import each name a language the registry excludes: dropped from the lock, skipped by the import', () => {
    const root = translatedFixture('web-only');
    leaveLanguage(root, 'fr', 'kbp');
    const target = translatedFixture('web-only');
    const bytes = read(target, 'i18n/translate.lock');
    expect(run('lock', 'import', '--from', path.join(root, 'i18n/translate.lock'), '--root', target)).toEqual({
      status: 0,
      stdout: 'skipped kbp: not in the registry\n',
      stderr: '',
    });
    expect(read(target, 'i18n/translate.lock')).toBe(bytes);
    expect(run('sync', '--root', root)).toEqual({
      status: 0,
      stdout:
        'i18n sync: 1 written, 0 removed\n' +
        FROM_TOOL('web') +
        'i18n sync: the registry excludes kbp; dropped its entries from i18n/translate.lock. Delete i18n/kbp.json if it is still there.\n',
      stderr: '',
    });
    expect(run('sync', '--root', root)).toEqual({ status: 0, stdout: `i18n sync: 0 written, 0 removed\n${FROM_TOOL('web')}`, stderr: '' });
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
    expect(result.stderr).toMatch(/^usage: gco-i18n sync \[--component <name>\]… \| check .* \| translate --go-ahead <id>/);
  });

  it('translate without its go-ahead and caps exits 2 with its usage, before creating a model client', () => {
    expect(run('translate', '--root', copyFixture('web-only'))).toEqual({
      status: 2,
      stdout: '',
      stderr: TRANSLATE_USAGE,
    });
  });

  it('translate --keys naming a key English does not have, or --note without --keys, exits 2 with the fix and the usage, before creating a model client', () => {
    const flags = ['--go-ahead', 'a', '--max-calls', '1', '--max-output-tokens', '1', '--root', copyFixture('web-only')];
    // No provider CLI is on this PATH, so the command could reach no model even if it did not refuse.
    const translate = (...args: string[]) => {
      const result = spawnSync(process.execPath, [CLI, 'translate', ...flags, ...args], { encoding: 'utf8', env: { PATH: '/nonexistent' } });
      return { status: result.status, stdout: result.stdout, stderr: result.stderr };
    };
    expect(translate('--keys', 'nope.key')).toEqual({
      status: 2,
      stdout: '',
      stderr: `i18n: 1 problem, nothing was changed\n\n  i18n/en.json  nope.key\n    --keys names it, and English has no such key.\n    fix: name keys of i18n/en.json.\n${TRANSLATE_USAGE}`,
    });
    expect(translate('--note', 'too formal')).toEqual({ status: 2, stdout: '', stderr: `gco-i18n: --note is a remark on the keys --keys names: give --keys with it\n${TRANSLATE_USAGE}` });
  });

  it.each([
    [[], TOP_USAGE],
    [['check'], CHECK_USAGE],
    [['--root', '.', 'check'], CHECK_USAGE],
    [['sync'], TOP_USAGE],
    [['preflight'], TOP_USAGE],
    [['lock', 'import'], TOP_USAGE],
    [['frobnicate'], TOP_USAGE],
    [['translate'], TRANSLATE_USAGE],
    [['bundle-inputs'], BUNDLE_INPUTS_USAGE],
    [['pseudo-scan'], PSEUDO_SCAN_USAGE],
  ])('%j with --help or -h prints its usage on stdout and exits 0', (command, usage) => {
    for (const flag of ['--help', '-h']) {
      const result = run(...command, flag);
      expect({ status: result.status, stderr: result.stderr }, flag).toEqual({ status: 0, stderr: '' });
      if (typeof usage === 'string') expect(result.stdout, flag).toBe(usage);
      else expect(result.stdout, flag).toMatch(usage);
    }
  });

  it('pseudo-scan --help says --no-assets needs --wrangler-log and --upload-form, and names both flags the action looks for', () => {
    const { stdout } = run('pseudo-scan', '--help');
    expect(stdout).toContain('--no-assets');
    expect(stdout).toContain('--upload-form');
    expect(stdout).toMatch(/--no-assets requires --wrangler-log and --upload-form/);
  });

  it('--help runs nothing: sync --help writes no file, and wins over a flag the command would refuse', () => {
    const root = copyFixture('web-only');
    expect(run('sync', '--help', '--root', root)).toMatchObject({ status: 0, stdout: expect.stringMatching(TOP_USAGE) as string });
    expect(run('sync', '--root', root).stdout).toMatch(/^i18n sync: [1-9]\d* written, 0 removed\n/);
    expect(run('check', '--component', 'web', '--help')).toMatchObject({ status: 0, stdout: expect.stringMatching(CHECK_USAGE) as string });
    expect(run('bundle-inputs', '--metafile', 'a', '--record', 'b', '--help')).toEqual({ status: 0, stdout: BUNDLE_INPUTS_USAGE, stderr: '' });
  });

  it('--version prints the version in package.json and exits 0; after a command it is a usage error', () => {
    expect(VERSION).toMatch(/^\d+\.\d+\.\d+/);
    expect(run('--version')).toEqual({ status: 0, stdout: `${VERSION}\n`, stderr: '' });
    expect(run('--help', '--version')).toMatchObject({ status: 0, stdout: expect.stringMatching(TOP_USAGE) as string });
    expect(run('check', '--version')).toMatchObject({ status: 2, stdout: '', stderr: expect.stringMatching(CHECK_USAGE) as string });
    expect(run('sync', '--version')).toMatchObject({ status: 2, stdout: '', stderr: expect.stringMatching(TOP_USAGE) as string });
    for (const command of ['translate', 'bundle-inputs', 'pseudo-scan']) {
      expect(run(command, '--version'), command).toMatchObject({ status: 2, stdout: '', stderr: expect.stringMatching(/^gco-i18n: Unknown option '--version'/) as string });
    }
  });

  it.each([
    [['--bogus'], TOP_USAGE],
    [['sync', '--bogus'], TOP_USAGE],
    [['check', '--bogus'], CHECK_USAGE],
    [['check', '--base'], CHECK_USAGE],
    [['translate', '--bogus'], TRANSLATE_USAGE],
    [['bundle-inputs', '--bogus'], BUNDLE_INPUTS_USAGE],
    [['pseudo-scan', '--bogus'], PSEUDO_SCAN_USAGE],
    [['pseudo-scan', 'stray'], PSEUDO_SCAN_USAGE],
  ])('%j exits 2 with what was refused and then its usage on stderr', (argv, usage) => {
    const result = run(...argv);
    expect({ status: result.status, stdout: result.stdout }).toEqual({ status: 2, stdout: '' });
    const [refused, ...rest] = result.stderr.split('\n');
    expect(refused).toMatch(/^gco-i18n: (Unknown option '--bogus'|Option '--base <value>' argument missing|Unexpected argument 'stray')/);
    if (typeof usage === 'string') expect(rest.join('\n')).toBe(usage);
    else expect(rest.join('\n')).toMatch(usage);
  });
});

describe('gco-i18n translate, where a call or the agent itself fails', () => {
  /** The preload: the agent resolves to the module the test names, a harness package to a marker, and a vendor SDK to nothing at all. */
  const REGISTER = `import { registerHooks } from 'node:module';
registerHooks({
  resolve(specifier, context, next) {
    if (specifier === '@galanov-and-co/agent') return { url: process.env.GCO_I18N_TEST_AGENT, shortCircuit: true };
    const harness = /^@galanov-and-co\\/agent-(claude|codex)$/.exec(specifier);
    if (harness !== null) return { url: 'data:text/javascript,export const ' + harness[1] + ' = (options) => ({ id: "' + harness[1] + '", ...options });', shortCircuit: true };
    if (/^@(anthropic-ai|openai|earendil-works)\\//.test(specifier)) throw new Error('the test reached a vendor SDK: ' + specifier);
    return next(specifier, context);
  },
});
`;
  /** An agent with one `claude` and one `codex` model on every row, whose every run ends with an `auth` error. */
  const FAILING_CALL = `export const models = (rows) => Object.fromEntries(rows.map((row) => [row, { cells: [{ harness: 'claude', id: 'opus', effort: 'high' }, { harness: 'codex', id: 'gpt', effort: 'high' }] }]));
export const createAgent = () => ({
  run: () => ({
    kill: () => Promise.resolve(),
    async *[Symbol.asyncIterator]() {
      yield { type: 'error', kind: 'auth', message: 'claude is not logged in on a subscription' };
    },
  }),
});
`;
  /** An agent installed without one of its own dependencies: Node fails its import as it fails the real one's. */
  const MISSING_DEPENDENCY = `import '@galanov-and-co/agent-dependency-nobody-installs';
export const models = () => ({});
export const createAgent = () => ({});
`;

  /**
   * A `translate` run in a real process whose agent is the module `agent`: the preload puts it in the package's
   * place, and the only `claude` and `codex` on PATH are scripts that print a logged-in status. No harness is loaded
   * and no model is called.
   */
  function translateOn(agent: string): { status: number | null; stderr: string; module: string } {
    const dir = mkdtempSync(path.join(tmpdir(), 'gco-i18n-agent-double-'));
    try {
      const file = (name: string, text: string, mode = 0o644): string => {
        writeFileSync(path.join(dir, name), text, { mode });
        return path.join(dir, name);
      };
      mkdirSync(path.join(dir, 'bin'));
      file('bin/claude', '#!/bin/sh\necho \'{"loggedIn":true}\'\n', 0o755);
      file('bin/codex', "#!/bin/sh\necho 'Logged in using ChatGPT' >&2\n", 0o755);
      const module = file('agent.mjs', agent);
      const root = copyFixture('web-only');
      expect(run('sync', '--root', root).status).toBe(0);
      const flags = ['--go-ahead', 'owner-2026-10-09.a', '--max-calls', '8', '--max-output-tokens', '4000', '--only', 'fr', '--root', root];
      const result = spawnSync(process.execPath, ['--import', pathToFileURL(file('register.mjs', REGISTER)).href, CLI, 'translate', ...flags], {
        encoding: 'utf8',
        env: { PATH: path.join(dir, 'bin'), GCO_I18N_TEST_AGENT: pathToFileURL(module).href },
      });
      return { status: result.status, stderr: result.stderr, module };
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  }

  it('a call the agent ends with an error exits 2 with the model, the kind and the message', () => {
    const result = translateOn(FAILING_CALL);
    expect({ status: result.status, stderr: result.stderr }).toEqual({ status: 2, stderr: 'gco-i18n: claude opus: auth error: claude is not logged in on a subscription\n' });
  });

  it('an agent installed without one of its own dependencies exits 2 with what Node said, not with the install message', () => {
    const result = translateOn(MISSING_DEPENDENCY);
    expect(result.status).toBe(2);
    expect(result.stderr).toMatch(/^gco-i18n: Cannot find package '@galanov-and-co\/agent-dependency-nobody-installs' imported from .*agent\.mjs\n$/);
  });
});
