/**
 * `release-age-exceptions.mjs`: every third-party `minimumReleaseAgeExclude` entry pins exact versions and fails once
 * its publish time plus the file's `minimumReleaseAge` has passed. Each case runs against a fake registry and, for
 * `main --all`, a fake GitHub reader that answers from a table, as the REST API would.
 */

import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  check,
  isWorkspaceFile,
  main,
  parseEntry,
  PNPM_DEFAULT_AGE,
  readWorkspace,
  registryReader,
} from './release-age-exceptions.mjs';

const ORG = 'galanov-and-co';
const NOW = Date.parse('2026-12-13T00:00:00Z');
const DAY = 86_400_000;
const iso = (offsetDays: number) => new Date(NOW + offsetDays * DAY).toISOString();

const file = (entries: string[], age = 'minimumReleaseAge: 10080') =>
  `packages:\n  - "packages/*"\n${age}\nminimumReleaseAgeExclude:\n  # first party\n${entries
    .map((entry) => `  - '${entry}'`)
    .join('\n')}\noverrides:\n  ws@8: ^8.23.0\n`;

const times: Record<string, Record<string, string>> = {
  'fast-uri': { '3.1.9': iso(-10), '3.2.0': iso(-2) },
  '@scope/pkg': { '1.0.0': iso(-8), '1.0.1': iso(-1) },
};
const published = (name: string) => Promise.resolve(times[name] ?? null);

afterEach(() => vi.restoreAllMocks());

describe('readWorkspace', () => {
  it('reads the window and the block entries, quoted or bare, past comments', () => {
    expect(readWorkspace(file(['@galanov-and-co/*', 'fast-uri@3.2.0']))).toEqual({
      age: 10080,
      entries: ['@galanov-and-co/*', 'fast-uri@3.2.0'],
    });
    expect(readWorkspace('minimumReleaseAge: 2880 # two days\nminimumReleaseAgeExclude:\n  - a@1.0.0 # why\n')).toEqual({
      age: 2880,
      entries: ['a@1.0.0'],
    });
  });

  it("takes pnpm's default window when the file declares none, and no entries when it lists none", () => {
    expect(readWorkspace('packages:\n  - "a"\n')).toEqual({ age: PNPM_DEFAULT_AGE, entries: [] });
    expect(readWorkspace('minimumReleaseAgeExclude: []\n')).toEqual({ age: PNPM_DEFAULT_AGE, entries: [] });
  });

  it('reads items at the key\'s own column and a quoted key, as YAML does', () => {
    expect(readWorkspace('minimumReleaseAgeExclude:\n- a@1.0.0\n-  "b@2.0.0"\noverrides:\n  x: 1\n')).toEqual({
      age: PNPM_DEFAULT_AGE,
      entries: ['a@1.0.0', 'b@2.0.0'],
    });
    expect(readWorkspace('"minimumReleaseAge": 60\n\'minimumReleaseAgeExclude\':\n  - a@1.0.0\n')).toEqual({
      age: 60,
      entries: ['a@1.0.0'],
    });
  });

  it('reports a file it cannot read the way pnpm does', () => {
    expect(readWorkspace(file([], 'minimumReleaseAge: 7 days')).problem).toMatch(/integer minutes/);
    expect(readWorkspace('minimumReleaseAgeExclude: [a@1.0.0]\n').problem).toMatch(/block form/);
    expect(readWorkspace('minimumReleaseAgeExclude:\n  - a@1.0.0\n"minimumReleaseAgeExclude": []\n').problem).toMatch(/duplicate/);
    expect(readWorkspace(`${file([])}minimumReleaseAge: 1\n`).problem).toMatch(/duplicate/);
  });
});

describe('parseEntry', () => {
  it('reads exact versions, one or several, and drops build metadata', () => {
    expect(parseEntry('@scope/pkg@1.0.0 || 1.0.1+build.7')).toEqual({ name: '@scope/pkg', versions: ['1.0.0', '1.0.1'] });
    expect(parseEntry('nx@21.6.5-rc.1')).toEqual({ name: 'nx', versions: ['21.6.5-rc.1'] });
  });

  it('refuses names, globs and ranges', () => {
    for (const entry of ['react', '@expo/*', 'react-native-*@1.0.0', 'minimatch@^11.0.10', 'a@1.x']) {
      expect(parseEntry(entry)).toBeNull();
    }
  });
});

