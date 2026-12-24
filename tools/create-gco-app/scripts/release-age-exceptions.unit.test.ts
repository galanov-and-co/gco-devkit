/**
 * The release-age exceptions: the one reader in `.github/actions/release-age-exceptions` (the pull-request check and
 * the cleanup) and the weekly script that asks it about every repository. No case reaches the network.
 */
import { execFileSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { main as weekly } from './release-age-exceptions.mjs';

interface Entry {
  readonly entry: string;
  readonly name: string;
  readonly version: string;
  readonly line: number;
}
type Published = (name: string) => Promise<Record<string, string>>;
interface Reader {
  readonly isWorkspaceFile: (file: string) => boolean;
  readonly read: (source: string) => {
    entries: Entry[];
    problems: { line: number; message: string }[];
  };
  readonly main: (argv: string[], cwd: string, published: Published) => Promise<number>;
  readonly remove: (source: string, expired: Entry[]) => string;
}

const READER = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  '../../../.github/actions/release-age-exceptions/release-age-exceptions.mjs',
);
const { isWorkspaceFile, main, read, remove } = (await import(
  pathToFileURL(READER).href
)) as Reader;

const DAY = 86_400_000;
const daysAgo = (days: number) => new Date(Date.now() - days * DAY).toISOString();
const times: Record<string, Record<string, string>> = {
  old: { '1.0.0': daysAgo(8), '1.1.0': daysAgo(9) },
  '@scope/new': { '2.0.0': daysAgo(6) },
};
const published: Published = (name) => Promise.resolve(times[name] ?? {});

const file = (...items: string[]) =>
  [
    'minimumReleaseAge: 10080',
    'minimumReleaseAgeExclude:',
    ...items,
    'overrides:',
    '  ws@8: ^8.23.0',
    '',
  ].join('\n');
const FIRST_PARTY = '  - "@galanov-and-co/*"';

let dir: string;
let log: string[];
beforeEach(() => {
  dir = mkdtempSync(path.join(tmpdir(), 'release-age-'));
  log = [];
  vi.spyOn(console, 'log').mockImplementation((line: string) => void log.push(line));
});
afterEach(() => {
  rmSync(dir, { recursive: true, force: true });
  vi.restoreAllMocks();
});

describe('read', () => {
  it('accepts exact versions, quoted or bare, one per line, and the first-party glob', () => {
    const { entries, problems } = read(
      file(
        FIRST_PARTY,
        '  # why',
        '  - old@1.0.0 # note',
        "  - '@scope/new@2.0.0-rc.1'",
        '  - old@1.1.0',
      ),
    );
    expect(problems).toEqual([]);
    expect(entries.map(({ name, version, line }) => [name, version, line])).toEqual([
      ['old', '1.0.0', 4],
      ['@scope/new', '2.0.0-rc.1', 5],
      ['old', '1.1.0', 6],
    ]);
  });

  it.each([
    ['a bare name', '  - react'],
    ['a glob', '  - "@expo/*"'],
    ['a range', '  - minimatch@^11.0.10'],
    ['two versions on one line', '  - old@1.0.0 || 1.1.0'],
    ['an unclosed quote', '  - "old@1.0.0'],
    ['a line that is no item', '  old@1.0.0'],
  ])('refuses %s, naming its line and the form to use', (_what, item) => {
    const { problems } = read(file(FIRST_PARTY, item));
    expect(problems).toHaveLength(1);
    expect(problems[0]?.line).toBe(3);
    expect(problems[0]?.message).toContain(item.trim());
    expect(problems[0]?.message).toContain('- name@x.y.z');
  });

  it.each([
    ['no window', 'packages: []\n'],
    ['another window', 'minimumReleaseAge: 1440\n'],
    ['two windows', 'minimumReleaseAge: 10080\n"minimumReleaseAge": 0\n'],
    ['a flow list', 'minimumReleaseAge: 10080\nminimumReleaseAgeExclude: [old@1.0.0]\n'],
    ['an explicit key', 'minimumReleaseAge: 10080\n? minimumReleaseAgeExclude\n: - react\n'],
    ['a tagged key', 'minimumReleaseAge: 10080\n!!str minimumReleaseAgeExclude:\n  - react\n'],
    ['a lenient gate', 'minimumReleaseAge: 10080\nminimumReleaseAgeStrict: false\n'],
    ['two lists', `${file(FIRST_PARTY)}"minimumReleaseAgeExclude":\n  - react\n`],
  ])('refuses %s', (_what, source) => {
    expect(read(source).problems).toHaveLength(1);
  });
});

const TEMPLATE = 'tools/create-gco-app/templates/root/pnpm-workspace.yaml.eta';

