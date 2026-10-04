/**
 * A scaffold keeps `gco-i18n`'s lock holds and its temporaries out of git.
 *
 * Every command that writes `i18n/translate.lock` takes a hold at the project root, `.i18n.translate.lock.held`
 * (`translate` also `.i18n.translate.run.held`), with its steal guard `.<hold>.steal.held` and a waiter's staged
 * holder `<hold>.<pid>.<id>.tmp` beside it, and writes every file by rename through a temporary beside it
 * (`.<name>[.<pid>.<id>].tmp`). i18n-tool 2.4.1 kept the holds in `i18n/` (`.translate.lock.held`), and a project
 * upgraded from it can still have one there. A killed command leaves these files, and one git does not ignore is one
 * a `git add .` commits. The scaffold is real (`createProject`, git on), and `git check-ignore` judges each name
 * against its own `.gitignore`; the names are the ones `@galanov-and-co/i18n-tool` writes, since a real leftover needs
 * a command killed mid-write.
 */

import { execFile } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { readFile, rm, writeFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { promisify } from 'node:util';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createProject } from './create.js';
import type { CommandOutcome } from './scaffold/apply-issue-schema.js';

const execFileAsync = promisify(execFile);

const ROOT_GITIGNORE = path.join(import.meta.dirname, '..', 'templates', 'root', 'gitignore');
const I18N_TOOL_README = createRequire(import.meta.url).resolve('@galanov-and-co/i18n-tool/package.json').replace(
  /package\.json$/,
  'README.md',
);

// The commit needs an identity, and git must read no excludes but the scaffold's: a global config or the default
// `~/.config/git/ignore` could hide the very files this test expects the scaffold's own `.gitignore` to hide.
const GLOBAL_CONFIG = path.join(tmpdir(), `cga-hold-gitconfig-${process.pid}`);
const ENV_OVERRIDES: Record<string, string | undefined> = {
  GCO_WIKI_PATH: undefined,
  GIT_CONFIG_GLOBAL: GLOBAL_CONFIG,
  GIT_AUTHOR_NAME: 'create-gco-app tests',
  GIT_AUTHOR_EMAIL: 'tests@example.invalid',
  GIT_COMMITTER_NAME: 'create-gco-app tests',
  GIT_COMMITTER_EMAIL: 'tests@example.invalid',
};
const SAVED_ENV: Record<string, string | undefined> = {};
let targetDir = '';

beforeAll(async () => {
  await writeFile(GLOBAL_CONFIG, '[core]\n\texcludesFile = /dev/null\n', 'utf-8');
  for (const [key, value] of Object.entries(ENV_OVERRIDES)) {
    SAVED_ENV[key] = process.env[key];
    if (value === undefined) delete process.env[key];
    else process.env[key] = value;
  }
  targetDir = path.join(tmpdir(), `cga-hold-${Date.now()}-${Math.random().toString(36).slice(2)}`);
  await createProject({
    projectName: 'hold-probe',
    org: 'test-org',
    domain: 'hold-probe.dev',
    targetDir,
    components: { worker: ['api'] },
    databases: {},
    install: false,
    git: true,
    seedWiki: false,
    runIssueSchemaCommand: (): Promise<CommandOutcome> => Promise.resolve({ exitCode: 0, output: '' }),
  });
}, 120_000);

afterAll(async () => {
  for (const key of Object.keys(ENV_OVERRIDES)) {
    const saved = SAVED_ENV[key];
    if (saved === undefined) delete process.env[key];
    else process.env[key] = saved;
  }
  await rm(GLOBAL_CONFIG, { force: true });
  if (targetDir) await rm(targetDir, { recursive: true, force: true });
});

async function git(...args: string[]): Promise<string> {
  const { stdout } = await execFileAsync('git', args, { cwd: targetDir });
  return stdout;
}

/**
 * The paths among `paths` the scaffold's ignore rules match. `--no-index` judges a tracked path by the patterns too,
 * so a pattern wide enough to match the lock shows here instead of hiding behind the index.
 */
async function checkIgnore(paths: readonly string[]): Promise<string[]> {
  try {
    return (await git('check-ignore', '--no-index', '--', ...paths)).trim().split('\n').filter(Boolean);
  } catch (error) {
    // Exit 1 is git's answer "none of them is ignored", not a failure.
    if ((error as { code?: number }).code === 1) return [];
    throw error;
  }
}

describe("the scaffold's root .gitignore — the i18n lock hold", () => {
  it('ignores every hold and temporary a killed gco-i18n command leaves, at the root and in i18n/', async () => {
    const id = `${process.pid}.${randomUUID()}`;
    const leftovers = [
      // 2.4.2 and later: the holds at the project root, beside `i18n/`.
      '.i18n.translate.lock.held',
      '.i18n.translate.run.held',
      '.i18n.translate.lock.steal.held',
      '.i18n.translate.run.steal.held',
      `.i18n.translate.lock.held.${id}.tmp`,
      `.i18n.translate.run.held.${id}.tmp`,
      // 2.4.1: the same holds in `i18n/`, which an upgraded project can still have.
      'i18n/.translate.lock.held',
      'i18n/.translate.run.held',
      'i18n/.translate.lock.steal.held',
      `i18n/.translate.lock.held.${id}.tmp`,
      // Every version: the write-by-rename temporaries beside the lock and the catalogs.
      `i18n/.translate.lock.${id}.tmp`,
      'i18n/.translate.lock.tmp',
      `i18n/.en.json.${id}.tmp`,
    ];
    // Paths the patterns must not match, so a green run means "ignored", not "git ignores everything here".
    const kept = ['i18n/translate.lock', 'i18n/en.json', 'i18n/control.json', '.gco.spec.json'];

    const ignored = await checkIgnore([...leftovers, ...kept]);
    expect(ignored.sort()).toEqual([...leftovers].sort());
  });

  it('still tracks the lock, the catalog and the spec it reads', async () => {
    const tracked = (await git('ls-files', 'i18n', '.gco.spec.json')).trim().split('\n');
    expect(tracked).toEqual(expect.arrayContaining(['i18n/translate.lock', 'i18n/en.json', '.gco.spec.json']));
    // Tracked files the ignore rules match: a pattern wide enough to cover one would hide its next sibling.
    expect((await git('ls-files', '--cached', '--ignored', '--exclude-standard')).trim()).toBe('');
  });

  it("carries every line i18n-tool's README says to keep out of git", async () => {
    const readme = await readFile(I18N_TOOL_README, 'utf-8');
    const block = /Keep both out of git:\s*```gitignore\n([\s\S]*?)```/.exec(readme)?.[1];
    expect(block, `${I18N_TOOL_README}: the "Keep both out of git" gitignore block`).toBeTruthy();
    const wanted = block!.split('\n').map((l) => l.trim()).filter(Boolean);
    expect(wanted.length).toBeGreaterThan(0);
    const lines = new Set((await readFile(ROOT_GITIGNORE, 'utf-8')).split('\n').map((l) => l.trim()));
    expect(wanted.filter((line) => !lines.has(line))).toEqual([]);
  });
});