describe('check', () => {
  const run = (entries: string[]) => check({ files: [{ repo: 'repo', label: 'repo/pnpm-workspace.yaml', source: file(entries) }], published, now: NOW });

  it('passes the first-party glob and an exception still inside its window', async () => {
    const result = await run(['@galanov-and-co/*', 'fast-uri@3.2.0']);
    expect(result.errors).toEqual([]);
    expect(result.checked).toBe(1);
    expect(result.notes).toEqual([`repo/pnpm-workspace.yaml: \`fast-uri@3.2.0\` expires ${iso(5)}.`]);
  });

  it('fails a matured exception and names the instant it matured', async () => {
    const { errors } = await run(['@galanov-and-co/*', 'fast-uri@3.1.9']);
    expect(errors).toEqual([
      `repo/pnpm-workspace.yaml: \`fast-uri@3.1.9\` matured on ${iso(-3)} (publish time plus 10080 minutes). The gate admits it now: delete the entry.`,
    ]);
  });

  it('times a multi-version entry from its newest version', async () => {
    const { errors, notes } = await run(['@scope/pkg@1.0.0 || 1.0.1']);
    expect(errors).toEqual([]);
    expect(notes[0]).toContain(`expires ${iso(6)}`);
  });

  it('fails a non-exact entry and a version the registry does not know', async () => {
    const { errors } = await run(['@expo/*', 'fast-uri@9.9.9', 'gone@1.0.0']);
    expect(errors).toHaveLength(3);
    expect(errors[0]).toContain('`@expo/*` is not an exact version');
    expect(errors[1]).toContain('fast-uri@9.9.9 is not on the npm registry');
    expect(errors[2]).toContain('gone@1.0.0 is not on the npm registry');
  });

  it('fails a file it cannot read', async () => {
    const { errors } = await check({ files: [{ repo: 'r', label: 'r/x', source: 'minimumReleaseAgeExclude: [a@1.0.0]\n' }], published, now: NOW });
    expect(errors[0]).toMatch(/^r\/x: minimumReleaseAgeExclude is not in block form/);
  });
});

describe('registryReader', () => {
  it('reads each package once, encodes the scope, and treats 404 as unknown', async () => {
    const fetchImpl = vi.fn((url: string) =>
      Promise.resolve(
        url.endsWith('/missing')
          ? new Response('{}', { status: 404 })
          : new Response(JSON.stringify({ time: { '1.0.0': iso(0) } }), { status: 200 }),
      ),
    );
    const read = registryReader(fetchImpl as unknown as typeof fetch);
    expect(await read('@scope/pkg')).toEqual({ '1.0.0': iso(0) });
    await read('@scope/pkg');
    expect(await read('missing')).toBeNull();
    expect(fetchImpl.mock.calls.map(([url]) => url)).toEqual([
      'https://registry.npmjs.org/@scope%2fpkg',
      'https://registry.npmjs.org/missing',
    ]);
  });

  it('throws on any other failure, so the run reports it did not run', async () => {
    const read = registryReader(() => Promise.resolve(new Response('', { status: 503 })));
    await expect(read('a')).rejects.toThrow('npm registry answered 503 for a');
  });
});

describe('isWorkspaceFile', () => {
  it('takes workspace files at any depth and leaves fixtures out', () => {
    expect(isWorkspaceFile('pnpm-workspace.yaml')).toBe(true);
    expect(isWorkspaceFile('checks/pnpm-workspace.yaml')).toBe(true);
    expect(isWorkspaceFile('tools/x/tests/fixtures/gate/pnpm-workspace.yaml')).toBe(false);
    expect(isWorkspaceFile('a/flow-style.pnpm-workspace.yaml')).toBe(false);
  });
});