it('reads the scaffold template with the workspace files, and leaves test fixtures out', () => {
  expect(['pnpm-workspace.yaml', 'a/pnpm-workspace.yaml', TEMPLATE].every(isWorkspaceFile)).toBe(
    true,
  );
  expect(
    [
      'a/fixtures/b/pnpm-workspace.yaml',
      'pnpm-workspace.yaml.eta',
      'templates/root/pnpm-workspace.yaml.eta',
    ].some(isWorkspaceFile),
  ).toBe(false);
});

it('reads the shipped scaffold template, and leaves it a template with no exception once each one expires', () => {
  const source = readFileSync(
    path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../..', TEMPLATE),
    'utf8',
  );
  const { entries, problems } = read(source);
  expect(problems).toEqual([]);
  const after = remove(source, entries);
  expect(read(after)).toEqual({ entries: [], problems: [] });
  // Only the entries and the comments above them go: every other line, eta tags included, stays as it was.
  const removed = source.split('\n').filter((line) => !after.split('\n').includes(line));
  expect(removed.every((line) => /^ {2}(#|- )/.test(line))).toBe(true);
  expect(after.trimEnd().endsWith("  - '@galanov-and-co/*'")).toBe(true);
});

describe('the action script', () => {
  const run = async (source: string, ...argv: string[]) => {
    const workspace = path.join(dir, 'pnpm-workspace.yaml');
    writeFileSync(workspace, source);
    execFileSync('git', ['init', '-q'], { cwd: dir });
    execFileSync('git', ['add', 'pnpm-workspace.yaml'], { cwd: dir });
    return { code: await main(argv, dir, published), after: readFileSync(workspace, 'utf8') };
  };

  it('names the file, line and entry of a wrong form, and asks nothing of the registry', async () => {
    expect(await main([], dir, published).catch(() => 'no repository')).toBe('no repository');
    const { code } = await run(file(FIRST_PARTY, '  - react'));
    expect(code).toBe(1);
    expect(log[0]).toMatch(
      /^::error .*file=pnpm-workspace\.yaml,line=4::pnpm-workspace\.yaml: .*`- react`/,
    );
    expect((await run(file('  - unknown@1.0.0'))).code).toBe(0);
  });

  it('deletes what has expired, with a comment that is left with no entry, and nothing else', async () => {
    const { code, after } = await run(
      file(
        FIRST_PARTY,
        '  # gone',
        '  - old@1.0.0',
        '  - old@1.1.0',
        '  # kept',
        '  - "@scope/new@2.0.0"',
      ),
      '--fix',
    );
    expect(code).toBe(0);
    expect(after).toBe(file(FIRST_PARTY, '  # kept', '  - "@scope/new@2.0.0"'));
  });

  it('keeps a comment that still has an entry under it', async () => {
    const { after } = await run(
      file('  # both', '  - old@1.0.0', '', '  - "@scope/new@2.0.0"'),
      '--fix',
    );
    expect(after).toBe(file('  # both', '', '  - "@scope/new@2.0.0"'));
  });

  it('throws on a version npm does not know', async () => {
    await expect(run(file('  - old@9.9.9'), '--fix')).rejects.toThrow(
      'old@9.9.9 is not on the npm registry',
    );
  });
});

describe('the weekly script', () => {
  it('lists the repositories to clean, and fails on the one it cannot read without dropping the rest', async () => {
    const sources: Record<string, string> = {
      'gco-devkit': file(FIRST_PARTY, '  - "@scope/new@2.0.0"'),
      broken: file('  - react'),
      stale: file('  - old@1.0.0'),
    };
    const get = (url: string) => {
      if (url.startsWith('/installation')) {
        return Promise.resolve({
          status: 200,
          body: {
            repositories: [...Object.keys(sources), 'empty'].map((name) => ({
              name,
              archived: false,
            })),
          },
        });
      }
      const [, , , repo = '', ...rest] = url.split('/');
      if (repo === 'empty') return Promise.resolve({ status: 409, body: null });
      const body = rest.join('/').startsWith('git/trees')
        ? { truncated: false, tree: [{ type: 'blob', path: 'pnpm-workspace.yaml' }] }
        : { content: Buffer.from(sources[repo] ?? '').toString('base64') };
      return Promise.resolve({ status: 200, body });
    };
    const output = path.join(dir, 'output');
    expect(await weekly({ ORG: 'org', GITHUB_OUTPUT: output }, get, published)).toBe(1);
    expect(readFileSync(output, 'utf8')).toBe('repositories=["stale"]\n');
    expect(log.filter((line) => line.startsWith('::error')).join('\n')).toMatch(
      /^::error [^\n]*::broken: pnpm-workspace\.yaml:3: [^\n]*`- react`[^\n]*$/,
    );
  });
});
