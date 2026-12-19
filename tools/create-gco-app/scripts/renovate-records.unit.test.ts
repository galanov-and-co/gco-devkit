/**
 * `renovate-records.mjs`: what the records workflows may push onto a Renovate branch, and how.
 *
 * Every case runs the script as CI does, under plain `node`, against real repositories in a temporary directory: a
 * bare repository stands in for GitHub, and a clone of it for the job's checkout. A recording `git` shim first on
 * `PATH` logs each git call's arguments and environment before it runs the real git, so the credential, index and
 * allowlist properties are read from the calls the script made, not from its text. The shim can also fail a `fetch`,
 * a `push` or an `ls-remote` the way GitHub would. A stand-in npm registry, a child process serving fixed `wrangler`
 * and `@cloudflare/vitest-plugin` documents and logging each request, answers the compat date's registry reads.
 */

import { execFileSync, spawn, spawnSync, type ChildProcess } from 'node:child_process';
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { createHash } from 'node:crypto';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { parse as parseYaml, stringify as stringifyYaml } from 'yaml';
import { DEVKIT_ROOT } from '../acceptance/harness/devkit-root.js';
import { CATALOG_PATH as CATALOG_FILE } from './release-gate.mjs';
import {
  BOT_EMAIL,
  BOT_NAME,
  CLEANUP_BRANCH,
  catalogVersion,
  catalogWrangler,
  COMPAT_DATE,
  PUSH_TOKEN_VAR,
  READ_TOKEN_VAR,
  RECORDS_MAP,
  REGISTRY_VAR,
  SCAFFOLD_LIST,
} from './renovate-records.mjs';

const SCRIPT = path.join(import.meta.dirname, 'renovate-records.mjs');
const REAL_GIT = execFileSync('/bin/sh', ['-c', 'command -v git'], { encoding: 'utf8' }).trim();
const BRANCH = 'renovate/npm-non-major';
const INVENTORY = 'tools/create-gco-app/acceptance/inventory/inventory.json';
const READ_TOKEN = 'ghs_readTOKENreadTOKENreadTOKENread0001';
const PUSH_TOKEN = 'ghs_pushTOKENpushTOKENpushTOKENpush0002';
const header = (token: string) => Buffer.from(`x-access-token:${token}`).toString('base64');

const scratch = mkdtempSync(path.join(tmpdir(), 'cga-renovate-records-unit-'));
afterAll(() => rmSync(scratch, { recursive: true, force: true }));

const SHIM_DIR = path.join(scratch, 'shim');
const GLOBAL_CONFIG = path.join(scratch, 'gitconfig');
let seedBare = '';