describe('main --all', () => {
  const content = (text: string) => ({ status: 200, body: { content: Buffer.from(text).toString('base64') } });
  const tree = (paths: string[]) => ({ status: 200, body: { truncated: false, tree: paths.map((p) => ({ type: 'blob', path: p })) } });
  const table: Record<string, { status: number; body: unknown }> = {
    '/installation/repositories?per_page=100&page=1': {
      status: 200,
      body: {
        repositories: [
          { name: 'gco-devkit', archived: false },
          { name: 'infra', archived: false },
          { name: 'old', archived: true },
          { name: 'empty', archived: false },
        ],
      },
    },
    [`/repos/${ORG}/gco-devkit/git/trees/HEAD?recursive=1`]: tree(['pnpm-workspace.yaml']),
    [`/repos/${ORG}/gco-devkit/contents/pnpm-workspace.yaml`]: content(file(['@galanov-and-co/*'])),
    [`/repos/${ORG}/infra/git/trees/HEAD?recursive=1`]: tree(['pnpm-workspace.yaml', 'tests/fixtures/pnpm-workspace.yaml', 'README.md']),
    [`/repos/${ORG}/infra/contents/pnpm-workspace.yaml`]: content(file(['@galanov-and-co/*', 'fast-uri@3.1.9'])),
    [`/repos/${ORG}/empty/git/trees/HEAD?recursive=1`]: { status: 409, body: null },
  };
  const get = (request: string) => Promise.resolve(table[request] ?? { status: 404, body: null });

  it('reads every live repository and fails on a matured exception', async () => {
    const log = vi.spyOn(console, 'log').mockImplementation(() => undefined);
    expect(await main(['--all'], { ORG }, get, '.', published)).toBe(1);
    const lines = log.mock.calls.map(([line]) => String(line));
    expect(lines[0]).toMatch(/^::error title=Release-age exception::infra\/pnpm-workspace.yaml: `fast-uri@3.1.9` matured on /);
    // The annotation escapes `%` as `%25`; GitHub decodes it back when it shows the link.
    expect(lines[0]).toContain(
      `Open issues naming it: https://github.com/${ORG}/infra/issues?q=is%253Aopen%2520%2522fast-uri%25403.1.9%2522`,
    );
    expect(lines.at(-1)).toBe('Checked 1 third-party release-age exception(s) in 2 workspace file(s): 1 problem(s).');
  });

  it('stops with no verdict when a file tree is truncated', async () => {
    const truncated: Record<string, { status: number; body: unknown }> = { ...table, [`/repos/${ORG}/infra/git/trees/HEAD?recursive=1`]: { status: 200, body: { truncated: true, tree: [] } } };
    const read = (request: string) => Promise.resolve(truncated[request] ?? { status: 404, body: null });
    await expect(main(['--all'], { ORG }, read, '.', published)).rejects.toThrow('truncated');
  });

  it('stops with no verdict when a repository cannot be read, or gco-devkit was not read', async () => {
    const denied: Record<string, { status: number; body: unknown }> = {
      ...table,
      [`/repos/${ORG}/infra/git/trees/HEAD?recursive=1`]: { status: 404, body: null },
    };
    const readDenied = (request: string) => Promise.resolve(denied[request] ?? { status: 404, body: null });
    await expect(main(['--all'], { ORG }, readDenied, '.', published)).rejects.toThrow('cannot list galanov-and-co/infra: HTTP 404');
    const none = (request: string) =>
      Promise.resolve(
        request.startsWith('/installation/repositories') ? { status: 200, body: {} } : { status: 404, body: null },
      );
    await expect(main(['--all'], { ORG }, none, '.', published)).rejects.toThrow('read no gco-devkit/pnpm-workspace.yaml');
  });

  it('refuses a run with no mode, or --all with no token or org', async () => {
    vi.spyOn(console, 'log').mockImplementation(() => undefined);
    expect(await main([], { ORG }, get, '.', published)).toBe(2);
    expect(await main(['--all'], {}, get, '.', published)).toBe(2);
  });
});
