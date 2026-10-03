/**
 * A scaffold keeps `gco-i18n`'s lock hold and its temporaries out of git.
 *
 * Every command that writes `i18n/translate.lock` takes a hold beside it (`.<name>.held`, a steal guard
 * `.<name>.steal.held`, a staged holder `.<name>.held.<pid>.<id>.tmp`) and writes by rename through a temporary
 * (`.<name>.<pid>.<id>.tmp`). A killed command leaves them, and one that `git status` lists is one a `git add .`
 * commits. The scaffold is real (`createProject`, git on); the files sit at the names `@galanov-and-co/i18n-tool`
 * writes, since a real leftover needs a command killed mid-write.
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

describe("the scaffold's root .gitignore — the i18n lock hold", () => {
  it('hides every hold and temporary a killed gco-i18n command leaves in i18n/', async () => {
    const id = `${process.pid}.${randomUUID()}`;
    const leftovers = [
      '.translate.lock.held',
      '.translate.run.held',
      '.translate.lock.steal.held',
      `.translate.lock.held.${id}.tmp`,
      `.translate.lock.${id}.tmp`,
      '.translate.lock.tmp',
      `.en.json.${id}.tmp`,
    ];
    // An untracked file the patterns must not hide, so an empty listing means "ignored", not "git saw nothing".
    const control = 'control.json';
    for (const name of [...leftovers, control]) await writeFile(path.join(targetDir, 'i18n', name), '{}\n', 'utf-8');

    const status = (await git('status', '--porcelain', '--untracked-files=all')).trim().split('\n');
    expect(status).toEqual([`?? i18n/${control}`]);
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