/** The fixture's own git, never through the shim. */
function realGit(cwd: string, args: string[], env: NodeJS.ProcessEnv = {}): string {
  return execFileSync(REAL_GIT, args, {
    cwd,
    encoding: 'utf8',
    env: { ...process.env, GIT_CONFIG_GLOBAL: GLOBAL_CONFIG, GIT_CONFIG_NOSYSTEM: '1', ...env },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
}

const SHIM = `#!/bin/bash
{
  printf 'CALL\\0%s\\0%s\\0' "$PWD" "$#"
  for a in "$@"; do printf '%s\\0' "$a"; done
  env -0
  printf 'END\\0'
} >> "$SHIM_LOG"
if [ "$1" = fetch ] && [ -n "$SHIM_FAIL_FETCH" ]; then
  echo "fatal: unable to access 'https://github.com/galanov-and-co/gco-devkit.git/': Could not resolve host: github.com" >&2
  exit 128
fi
if [ "$1" = push ] && [ -n "$SHIM_FAIL_PUSH" ]; then
  echo "remote: Permission to galanov-and-co/gco-devkit.git denied to galanov-and-co-bot[bot]." >&2
  echo "fatal: unable to access 'https://github.com/galanov-and-co/gco-devkit.git/': The requested URL returned error: 403" >&2
  exit 128
fi
if [ "$1" = ls-remote ] && [ -n "$SHIM_FAIL_LS_REMOTE" ]; then
  echo "fatal: unable to access 'https://github.com/galanov-and-co/gco-devkit.git/': Failed to connect to github.com port 443" >&2
  exit 128
fi
exec "$REAL_GIT" "$@"
`;

/** A scaffold-list item path for each generated name, and two no source renders. */
function itemPathFor(name: string): string {
  return name.includes('/') || name === 'package.json' || name === 'pnpm-workspace.yaml' ? name : `server/api/${name}`;
}
const GENERATED_NAMES = [...new Set(RECORDS_MAP.flatMap((row) => row.generated))];
const UNMAPPED_ITEM = 'README.md';
const EXECUTABLE_ITEM = 'scripts/run.sh';
/** A worker's `wrangler.toml`, which renders the compat date and no mapped source. */
const WRANGLER_ITEM = 'server/edge/wrangler.toml';

const PNPM_SOURCE = 'tools/create-gco-app/dependencies/pnpm/pnpm-workspace.yaml';
const DOCKERFILE_SOURCE = 'tools/create-gco-app/templates/components/website/Dockerfile.eta';

/** The `wrangler` releases the stand-in registry knows, and the `workerd` each depends on (`null`: none). */
const RELEASES: Record<string, string | null> = {
  '4.1.0': '1.20260101.1',
  '4.2.0': '1.20260215.3',
  '4.3.0': 'latest',
  '4.4.0': null,
};
const SEED_WRANGLER = '4.1.0';

/** The `@cloudflare/vitest-plugin` releases the stand-in registry knows, and the `wrangler` each pins. */
const PLUGINS: Record<string, string> = {
  '0.1.0': '4.1.0',
  '0.2.0': '4.2.0',
  '0.3.0': '4.3.0',
  '0.4.0': '4.4.0',
};
/** The plugin release that pins `wrangler`: the catalog's when the two agree. */
const pluginFor = (wrangler: string) => Object.keys(PLUGINS).find((plugin) => PLUGINS[plugin] === wrangler)!;
const PLUGIN_PATH = (version: string) => `/@cloudflare%2fvitest-plugin/${version}`;

/**
 * The catalog as create-gco-app writes it: `wrangler` and the vitest-plugin in the top-level `catalog:`, a column-0
 * comment inside it, another `wrangler` in a named catalog.
 */
const catalogText = (wrangler: string, tag: string, plugin = pluginFor(wrangler)) =>
  `catalog:\n  '@cloudflare/vitest-plugin': ${plugin}\n# the edge runtime\n  hono: 4.0.0\n  wrangler: ${wrangler}\n\n` +
  `catalogs:\n  older:\n    wrangler: 3.0.0\n# ${tag}\n`;

/** The compat date record for `wrangler`, as the write side renders it, with `fields` replacing or adding fields. */
function compatRecord(wrangler: string, fields: Record<string, string> = {}): string {
  const workerd = RELEASES[wrangler]!;
  const date = workerd.replace(/^1\.(\d{4})(\d{2})(\d{2})\.\d+$/, '$1-$2-$3');
  return `${JSON.stringify({ compatibilityDate: date, wrangler, workerd, ...fields }, null, 2)}\n`;
}

type Items = [string, string, string][];

function baseItems(): Items {
  const hash = (seed: string) => createHash('sha256').update(seed).digest('hex');
  const items: Items = GENERATED_NAMES.map((name) => [itemPathFor(name), '100644', hash(name)]);
  items.push(
    [UNMAPPED_ITEM, '100644', hash(UNMAPPED_ITEM)],
    [EXECUTABLE_ITEM, '100755', hash(EXECUTABLE_ITEM)],
    [WRANGLER_ITEM, '100644', hash(WRANGLER_ITEM)],
  );
  return items.sort((a, b) => a[0].localeCompare(b[0]));
}

function renderList(items: Items): string {
  return `${JSON.stringify({ scenario: items.map((item) => item.join(' ')) }, null, 2)}\n`;
}

const newHash = (old: string) => createHash('sha256').update(`moved ${old}`).digest('hex');

function setHash(items: Items, itemPath: string): Items {
  const found = items.find((item) => item[0] === itemPath);
  if (!found) throw new Error(`no fixture item ${itemPath}`);
  return items.map((item) => (item[0] === itemPath ? [item[0], item[1], newHash(item[2])] : item));
}

const REGISTRY_LOG = path.join(scratch, 'registry.log');
const REGISTRY_SERVER = `
const { appendFileSync } = require('node:fs');
const releases = JSON.parse(process.env.RELEASES);
const plugins = JSON.parse(process.env.PLUGINS);
require('node:http')
  .createServer((request, response) => {
    appendFileSync(process.env.REGISTRY_LOG, request.url + '\\n');
    const version = /^\\/wrangler\\/([^/]+)$/.exec(request.url)?.[1];
    const plugin = /^\\/@cloudflare%2fvitest-plugin\\/([^/]+)$/.exec(request.url)?.[1];
    let document;
    if (version in releases) {
      const workerd = releases[version];
      document = { name: 'wrangler', version, dependencies: workerd === null ? {} : { workerd } };
    } else if (plugin in plugins) {
      document = { name: '@cloudflare/vitest-plugin', version: plugin, dependencies: { wrangler: plugins[plugin] } };
    } else {
      response.writeHead(404).end('{}');
      return;
    }
    response.writeHead(200, { 'content-type': 'application/json' });
    response.end(JSON.stringify(document));
  })
  .listen(0, '127.0.0.1', function () {
    console.log(this.address().port);
  });
`;
let registryServer: ChildProcess | undefined;
let registryUrl = '';
afterAll(() => registryServer?.kill());

/** The registry paths requested since the log was last read. */
function registryRequests(): string[] {
  if (!existsSync(REGISTRY_LOG)) return [];
  const lines = readFileSync(REGISTRY_LOG, 'utf8').split('\n').filter((line) => line !== '');
  writeFileSync(REGISTRY_LOG, '');
  return lines;
}

beforeAll(async () => {
  registryServer = spawn(process.execPath, ['-e', REGISTRY_SERVER], {
    env: { ...process.env, RELEASES: JSON.stringify(RELEASES), PLUGINS: JSON.stringify(PLUGINS), REGISTRY_LOG },
    stdio: ['ignore', 'pipe', 'inherit'],
  });
  const port = await new Promise<string>((resolve, reject) => {
    registryServer!.once('error', reject);
    registryServer!.stdout!.once('data', (chunk: Buffer) => resolve(chunk.toString().trim()));
  });
  registryUrl = `http://127.0.0.1:${port}`;
});

beforeAll(() => {
  mkdirSync(SHIM_DIR);
  writeFileSync(path.join(SHIM_DIR, 'git'), SHIM);
  chmodSync(path.join(SHIM_DIR, 'git'), 0o755);
  // `maintenance.auto = false`: from git 2.54 a commit or push starts a detached `git maintenance run --auto` whose
  // repack writes into `.git/objects` after the command has returned, racing the deletion of the case's repositories.
  writeFileSync(
    GLOBAL_CONFIG,
    '[user]\n\tname = Fixture\n\temail = fixture@example.invalid\n[init]\n\tdefaultBranch = main\n[advice]\n\tdetachedHead = false\n' +
      '[maintenance]\n\tauto = false\n',
  );
  const seed = path.join(scratch, 'seed');
  mkdirSync(seed);
  realGit(seed, ['init', '-q', '-b', 'main']);
  for (const row of RECORDS_MAP) write(seed, row.source, `${row.source} v1\n`);
  write(seed, PNPM_SOURCE, catalogText(SEED_WRANGLER, 'v1'));
  write(seed, COMPAT_DATE.source, compatRecord(SEED_WRANGLER));
  write(seed, SCAFFOLD_LIST, renderList(baseItems()));
  write(seed, INVENTORY, '{\n  "tests": []\n}\n');
  write(seed, 'other.txt', 'unmapped\n');
  realGit(seed, ['add', '-A']);
  realGit(seed, ['commit', '-q', '-m', 'main']);
  seedBare = path.join(scratch, 'seed.git');
  realGit(scratch, ['clone', '-q', '--bare', seed, seedBare]);
});

function write(root: string, file: string, content: string): void {
  mkdirSync(path.dirname(path.join(root, file)), { recursive: true });
  writeFileSync(path.join(root, file), content);
}

interface Fixture {
  readonly root: string;
  readonly remote: string;
  readonly work: string;
  readonly head: string;
  readonly mainSha: string;
}

/**
 * A remote whose `BRANCH` is `main` plus a commit changing `sources` (an orphan commit when `orphan`). A changed
 * catalog pins `wrangler`, the seed's unless the case names another, and the vitest-plugin that agrees with it unless
 * the case names another `plugin`.
 */
function fixture(
  sources: readonly string[],
  options: { orphan?: boolean; wrangler?: string; plugin?: string } = {},
): Fixture {
  const root = mkdtempSync(path.join(scratch, 'case-'));
  const remote = path.join(root, 'remote.git');
  realGit(root, ['clone', '-q', '--bare', seedBare, remote]);
  const work = path.join(root, 'work');
  realGit(root, ['clone', '-q', remote, work]);
  const mainSha = realGit(work, ['rev-parse', 'HEAD']).trim();
  realGit(work, options.orphan ? ['checkout', '-q', '--orphan', BRANCH] : ['checkout', '-q', '-b', BRANCH]);
  for (const source of sources) {
    const wrangler = options.wrangler ?? SEED_WRANGLER;
    write(work, source, source === PNPM_SOURCE ? catalogText(wrangler, 'v2', options.plugin ?? pluginFor(wrangler)) : `${source} v2\n`);
  }
  if (sources.length === 0) write(work, 'other.txt', 'unmapped v2\n');
  realGit(work, ['add', '-A']);
  realGit(work, ['commit', '-q', '-m', 'chore(deps): update']);
  realGit(work, ['push', '-q', 'origin', BRANCH]);
  return { root, remote, work, head: realGit(work, ['rev-parse', 'HEAD']).trim(), mainSha };
}

/**
 * The write run's artifact: the records' `git diff` after `edit` changed the work tree at the head, and, when
 * `claim`, a file in the artifact saying the write job's own check passed, which the push side must not read.
 */
function artifact(f: Fixture, edit: (work: string) => void, claim = false): string {
  const dir = mkdtempSync(path.join(f.root, 'artifact-'));
  edit(f.work);
  writeFileSync(path.join(dir, 'records.diff'), realGit(f.work, ['diff', '--full-index', '--binary']));
  if (claim) writeFileSync(path.join(dir, 'write-check.txt'), 'Approved: the write job passed every check\n');
  realGit(f.work, ['reset', '-q', '--hard']);
  chmodSync(path.join(f.work, SCAFFOLD_LIST), 0o644);
  chmodSync(path.join(f.work, COMPAT_DATE.source), 0o644);
  return path.join(dir, 'records.diff');
}

const editItems = (change: (items: Items) => Items) => (work: string) =>
  write(work, SCAFFOLD_LIST, renderList(change(baseItems())));

/** Each checkout's fixture head, the `HEAD_SHA` a run there gets unless the case passes another. */
const heads = new Map<string, string>();

/** The job's checkout: a full clone (every branch), or main alone, or a depth-1 clone. */
function ciClone(f: Fixture, shape: 'full' | 'main-only' | 'depth-1' = 'full'): string {
  const ci = path.join(f.root, `ci-${shape}`);
  const args =
    shape === 'full'
      ? ['clone', '-q', `file://${f.remote}`, ci]
      : shape === 'main-only'
        ? ['clone', '-q', '--single-branch', '--branch', 'main', `file://${f.remote}`, ci]
        : ['clone', '-q', '--depth', '1', '--no-single-branch', `file://${f.remote}`, ci];
  realGit(f.root, args);
  heads.set(ci, f.head);
  return ci;
}

interface Call {
  readonly cwd: string;
  readonly args: string[];
  readonly env: Record<string, string>;
}

interface Run {
  readonly status: number | null;
  readonly stdout: string;
  readonly stderr: string;
  readonly calls: Call[];
  readonly outputs: Record<string, string>;
  readonly index: string;
}

function readCalls(log: string): Call[] {
  if (!existsSync(log)) return [];
  const parts = readFileSync(log, 'utf8').split('\0');
  const calls: Call[] = [];
  let i = 0;
  while (i < parts.length && parts[i] === 'CALL') {
    const cwd = parts[i + 1]!;
    const count = Number(parts[i + 2]);
    const args = parts.slice(i + 3, i + 3 + count);
    i += 3 + count;
    const env: Record<string, string> = {};
    while (parts[i] !== 'END') {
      const entry = parts[i]!;
      const eq = entry.indexOf('=');
      env[entry.slice(0, eq)] = entry.slice(eq + 1);
      i++;
    }
    i++;
    calls.push({ cwd, args, env });
  }
  return calls;
}

/** Runs the script in `cwd` as the workflow does, with inherited git configuration it must neither drop nor pass on. */
function run(cwd: string, argv: string[], env: Record<string, string> = {}): Run {
  const root = mkdtempSync(path.join(path.dirname(cwd), 'run-'));
  const log = path.join(root, 'git.log');
  const outputFile = path.join(root, 'github-output');
  writeFileSync(outputFile, '');
  const runnerTemp = path.join(root, 'runner-temp');
  mkdirSync(runnerTemp);
  const result = spawnSync(process.execPath, [SCRIPT, ...argv], {
    cwd,
    encoding: 'utf8',
    env: {
      PATH: `${SHIM_DIR}:${process.env['PATH'] ?? ''}`,
      HOME: root,
      REAL_GIT,
      SHIM_LOG: log,
      RUNNER_TEMP: runnerTemp,
      GITHUB_OUTPUT: outputFile,
      [READ_TOKEN_VAR]: READ_TOKEN,
      [PUSH_TOKEN_VAR]: PUSH_TOKEN,
      GIT_CONFIG_GLOBAL: GLOBAL_CONFIG,
      GIT_CONFIG_NOSYSTEM: '1',
      GIT_CONFIG_COUNT: '1',
      GIT_CONFIG_KEY_0: 'renovaterecords.inheritedpair',
      GIT_CONFIG_VALUE_0: 'inherited',
      GIT_CONFIG_PARAMETERS: "'renovaterecords.inheritedparameter'='inherited'",
      HEAD_SHA: heads.get(cwd) ?? '',
      [REGISTRY_VAR]: registryUrl,
      ...env,
    },
  });
  const outputs: Record<string, string> = {};
  for (const line of readFileSync(outputFile, 'utf8').split('\n')) {
    const eq = line.indexOf('=');
    if (eq > 0) outputs[line.slice(0, eq)] = line.slice(eq + 1);
  }
  const calls = readCalls(log);
  const run = {
    status: result.status,
    stdout: result.stdout,
    stderr: result.stderr,
    calls,
    outputs,
    index: path.join(runnerTemp, 'renovate-records.index'),
  };
  assertCallInvariants(run, argv[0]!, cwd);
  return run;
}

const ALLOWLIST: Record<string, readonly string[]> = {
  changed: ['rev-parse', 'merge-base', 'diff', 'cat-file'],
  check: ['rev-parse', 'merge-base', 'diff', 'cat-file', 'fetch', 'read-tree', 'apply', 'write-tree'],
  push: ['rev-parse', 'merge-base', 'diff', 'diff-tree', 'cat-file', 'ls-remote', 'commit-tree', 'push'],
};

/** Which subcommands may carry each token. */
const TOKEN_CALLS = { read: ['fetch', 'ls-remote'], push: ['push'] } as const;

function readsIndex(call: Call): boolean {
  const [sub, ...rest] = call.args;
  return (
    sub === 'read-tree' ||
    sub === 'apply' ||
    sub === 'write-tree' ||
    (sub === 'diff' && rest.includes('--cached')) ||
    (sub === 'cat-file' && rest.some((arg) => arg.startsWith(':')))
  );
}

/** What every run must hold, whatever its outcome: checked on every call the script made. */
function assertCallInvariants(result: Run, command: string, cwd: string): void {
  const allowed = ALLOWLIST[command] ?? [];
  for (const call of result.calls) {
    const label = call.args.join(' ');
    // The subcommand first: no `-c`, `-C`, `--git-dir` or `--work-tree` before it.
    expect(call.args[0], label).not.toMatch(/^-/);
    expect(allowed, `${command} ran git ${label}`).toContain(call.args[0]);

    for (const [kind, token] of [
      ['read', READ_TOKEN],
      ['push', PUSH_TOKEN],
    ] as const) {
      const forms = [token, header(token)];
      const values = Object.entries(call.env).map(([name, value]) => `${name}=${value}`);
      const carries = forms.some((form) => values.some((value) => value.includes(form)));
      const may = (TOKEN_CALLS[kind] as readonly string[]).includes(call.args[0]!);
      if (!may) expect(carries, `${kind} token in the environment of git ${label}`).toBe(false);
      else {
        // A token call carries exactly its own token's header.
        const other = kind === 'read' ? PUSH_TOKEN : READ_TOKEN;
        expect(values.some((value) => value.includes(header(other))), label).toBe(false);
      }
      for (const form of forms) expect(call.args.some((arg) => arg.includes(form)), label).toBe(false);
    }
    expect(call.env[READ_TOKEN_VAR], label).toBeUndefined();
    expect(call.env[PUSH_TOKEN_VAR], label).toBeUndefined();

    const carriesHeader = Object.values(call.env).some((value) => value.startsWith('AUTHORIZATION: basic '));
    if (carriesHeader) {
      expect(call.env['GIT_CONFIG_COUNT'], label).toBe('2');
      expect(call.env['GIT_CONFIG_KEY_0'], label).toBe('credential.helper');
      expect(call.env['GIT_CONFIG_VALUE_0'], label).toBe('');
      expect(call.env['GIT_CONFIG_KEY_1'], label).toBe('http.https://github.com/.extraheader');
      expect(call.env['GIT_TERMINAL_PROMPT'], label).toBe('0');
    }
    expect(call.env['GIT_CONFIG_NOSYSTEM'], label).toBe('1');
    expect(call.env['GIT_CONFIG_GLOBAL'], label).toBe(GLOBAL_CONFIG);
    expect(call.env['GIT_CONFIG_PARAMETERS'], label).toBeUndefined();
    expect(Object.values(call.env), label).not.toContain('renovaterecords.inheritedpair');
    expect(Object.values(call.env), label).not.toContain('inherited');
    if (readsIndex(call)) expect(call.env['GIT_INDEX_FILE'], label).toBe(result.index);
  }
  const config = readFileSync(path.join(cwd, '.git', 'config'), 'utf8');
  for (const token of [READ_TOKEN, PUSH_TOKEN]) {
    expect(config).not.toContain(token);
    expect(config).not.toContain(header(token));
  }
}

const subcommands = (result: Run) => result.calls.map((call) => call.args[0]);
const remoteCalls = (result: Run) =>
  result.calls.filter((call) => ['fetch', 'ls-remote', 'push'].includes(call.args[0]!));

function expectApproved(result: Run, f: Fixture, ci: string): string {
  expect(result.status, result.stderr).toBe(0);
  const tree = result.outputs['tree'];
  expect(tree).toMatch(/^[0-9a-f]{40}$/);
  for (const sub of ['read-tree', 'apply', 'write-tree']) expect(subcommands(result)).toContain(sub);
  // The approved tree differs from the head commit in the scaffold list alone.
  const raw = realGit(ci, ['diff-tree', '-r', '--name-only', f.head, tree!]).trim();
  expect(raw).toBe(SCAFFOLD_LIST);
  return tree!;
}

function expectRefused(result: Run, pattern: RegExp): void {
  expect(result.status).not.toBe(0);
  expect(result.stderr).toMatch(pattern);
  expect(result.outputs['tree']).toBeUndefined();
}

describe('check: what may be pushed', () => {
  it('approves a catalog-only hash change, with no remote call', () => {
    const f = fixture([PNPM_SOURCE]);
    const diff = artifact(f, editItems((items) => setHash(items, 'pnpm-workspace.yaml')));
    const ci = ciClone(f);
    const result = run(ci, ['check', '--diff', diff]);
    expectApproved(result, f, ci);
    expect(result.outputs['mapped']).toBe('true');
    expect(remoteCalls(result)).toEqual([]);
  });

  it.each(RECORDS_MAP.map((row) => [row.source, row.generated] as const))(
    'approves the mapped change of %s',
    (source, generated) => {
      const f = fixture([source]);
      const diff = artifact(
        f,
        editItems((items) => generated.reduce((acc, name) => setHash(acc, itemPathFor(name)), items)),
      );
      const ci = ciClone(f);
      expectApproved(run(ci, ['check', '--diff', diff]), f, ci);
    },
  );

  const refusals: [string, (work: string) => void, RegExp][] = [
    [
      'an inventory.json hunk',
      (work) => {
        editItems((items) => setHash(items, 'pnpm-workspace.yaml'))(work);
        write(work, INVENTORY, '{\n  "tests": ["added"]\n}\n');
      },
      /must change .*scaffold-list\.json alone/,
    ],
    [
      'a second file in the diff',
      (work) => {
        editItems((items) => setHash(items, 'pnpm-workspace.yaml'))(work);
        write(work, 'other.txt', 'smuggled\n');
      },
      /must change .*scaffold-list\.json alone/,
    ],
    [
      'an added path',
      editItems((items) => [...setHash(items, 'pnpm-workspace.yaml'), ['added.txt', '100644', 'a'.repeat(64)]]),
      /an item was added or removed/,
    ],
    [
      'a removed path',
      editItems((items) => setHash(items, 'pnpm-workspace.yaml').filter((item) => item[0] !== UNMAPPED_ITEM)),
      /an item was added or removed/,
    ],
    [
      'a changed mode',
      editItems((items) =>
        setHash(items, 'pnpm-workspace.yaml').map((item) =>
          item[0] === 'pnpm-workspace.yaml' ? [item[0], '100755', item[2]] : item,
        ),
      ),
      /the mode changed/,
    ],
    [
      "the scaffold list's own file mode changed to 100755",
      (work) => {
        editItems((items) => setHash(items, 'pnpm-workspace.yaml'))(work);
        chmodSync(path.join(work, SCAFFOLD_LIST), 0o755);
      },
      /content at mode 100644/,
    ],
    [
      'a changed hash on an unmapped file',
      editItems((items) => setHash(setHash(items, 'pnpm-workspace.yaml'), UNMAPPED_ITEM)),
      /no source the branch changed renders README\.md/,
    ],
    [
      'a mapped file whose source the branch did not change',
      editItems((items) => setHash(setHash(items, 'pnpm-workspace.yaml'), itemPathFor('Dockerfile'))),
      /no source the branch changed renders server\/api\/Dockerfile/,
    ],
  ];

  for (const claim of [false, true]) {
    it.each(refusals)(
      `refuses %s${claim ? ', also when the artifact claims the write job passed' : ''}`,
      (_name, edit, pattern) => {
        const f = fixture([PNPM_SOURCE]);
        const diff = artifact(f, edit, claim);
        const ci = ciClone(f);
        expectRefused(run(ci, ['check', '--diff', diff]), pattern);
      },
    );
  }

  it('writes no tree and pushes nothing when no mapped source changed', () => {
    const f = fixture([]);
    const diff = artifact(f, editItems((items) => setHash(items, 'pnpm-workspace.yaml')));
    const ci = ciClone(f);
    const result = run(ci, ['check', '--diff', diff]);
    expect(result.status, result.stderr).toBe(0);
    expect(result.outputs['mapped']).toBe('false');
    expect(result.outputs['tree']).toBeUndefined();
    expect(subcommands(result)).not.toContain('read-tree');
  });

  it('answers --sources without reading a diff', () => {
    const f = fixture([DOCKERFILE_SOURCE]);
    const ci = ciClone(f);
    const result = run(ci, ['check', '--sources']);
    expect(result.status, result.stderr).toBe(0);
    expect(result.outputs).toEqual({ mapped: 'true' });
  });

  it('approves a head_sha already present with no remote reachable, recording no remote call', () => {
    const f = fixture([PNPM_SOURCE]);
    const diff = artifact(f, editItems((items) => setHash(items, 'pnpm-workspace.yaml')));
    const ci = ciClone(f);
    realGit(ci, ['remote', 'set-url', 'origin', path.join(f.root, 'no-such-remote.git')]);
    const result = run(ci, ['check', '--diff', diff], { HEAD_SHA: f.head });
    expectApproved(result, f, ci);
    expect(remoteCalls(result)).toEqual([]);
  });

  it('fetches an absent head_sha with the read token, then approves', () => {
    const f = fixture([PNPM_SOURCE]);
    const diff = artifact(f, editItems((items) => setHash(items, 'pnpm-workspace.yaml')));
    const ci = ciClone(f, 'main-only');
    const result = run(ci, ['check', '--diff', diff], { HEAD_SHA: f.head });
    expectApproved(result, f, ci);
    const fetches = result.calls.filter((call) => call.args[0] === 'fetch');
    expect(fetches).toHaveLength(1);
    expect(fetches[0]!.env['GIT_CONFIG_VALUE_1']).toBe(`AUTHORIZATION: basic ${header(READ_TOKEN)}`);
  });

  it("exits non-zero with git's stderr and writes no tree when the fetch of an absent head_sha fails", () => {
    const f = fixture([PNPM_SOURCE]);
    const diff = artifact(f, editItems((items) => setHash(items, 'pnpm-workspace.yaml')));
    const ci = ciClone(f, 'main-only');
    const result = run(ci, ['check', '--diff', diff], { HEAD_SHA: f.head, SHIM_FAIL_FETCH: '1' });
    expectRefused(result, /Could not resolve host: github\.com/);
    expect(result.outputs['mapped']).toBeUndefined();
  });
});

describe('the merge base, in check and in changed', () => {
  for (const command of [['check', '--sources'], ['changed']]) {
    const name = command[0];
    it(`${name} refuses, naming the merge base, with unrelated histories`, () => {
      const f = fixture([PNPM_SOURCE], { orphan: true });
      const result = run(ciClone(f), command, { HEAD_SHA: f.head });
      expectRefused(result, /no merge base of origin\/main and [0-9a-f]{40}/);
      expect(result.outputs['mapped']).toBeUndefined();
    });

    it(`${name} refuses, naming the merge base, in a depth-1 clone`, () => {
      const f = fixture([PNPM_SOURCE]);
      const result = run(ciClone(f, 'depth-1'), command, { HEAD_SHA: f.head });
      expectRefused(result, /no merge base of origin\/main and [0-9a-f]{40}: the repository is shallow/);
      expect(result.outputs['mapped']).toBeUndefined();
    });
  }

  it('changed refuses, naming the merge base, when head_sha is absent', () => {
    const f = fixture([PNPM_SOURCE]);
    const result = run(ciClone(f, 'main-only'), ['changed'], { HEAD_SHA: f.head });
    expectRefused(result, /no merge base of origin\/main and [0-9a-f]{40}/);
    expect(remoteCalls(result)).toEqual([]);
  });

  it('changed answers whether a mapped source changed, with no remote call', () => {
    const mapped = fixture([DOCKERFILE_SOURCE]);
    const yes = run(ciClone(mapped), ['changed'], { HEAD_SHA: mapped.head });
    expect(yes.status, yes.stderr).toBe(0);
    expect(yes.outputs).toEqual({ mapped: 'true' });
    for (const sub of ['rev-parse', 'merge-base', 'diff']) expect(subcommands(yes)).toContain(sub);

    const unmapped = fixture([]);
    const no = run(ciClone(unmapped), ['changed'], { HEAD_SHA: unmapped.head });
    expect(no.status, no.stderr).toBe(0);
    expect(no.outputs).toEqual({ mapped: 'false' });
    expect(remoteCalls(no)).toEqual([]);
  });
});

describe('the compat date record, moved with the catalog wrangler', () => {
  /** The job's checkout of a branch that moved the catalog's `wrangler` to `wrangler`, on the branch as CI checks out. */
  function onBranch(wrangler?: string) {
    const f = fixture([PNPM_SOURCE], wrangler ? { wrangler } : {});
    const ci = ciClone(f);
    realGit(ci, ['checkout', '-q', BRANCH]);
    registryRequests();
    return { f, ci };
  }

  it("changed rewrites the record from the registry's wrangler release when the catalog moved wrangler", () => {
    const { ci } = onBranch('4.2.0');
    const result = run(ci, ['changed']);
    expect(result.status, result.stderr).toBe(0);
    expect(result.outputs).toEqual({ mapped: 'true' });
    expect(readFileSync(path.join(ci, COMPAT_DATE.source), 'utf8')).toBe(
      '{\n  "compatibilityDate": "2026-02-15",\n  "wrangler": "4.2.0",\n  "workerd": "1.20260215.3"\n}\n',
    );
    expect(result.stdout).toContain('moved the worker compat date to 2026-02-15: wrangler 4.1.0 -> 4.2.0');
    expect(registryRequests()).toEqual([PLUGIN_PATH('0.2.0'), '/wrangler/4.2.0']);
    expect(remoteCalls(result)).toEqual([]);
  });

  it('changed leaves the record and asks no registry when the catalog kept wrangler', () => {
    const { ci } = onBranch();
    const result = run(ci, ['changed']);
    expect(result.status, result.stderr).toBe(0);
    expect(result.outputs).toEqual({ mapped: 'true' });
    expect(realGit(ci, ['status', '--porcelain']).trim()).toBe('');
    expect(registryRequests()).toEqual([]);
  });

  it('changed asks no registry when the branch left the catalog alone', () => {
    const f = fixture([DOCKERFILE_SOURCE]);
    const result = run(ciClone(f), ['changed']);
    expect(result.status, result.stderr).toBe(0);
    expect(subcommands(result)).not.toContain('cat-file');
    expect(registryRequests()).toEqual([]);
  });

  it("changed refuses, writing nothing, when the registry's release names no encoded workerd", () => {
    const { ci } = onBranch('4.3.0');
    const result = run(ci, ['changed']);
    expect(result.status).not.toBe(0);
    expect(result.stderr).toMatch(/wrangler@4\.3\.0 depends on workerd 'latest', which is not 1\.YYYYMMDD\.N/);
    expect(realGit(ci, ['status', '--porcelain']).trim()).toBe('');
  });

  it("changed refuses, writing nothing, when the registry's release names no workerd", () => {
    const { ci } = onBranch('4.4.0');
    const result = run(ci, ['changed']);
    expect(result.status).not.toBe(0);
    expect(result.stderr).toMatch(/wrangler@4\.4\.0 depends on no workerd, so on no 1\.YYYYMMDD\.N/);
    expect(realGit(ci, ['status', '--porcelain']).trim()).toBe('');
  });

  it("the plugin pins another wrangler: no write, and the record stays on the catalog's older wrangler", () => {
    const f = fixture([PNPM_SOURCE], { wrangler: '4.2.0', plugin: '0.1.0' });
    const ci = ciClone(f);
    realGit(ci, ['checkout', '-q', BRANCH]);
    registryRequests();
    const result = run(ci, ['changed']);
    expect(result.status, result.stderr).toBe(0);
    expect(result.outputs).toEqual({ mapped: 'true' });
    expect(realGit(ci, ['status', '--porcelain']).trim()).toBe('');
    expect(result.stdout).toContain(
      "left the worker compat date at wrangler 4.1.0: the catalog's @cloudflare/vitest-plugin@0.1.0 pins wrangler 4.1.0, not 4.2.0",
    );
    expect(registryRequests()).toEqual([PLUGIN_PATH('0.1.0')]);
  });

  it('changed fails, writing nothing, when the registry answers an HTTP error', () => {
    const f = fixture([PNPM_SOURCE], { wrangler: '4.2.0', plugin: '0.9.0' });
    const ci = ciClone(f);
    realGit(ci, ['checkout', '-q', BRANCH]);
    registryRequests();
    const result = run(ci, ['changed']);
    expect(result.status).not.toBe(0);
    expect(result.stderr).toMatch(/reading http:\/\/127\.0\.0\.1:\d+\/@cloudflare%2fvitest-plugin\/0\.9\.0 failed: HTTP 404/);
    expect(result.stdout).toContain('::error title=Renovate records failed::reading');
    expect(realGit(ci, ['status', '--porcelain']).trim()).toBe('');
  });

  it('changed fails, writing nothing, when the registry cannot be read', () => {
    const { ci } = onBranch('4.2.0');
    const result = run(ci, ['changed'], { [REGISTRY_VAR]: 'http://127.0.0.1:9' });
    expect(result.status).not.toBe(0);
    expect(result.stderr).toMatch(/reading http:\/\/127\.0\.0\.1:9\/@cloudflare%2fvitest-plugin\/0\.2\.0 failed/);
    expect(result.stdout).toContain('::error title=Renovate records failed::reading');
    expect(realGit(ci, ['status', '--porcelain']).trim()).toBe('');
  });

  /** The records diff of a branch at `wrangler`: `record` as the compat date file, and the wrangler.toml hash moved. */
  const moved = (record: string | undefined, hashWrangler = true) => (work: string) => {
    editItems((items) => (hashWrangler ? setHash(items, WRANGLER_ITEM) : items))(work);
    if (record !== undefined) write(work, COMPAT_DATE.source, record);
  };

  it("check approves the record changed's rewrite and the wrangler.toml hashes it moves", () => {
    const f = fixture([PNPM_SOURCE], { wrangler: '4.2.0' });
    const diff = artifact(f, moved(compatRecord('4.2.0')));
    const ci = ciClone(f);
    registryRequests();
    const result = run(ci, ['check', '--diff', diff]);
    expect(result.status, result.stderr).toBe(0);
    const tree = result.outputs['tree']!;
    expect(tree).toMatch(/^[0-9a-f]{40}$/);
    expect(realGit(ci, ['diff-tree', '-r', '--name-only', f.head, tree]).trim().split('\n').sort()).toEqual(
      [COMPAT_DATE.source, SCAFFOLD_LIST].sort(),
    );
    expect(registryRequests()).toEqual([PLUGIN_PATH('0.2.0'), '/wrangler/4.2.0']);
  });

  const refusals: [string, string | undefined, RegExp][] = [
    ['a field beyond the three', compatRecord('4.2.0', { note: 'x' }), /holds compatibilityDate, note, workerd, wrangler/],
    ["a wrangler that is not the catalog's", compatRecord('4.2.0', { wrangler: '4.1.0' }), /record's wrangler is '4\.1\.0', the branch's catalog pins '4\.2\.0'/],
    [
      "a workerd that is not the registry's",
      compatRecord('4.2.0', { workerd: '1.20260215.4' }),
      /record's workerd is '1\.20260215\.4', the registry's wrangler@4\.2\.0 pins '1\.20260215\.3'/,
    ],
    [
      'a date its workerd does not encode',
      compatRecord('4.2.0', { compatibilityDate: '2026-02-16' }),
      /record's date is '2026-02-16', its workerd encodes '2026-02-15'/,
    ],
    ["a workerd that is not 1.YYYYMMDD.N", compatRecord('4.2.0', { workerd: 'latest' }), /record's workerd 'latest' is not 1\.YYYYMMDD\.N/],
    ['the right fields in another form', compatRecord('4.2.0').trimEnd(), /not in the form the write side renders/],
    ['a record that is not JSON', 'wrangler = "4.2.0"\n', /the compat date record is not JSON/],
    ['wrangler.toml hashes with no record change', undefined, /no source the branch changed renders server\/edge\/wrangler\.toml/],
  ];

  it.each(refusals)('check refuses %s', (_name, record, pattern) => {
    const f = fixture([PNPM_SOURCE], { wrangler: '4.2.0' });
    const diff = artifact(f, moved(record));
    const ci = ciClone(f);
    expectRefused(run(ci, ['check', '--diff', diff]), pattern);
  });

  it('check refuses the record when the plugin pins another wrangler', () => {
    const f = fixture([PNPM_SOURCE], { wrangler: '4.2.0', plugin: '0.1.0' });
    const diff = artifact(f, moved(compatRecord('4.2.0')));
    expectRefused(
      run(ciClone(f), ['check', '--diff', diff]),
      /the catalog's @cloudflare\/vitest-plugin@0\.1\.0 pins wrangler 4\.1\.0, not the catalog's 4\.2\.0/,
    );
  });

  it("check refuses a record's mode change", () => {
    const f = fixture([PNPM_SOURCE], { wrangler: '4.2.0' });
    const diff = artifact(f, (work) => {
      moved(compatRecord('4.2.0'))(work);
      chmodSync(path.join(work, COMPAT_DATE.source), 0o755);
    });
    expectRefused(run(ciClone(f), ['check', '--diff', diff]), /scaffold list's content alone, or with the compat date record's/);
  });

  it('push re-verifies the record, then pushes both files as one child of head_sha', () => {
    const f = fixture([PNPM_SOURCE], { wrangler: '4.2.0' });
    const diff = artifact(f, moved(compatRecord('4.2.0')));
    const ci = ciClone(f);
    const checked = run(ci, ['check', '--diff', diff]);
    expect(checked.status, checked.stderr).toBe(0);
    registryRequests();
    const result = run(ci, ['push'], { HEAD_SHA: f.head, HEAD_BRANCH: BRANCH, TREE: checked.outputs['tree']! });
    expect(result.status, result.stderr).toBe(0);
    expect(registryRequests()).toEqual([PLUGIN_PATH('0.2.0'), '/wrangler/4.2.0']);
    const tip = remoteTip(f)!;
    expect(realGit(f.remote, ['diff-tree', '-r', '--name-only', f.head, tip]).trim().split('\n').sort()).toEqual(
      [COMPAT_DATE.source, SCAFFOLD_LIST].sort(),
    );
  });

  it('push refuses a record tree with a third file that sorts after the scaffold list', () => {
    const f = fixture([PNPM_SOURCE], { wrangler: '4.2.0' });
    const diff = artifact(f, moved(compatRecord('4.2.0')));
    const ci = ciClone(f);
    const checked = run(ci, ['check', '--diff', diff]);
    expect(checked.status, checked.stderr).toBe(0);
    const index = path.join(f.root, 'doctored.index');
    realGit(ci, ['read-tree', checked.outputs['tree']!], { GIT_INDEX_FILE: index });
    const blob = execFileSync(REAL_GIT, ['hash-object', '-w', '--stdin'], {
      cwd: ci,
      input: 'smuggled\n',
      encoding: 'utf8',
    }).trim();
    realGit(ci, ['update-index', '--add', '--cacheinfo', `100644,${blob},tools/create-gco-app/zz-smuggled.mjs`], {
      GIT_INDEX_FILE: index,
    });
    const doctored = realGit(ci, ['write-tree'], { GIT_INDEX_FILE: index }).trim();
    const result = run(ci, ['push'], { HEAD_SHA: f.head, HEAD_BRANCH: BRANCH, TREE: doctored });
    expect(result.status).not.toBe(0);
    expect(subcommands(result)).not.toContain('commit-tree');
    expect(remoteTip(f)).toBe(f.head);
  });

  it('push refuses a tree whose record the registry does not back', () => {
    const f = fixture([PNPM_SOURCE], { wrangler: '4.2.0' });
    const diff = artifact(f, moved(compatRecord('4.2.0')));
    const ci = ciClone(f);
    const checked = run(ci, ['check', '--diff', diff]);
    expect(checked.status, checked.stderr).toBe(0);
    const result = run(ci, ['push'], {
      HEAD_SHA: f.head,
      HEAD_BRANCH: BRANCH,
      TREE: checked.outputs['tree']!,
      [REGISTRY_VAR]: `${registryUrl}/elsewhere`,
    });
    expect(result.status).not.toBe(0);
    expect(subcommands(result)).not.toContain('commit-tree');
    expect(remoteTip(f)).toBe(f.head);
  });

  it("reads the catalog's wrangler past a column-0 comment inside the catalog block", () => {
    expect(catalogWrangler('catalog:\n  hono: 4.0.0\n# the edge runtime\n  wrangler: 4.2.0\ncatalogs:\n  older:\n    wrangler: 3.0.0\n')).toBe(
      '4.2.0',
    );
  });

  it('refuses a catalog that pins wrangler to a range, not an exact version', () => {
    expect(() => catalogWrangler('catalog:\n  wrangler: ^4.2.0\n')).toThrow(/not an exact version/);
  });

  it('refuses a catalog that pins no wrangler', () => {
    expect(() => catalogWrangler('catalog:\n  hono: 4.0.0\n')).toThrow(/pins no wrangler/);
  });

  // The reader is hand-rolled, so it is held to `yaml` over the real catalog and over that catalog's `yaml` round trip.
  it.each([
    ['the real catalog', (text: string) => text],
    ["the real catalog's yaml round trip", (text: string) => stringifyYaml(parseYaml(text))],
  ])("reads each entry of the default catalog as yaml does, in %s", (_what, shape) => {
    const text = shape(readFileSync(path.join(DEVKIT_ROOT, CATALOG_FILE), 'utf8'));
    const entries = Object.entries((parseYaml(text) as { catalog: Record<string, unknown> }).catalog);
    expect(entries.length).toBeGreaterThan(0);
    for (const [name, value] of entries) {
      if (/^\d+\.\d+\.\d+$/.test(String(value))) expect(catalogVersion(text, name), name).toBe(String(value));
      else expect(() => catalogVersion(text, name), name).toThrow(/not an exact version/);
    }
  });
});

/** A full-history checkout where `check` approved, ready for `push`. */
function approved() {
  const f = fixture([PNPM_SOURCE]);
  const diff = artifact(f, editItems((items) => setHash(items, 'pnpm-workspace.yaml')));
  const ci = ciClone(f);
  const checked = run(ci, ['check', '--diff', diff], { HEAD_SHA: f.head });
  const tree = expectApproved(checked, f, ci);
  const env = { HEAD_SHA: f.head, HEAD_BRANCH: BRANCH, TREE: tree };
  return { f, ci, tree, env };
}

const remoteTip = (f: Fixture) => {
  const listing = realGit(f.remote, ['for-each-ref', '--format=%(objectname)', `refs/heads/${BRANCH}`]).trim();
  return listing === '' ? undefined : listing;
};

function expectPushArgs(result: Run, dryRun: boolean, head: string): void {
  const pushes = result.calls.filter((call) => call.args[0] === 'push');
  expect(pushes).toHaveLength(1);
  const [push] = pushes;
  const args = push!.args;
  expect(args.slice(0, -1)).toEqual([
    'push',
    ...(dryRun ? ['--dry-run'] : []),
    `--force-with-lease=refs/heads/${BRANCH}:${head}`,
    'origin',
  ]);
  expect(args.at(-1)).toMatch(new RegExp(`^[0-9a-f]{40}:refs/heads/${BRANCH.replace('/', '\\/')}$`));
  expect(push!.env['GIT_CONFIG_VALUE_1']).toBe(`AUTHORIZATION: basic ${header(PUSH_TOKEN)}`);
}

function expectReachedPush(result: Run): void {
  for (const sub of ['diff-tree', 'commit-tree']) expect(subcommands(result)).toContain(sub);
}

describe('push', () => {
  it('takes the release-age cleanup branch, and refuses a branch that is neither it nor renovate/', () => {
    const { ci, env } = approved();
    const refused = run(ci, ['push'], { ...env, HEAD_BRANCH: 'feature/records' });
    expect(refused.status).toBe(1);
    expect(refused.stderr).toContain(`nor ${CLEANUP_BRANCH}: 'feature/records'`);
    expect(subcommands(refused)).not.toContain('push');
    const cleanup = run(ci, ['push'], { ...env, HEAD_BRANCH: CLEANUP_BRANCH });
    expect(cleanup.stderr).not.toContain('HEAD_BRANCH');
    expect(subcommands(cleanup)).toContain('push');
  });

  it("pushes check's tree as the bot's child of head_sha, with the lease", () => {
    const { f, ci, tree, env } = approved();
    const result = run(ci, ['push'], env);
    expect(result.status, result.stderr).toBe(0);
    expectReachedPush(result);
    expectPushArgs(result, false, f.head);
    expect(subcommands(result)).not.toContain('ls-remote');
    const tip = remoteTip(f)!;
    expect(tip).not.toBe(f.head);
    expect(realGit(f.remote, ['rev-list', '--parents', '-n', '1', tip]).trim().split(' ')).toEqual([tip, f.head]);
    expect(realGit(f.remote, ['rev-parse', `${tip}^{tree}`]).trim()).toBe(tree);
    expect(realGit(f.remote, ['diff-tree', '-r', '--name-only', f.head, tip]).trim()).toBe(SCAFFOLD_LIST);
    expect(realGit(f.remote, ['log', '-1', '--format=%an <%ae>|%cn <%ce>', tip]).trim()).toBe(
      `${BOT_NAME} <${BOT_EMAIL}>|${BOT_NAME} <${BOT_EMAIL}>`,
    );
  });

  it('--dry-run runs the same push with --dry-run and moves nothing', () => {
    const { f, ci, env } = approved();
    const result = run(ci, ['push', '--dry-run'], env);
    expect(result.status, result.stderr).toBe(0);
    expectReachedPush(result);
    expectPushArgs(result, true, f.head);
    expect(remoteTip(f)).toBe(f.head);
  });

  it('exits 0 with a notice and pushes nothing when the branch moved before the push', () => {
    const { f, ci, env } = approved();
    write(f.work, 'other.txt', 'renovate moved on\n');
    realGit(f.work, ['commit', '-q', '-am', 'chore(deps): newer']);
    realGit(f.work, ['push', '-q', 'origin', BRANCH]);
    const moved = realGit(f.work, ['rev-parse', 'HEAD']).trim();
    const result = run(ci, ['push'], env);
    expect(result.status, result.stderr).toBe(0);
    expectReachedPush(result);
    expectPushArgs(result, false, f.head);
    expect(result.stdout).toContain(`::notice title=Renovate records::refs/heads/${BRANCH} moved from ${f.head} to ${moved}`);
    expect(remoteTip(f)).toBe(moved);
  });

  it('exits 0 with a notice and recreates nothing when the branch was deleted before the push', () => {
    const { f, ci, env } = approved();
    realGit(f.remote, ['update-ref', '-d', `refs/heads/${BRANCH}`]);
    const result = run(ci, ['push'], env);
    expect(result.status, result.stderr).toBe(0);
    expectReachedPush(result);
    expectPushArgs(result, false, f.head);
    expect(result.stdout).toContain(`::notice title=Renovate records::refs/heads/${BRANCH} was deleted`);
    expect(remoteTip(f)).toBeUndefined();
  });

  it("exits non-zero with git's stderr when the remote rejects the push and the branch still points at head_sha", () => {
    for (const decoy of [false, true]) {
      const { f, ci, env } = approved();
      write(f.remote, 'hooks/pre-receive', '#!/bin/sh\necho "rejected by a repository rule" >&2\nexit 1\n');
      chmodSync(path.join(f.remote, 'hooks/pre-receive'), 0o755);
      if (decoy) realGit(f.remote, ['update-ref', `refs/heads/decoy/refs/heads/${BRANCH}`, f.mainSha]);
      const result = run(ci, ['push'], env);
      expect(result.status).not.toBe(0);
      expect(result.stderr).toContain('rejected by a repository rule');
      expectReachedPush(result);
      expect(subcommands(result).filter((sub) => sub === 'ls-remote')).toHaveLength(1);
      expect(remoteTip(f)).toBe(f.head);
    }
  });

  it("exits non-zero with git's stderr when the push credential is refused", () => {
    const { f, ci, env } = approved();
    const result = run(ci, ['push'], { ...env, SHIM_FAIL_PUSH: '1' });
    expect(result.status).not.toBe(0);
    expect(result.stderr).toContain('The requested URL returned error: 403');
    expectReachedPush(result);
    expectPushArgs(result, false, f.head);
    const reread = result.calls.filter((call) => call.args[0] === 'ls-remote');
    expect(reread).toHaveLength(1);
    expect(reread[0]!.env['GIT_CONFIG_VALUE_1']).toBe(`AUTHORIZATION: basic ${header(READ_TOKEN)}`);
    expect(remoteTip(f)).toBe(f.head);
  });

  it("exits non-zero with git's stderr when the push fails and the re-read fails too", () => {
    const { f, ci, env } = approved();
    const result = run(ci, ['push'], { ...env, SHIM_FAIL_PUSH: '1', SHIM_FAIL_LS_REMOTE: '1' });
    expect(result.status).not.toBe(0);
    expect(result.stderr).toContain('The requested URL returned error: 403');
    expect(result.stderr).toContain('Failed to connect to github.com port 443');
    expect(remoteTip(f)).toBe(f.head);
  });

  it('refuses before commit-tree a tree that differs from head_sha outside the scaffold list, or main', () => {
    const { f, ci, tree, env } = approved();
    const index = path.join(f.root, 'doctored.index');
    realGit(ci, ['read-tree', tree], { GIT_INDEX_FILE: index });
    const blob = execFileSync(REAL_GIT, ['hash-object', '-w', '--stdin'], { cwd: ci, input: 'smuggled\n', encoding: 'utf8' }).trim();
    realGit(ci, ['update-index', '--add', '--cacheinfo', `100644,${blob},other.txt`], { GIT_INDEX_FILE: index });
    const doctored = realGit(ci, ['write-tree'], { GIT_INDEX_FILE: index }).trim();
    const mainTree = realGit(ci, ['rev-parse', 'origin/main^{tree}']).trim();
    for (const bad of [doctored, mainTree]) {
      const result = run(ci, ['push'], { ...env, TREE: bad });
      expectRefused(result, /the change must be the scaffold list's content/);
      expect(subcommands(result)).not.toContain('commit-tree');
      expect(subcommands(result)).not.toContain('push');
      expect(remoteTip(f)).toBe(f.head);
    }
  });
});

describe('the script itself', () => {
  it('imports only execFileSync from node:child_process and never passes shell', () => {
    const text = readFileSync(SCRIPT, 'utf8');
    const imports = [...text.matchAll(/import\s+([^;]+?)\s+from\s+'node:child_process';/g)].map((m) => m[1]);
    expect(imports).toEqual(['{ execFileSync }']);
    expect(text).not.toMatch(/\bshell\s*:/);
    expect(text).not.toMatch(/require\(\s*['"](node:)?child_process['"]\s*\)/);
    expect(text).not.toMatch(/import\(\s*['"](node:)?child_process['"]\s*\)/);
  });

  /** A fetch with the read token, then a push with the push token: every token call, with `extra` in the environment. */
  function tokenRuns(extra: Record<string, string>): Run[] {
    const f = fixture([PNPM_SOURCE]);
    const diff = artifact(f, editItems((items) => setHash(items, 'pnpm-workspace.yaml')));
    const ci = ciClone(f, 'main-only');
    const checked = run(ci, ['check', '--diff', diff], { HEAD_SHA: f.head, ...extra });
    const tree = expectApproved(checked, f, ci);
    const pushed = run(ci, ['push'], { HEAD_SHA: f.head, HEAD_BRANCH: BRANCH, TREE: tree, ...extra });
    expect(pushed.status, pushed.stderr).toBe(0);
    expect(subcommands(checked)).toContain('fetch');
    expect(subcommands(pushed)).toContain('push');
    return [checked, pushed];
  }

  it('prints neither token nor its header outside Actions', () => {
    for (const result of [...tokenRuns({}), ...tokenRuns({ GITHUB_ACTIONS: 'false' })]) {
      for (const token of [READ_TOKEN, PUSH_TOKEN]) {
        for (const form of [token, header(token)]) {
          expect(result.stdout).not.toContain(form);
          expect(result.stderr).not.toContain(form);
        }
      }
      expect(result.stdout).not.toContain('::add-mask::');
    }
  });

  it("masks each token's header on Actions", () => {
    const [checked, pushed] = tokenRuns({ GITHUB_ACTIONS: 'true' });
    expect(checked!.stdout).toContain(`::add-mask::${header(READ_TOKEN)}\n`);
    expect(pushed!.stdout).toContain(`::add-mask::${header(PUSH_TOKEN)}\n`);
  });
});

/**
 * The built-in managers Renovate enables by default and the files each reads, as `defaultConfig.managerFilePatterns`
 * of each manager in Renovate 43.288.0 (the version gco-devkit's Renovate workflow then pinned), the "File Matching" default listed per
 * manager at https://docs.renovatebot.com/modules/manager/. A manager off by default is left out.
 */
const BUILTIN_MANAGER_PATTERNS: Record<string, readonly string[]> = {
  "ansible": ["/(^|/)tasks/[^/]+\\.ya?ml$/"],
  "ansible-galaxy": ["/(^|/)(galaxy|requirements)(\\.ansible)?\\.ya?ml$/"],
  "ant": ["**/build.xml"],
  "asdf": ["/(^|/)\\.tool-versions$/"],
  "batect": ["/(^|/)batect(-bundle)?\\.ya?ml$/"],
  "batect-wrapper": ["/(^|/)batect$/"],
  "bazel": ["/(^|/)WORKSPACE(|\\.bazel|\\.bzlmod)$/","/\\.WORKSPACE\\.bazel$/","/\\.bzl$/"],
  "bazel-module": ["/(^|/|\\.)MODULE\\.bazel$/"],
  "bazelisk": ["/(^|/)\\.bazelversion$/"],
  "bicep": ["/\\.bicep$/"],
  "bitbucket-pipelines": ["**/*-pipelines.yml"],
  "bitrise": ["/(^|/)bitrise\\.ya?ml$/"],
  "buildkite": ["/buildkite\\.ya?ml/","/\\.buildkite/.+\\.ya?ml$/"],
  "buildpacks": ["/(^|/)project\\.toml$/"],
  "bun": ["/(^|/)bun\\.lockb?$/","/(^|/)package\\.json$/"],
  "bun-version": ["/(^|/)\\.bun-version$/"],
  "bundler": ["/(^|/)Gemfile$/"],
  "cake": ["/\\.cake$/"],
  "cargo": ["/(^|/)Cargo\\.toml$/"],
  "circleci": ["/(^|/)\\.circleci/.+\\.ya?ml$/"],
  "cloudbuild": ["/(^|/)cloudbuild\\.ya?ml/"],
  "cocoapods": ["/(^|/)Podfile$/"],
  "composer": ["/(^|/)([\\w-]*)composer\\.json$/"],
  "conan": ["/(^|/)conanfile\\.(txt|py)$/"],
  "copier": ["/(^|/)\\.copier-answers(\\..+)?\\.ya?ml/"],
  "cpanfile": ["/(^|/)cpanfile$/"],
  "crow": ["/^\\.crow(?:/[^/]+)?\\.ya?ml$/"],
  "deno": ["/(^|/)deno\\.lock$/","/(^|/)deno\\.(json|jsonc)$/"],
  "deps-edn": ["/(^|/)(?:deps|bb)\\.edn$/"],
  "devbox": ["/(^|/)devbox\\.json$/"],
  "devcontainer": ["/^.devcontainer/devcontainer.json$/","/^.devcontainer.json$/"],
  "docker-compose": ["/(^|/)(?:docker-)?compose[^/]*\\.ya?ml$/"],
  "dockerfile": ["/(^|/|\\.)([Dd]ocker|[Cc]ontainer)file$/","/(^|/)([Dd]ocker|[Cc]ontainer)file[^/]*$/"],
  "droneci": ["/(^|/)\\.drone\\.yml$/"],
  "fleet": ["/(^|/)fleet\\.ya?ml/"],
  "flux": ["/(?:^|/)gotk-components\\.ya?ml$/"],
  "fvm": ["/(^|/)\\.fvm/fvm_config\\.json$/","/(^|/)\\.fvmrc$/"],
  "github-actions": ["/(^|/)(workflow-templates|\\.(?:github|gitea|forgejo)/(?:workflows|actions))/.+\\.ya?ml$/","/(^|/)action\\.ya?ml$/"],
  "gitlabci": ["/\\.gitlab-ci\\.ya?ml$/"],
  "gitlabci-include": ["/\\.gitlab-ci\\.ya?ml$/"],
  "gleam": ["/(^|/)gleam.toml$/"],
  "gomod": ["/(^|/)go\\.mod$/"],
  "gradle": ["/\\.gradle(\\.kts)?$/","/(^|/)gradle\\.properties$/","/(^|/)gradle/.+\\.toml$/","/(^|/)buildSrc/.+\\.kt$/","/\\.versions\\.toml$/","/(^|/)versions.props$/","/(^|/)versions.lock$/"],
  "gradle-wrapper": ["/(^|/)gradle/wrapper/gradle-wrapper\\.properties$/"],
  "haskell-cabal": ["/\\.cabal$/"],
  "helm-requirements": ["/(^|/)requirements\\.ya?ml$/"],
  "helm-values": ["/(^|/)values\\.ya?ml$/"],
  "helmfile": ["/(^|/)helmfile\\.ya?ml(?:\\.gotmpl)?$/","/(^|/)helmfile\\.d/.+\\.ya?ml(?:\\.gotmpl)?$/"],
  "helmv3": ["/(^|/)Chart\\.ya?ml$/"],
  "hermit": ["/(^|/)bin/hermit$/"],
  "homeassistant-manifest": ["/(^|/)manifest\\.json$/"],
  "homebrew": ["/^Formula/\\w*/?[^/]+[.]rb$/"],
  "html": ["/\\.html?$/"],
  "jenkins": ["/(^|/)plugins\\.(txt|ya?ml)$/"],
  "jsonnet-bundler": ["/(^|/)jsonnetfile\\.json$/"],
  "kotlin-script": ["/^.+\\.main\\.kts$/"],
  "kustomize": ["/(^|/)kustomization\\.ya?ml$/"],
  "leiningen": ["/(^|/)project\\.clj$/"],
  "maven": ["/(^|/|\\.)pom\\.xml$/","/(^|/)pom\\.template\\.xml$/","/^(((\\.mvn)|(\\.m2))/)?settings\\.xml$/","/(^|/)\\.mvn/extensions\\.xml$/"],
  "maven-wrapper": ["/(^|\\/).mvn/wrapper/maven-wrapper.properties$/","/(^|\\/)mvnw(.cmd)?$/"],
  "meteor": ["/(^|/)package\\.js$/"],
  "mint": ["/(^|/)Mintfile$/"],
  "mise": ["**/{,.}mise{,.*}.toml","**/{,.}mise/config{,.*}.toml","**/.config/mise{,.*}.toml","**/.config/mise/{mise,config}{,.*}.toml","**/.config/mise/conf.d/*.toml","**/.rtx{,.*}.toml"],
  "mix": ["/(^|/)mix\\.exs$/"],
  "nodenv": ["/(^|/)\\.node-version$/"],
  "npm": ["/(^|/)package\\.json$/","/(^|/)pnpm-workspace\\.yaml$/","/(^|/)\\.yarnrc\\.yml$/"],
  "nuget": ["/\\.(?:cs|fs|vb|sql)proj$/","/\\.(?:props|targets)$/","/(^|/)dotnet-tools\\.json$/","/(^|/)global\\.json$/"],
  "nvm": ["/(^|/)\\.nvmrc$/"],
  "osgi": ["/(^|/)src/main/features/.+\\.json$/"],
  "pep621": ["/(^|/)pyproject\\.toml$/"],
  "pip_requirements": ["/(^|/)[\\w-]*requirements([-._]\\w+)?\\.(txt|pip)$/"],
  "pip_setup": ["/(^|/)setup\\.py$/"],
  "pipenv": ["/(^|/)Pipfile$/"],
  "pixi": ["/(^|/)pyproject\\.toml$/","/(^|/)pixi\\.toml$/"],
  "poetry": ["/(^|/)pyproject\\.toml$/"],
  "proto": ["**/.prototools"],
  "pub": ["/(^|/)pubspec\\.ya?ml$/"],
  "puppet": ["/(^|/)Puppetfile$/"],
  "pyenv": ["/(^|/)\\.python-version$/"],
  "quadlet": ["/.+\\.container$/","/.+\\.image$/","/.+\\.volume$/"],
  "renovate-config": ["renovate.json","renovate.jsonc","renovate.json5",".github/renovate.json",".github/renovate.jsonc",".github/renovate.json5",".gitlab/renovate.json",".gitlab/renovate.jsonc",".gitlab/renovate.json5",".renovaterc",".renovaterc.json",".renovaterc.jsonc",".renovaterc.json5"],
  "ruby-version": ["/(^|/)\\.ruby-version$/"],
  "runtime-version": ["/(^|/)runtime.txt$/"],
  "rust-toolchain": ["/(^|/)rust-toolchain(\\.toml)?$/"],
  "sbt": ["/\\.sbt$/","/project/[^/]*\\.scala$/","/project/build\\.properties$/","/(^|/)repositories$/"],
  "scalafmt": ["/(^|/)\\.scalafmt.conf$/"],
  "setup-cfg": ["/(^|/)setup\\.cfg$/"],
  "smithy": ["/(^|/)smithy-build\\.json$/"],
  "swift": ["/(^|/)Package\\.swift/"],
  "terraform": ["**/*.tf","**/*.tofu"],
  "terraform-version": ["/(^|/)\\.terraform-version$/"],
  "terragrunt": ["/(^|/)terragrunt\\.hcl$/"],
  "terragrunt-version": ["/(^|/)\\.terragrunt-version$/"],
  "tflint-plugin": ["/\\.tflint\\.hcl$/"],
  "travis": ["/^\\.travis\\.ya?ml$/"],
  "typst": ["/\\.typ$/"],
  "unity3d": ["**/ProjectSettings/ProjectVersion.txt"],
  "velaci": ["/(^|/)\\.vela\\.ya?ml$/"],
  "vendir": ["/(^|/)vendir\\.yml$/"],
  "woodpecker": ["/^\\.woodpecker(?:/[^/]+)?\\.ya?ml$/"],
  "xcodegen": ["**/project.yml"],
};

/** `/regex/flags` as Renovate writes a pattern; anything else is a glob. */
function matcher(pattern: string): (file: string) => boolean {
  const regex = /^\/(.*)\/([a-z]*)$/s.exec(pattern);
  if (regex) {
    const re = new RegExp(regex[1]!, regex[2]);
    return (file) => re.test(file);
  }
  return (file) => path.matchesGlob(file, pattern);
}

interface CustomManager {
  readonly fileMatch?: readonly string[];
  readonly managerFilePatterns?: readonly string[];
}

/** Every pattern a manager matches files with: the built-in defaults, and devkit's and the preset's custom managers. */
function managerPatterns(): ((file: string) => boolean)[] {
  const custom = ['configs/renovate/default.json', 'renovate.json'].flatMap((file) => {
    const config = JSON.parse(readFileSync(path.join(DEVKIT_ROOT, file), 'utf8')) as {
      customManagers?: CustomManager[];
    };
    return (config.customManagers ?? []).flatMap((manager) => [
      ...(manager.fileMatch ?? []).map((source) => `/${source}/`),
      ...(manager.managerFilePatterns ?? []),
    ]);
  });
  expect(custom.length).toBeGreaterThan(0);
  return [...Object.values(BUILTIN_MANAGER_PATTERNS).flat(), ...custom].map(matcher);
}

const CGA = 'tools/create-gco-app';
const TOOLCHAIN = `${CGA}/src/dependencies/toolchain.ts`;

/**
 * Files a Renovate manager reads under create-gco-app that feed no scaffold output, so the map has no row for them.
 * A new file a manager reads fails the contract until it gets a row or a place here.
 */
const EXCLUDED: Record<string, string> = {
  [`${CGA}/acceptance/harness/go-tools.ts`]: "the acceptance harness's golangci-lint pin, which no template renders",
  [`${CGA}/package.json`]: "the CLI's own manifest: only `--version` reads it, and no template renders it",
  ...Object.fromEntries(
    ['production', 'staging'].flatMap((env) =>
      ['assets/index.html', 'assets/en-XA/index.html'].map((page) => [
        `${CGA}/acceptance/fixtures/cf-build-output/${env}/workers/default/${page}`,
        "a Build Output fixture's page, which only the cf deploy-path unit tests read; the html manager matches it, but it loads no script",
      ]),
    ),
  ),
  [`${CGA}/scripts/expo-doctor-canary.mjs`]: "the expo-doctor canary's own pin, which only the canary's run reads",
  [`${CGA}/src/engine/dockerfile-ffmpeg-deny.test.ts`]:
    "a unit test no scaffold renders; the dockerfile manager's name pattern matches it, but it holds no FROM line",
};

/** Mapped sources no Renovate manager reads, and the workflow that changes each. */
const NOT_RENOVATE: Record<string, string> = {
  [`${CGA}/templates/root/pnpm-workspace.yaml.eta`]: "gco-portfolio's release-age-exceptions.yml",
};

/** Which data source each `it.dependencies.<field>` a template reads comes from; null when no manager tracks it. */
const FIELD_SOURCES: Record<string, string | null> = {
  catalog: `${CGA}/dependencies/pnpm/pnpm-workspace.yaml`,
  catalogs: `${CGA}/dependencies/pnpm/pnpm-workspace.yaml`,
  go: `${CGA}/dependencies/go/go.mod`,
  corepackVersion: TOOLCHAIN,
  packageManager: `${CGA}/dependencies/package-manager/package.json`,
  // No manager reads it: the records workflow moves it with the catalog's wrangler, when the catalog's vitest-plugin
  // pins that same wrangler.
  compatibility: COMPAT_DATE.source,
  // `sources.ts`'s own constants, which no manager reads.
  peerAllowances: null,
  overrides: null,
};

/**
 * A reader the map leaves out on purpose: the OSV config reads the catalogs only for their first-party package names
 * (`@galanov-and-co/*`, to ignore them), so a version move never changes it.
 */
const READERS_EXCEPTED = new Set([`${CGA}/templates/root/osv-scanner.toml.eta`]);

/** The name a template renders into: a workflow keeps its directory, every other file its base name. */
function renderedName(file: string): string {
  const base = path.basename(file).replace(/\.eta$/, '');
  return file.includes('/templates/.github/workflows/') ? `.github/workflows/${base}` : base;
}

function trackedFiles(): string[] {
  return execFileSync(REAL_GIT, ['ls-files', CGA], {
    cwd: DEVKIT_ROOT,
    encoding: 'utf8',
  })
    .split('\n')
    .filter((file) => file !== '');
}

describe("the map's contract", () => {
  it('has a row for every Renovate-tracked create-gco-app file, or names it as excluded, and no other', () => {
    const patterns = managerPatterns();
    const tracked = trackedFiles()
      .filter((file) => patterns.some((match) => match(file)))
      .sort();
    expect(tracked).toContain(TOOLCHAIN);
    const sources = RECORDS_MAP.map((row) => row.source);
    for (const file of Object.keys(EXCLUDED)) expect(sources, `${file} is excluded and mapped`).not.toContain(file);
    for (const file of Object.keys(NOT_RENOVATE)) {
      expect(sources, `${file} is changed by ${NOT_RENOVATE[file]}`).toContain(file);
      expect(tracked, `${file} is said to be no Renovate source`).not.toContain(file);
    }
    const renovateSources = sources.filter((file) => !(file in NOT_RENOVATE));
    expect([...renovateSources, ...Object.keys(EXCLUDED)].sort()).toEqual(tracked);
    for (const row of RECORDS_MAP) {
      if (row.source.includes('/templates/')) expect(row.generated, row.source).toContain(renderedName(row.source));
    }
  });

  it("names, in each data source's row, every template that reads it", () => {
    const readers = trackedFiles().filter((file) => file.startsWith(`${CGA}/templates/`) && file.endsWith('.eta'));
    let seen = 0;
    for (const file of readers) {
      const text = readFileSync(path.join(DEVKIT_ROOT, file), 'utf8');
      for (const match of text.matchAll(/\bit\.dependencies\.([A-Za-z_$][\w$]*)/g)) {
        const field = match[1]!;
        expect(Object.keys(FIELD_SOURCES), `${file} reads it.dependencies.${field}`).toContain(field);
        const source = FIELD_SOURCES[field];
        if (source === null || READERS_EXCEPTED.has(file)) continue;
        seen++;
        const row = [...RECORDS_MAP, COMPAT_DATE].find((entry) => entry.source === source);
        expect(row?.generated, `${source} is read by ${file}`).toContain(renderedName(file));
      }
    }
    expect(seen).toBeGreaterThan(0);
  });
});
