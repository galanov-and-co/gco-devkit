// decisions.md PD-12: two branches that each changed English, synced and translated, merged every way git offers.
// Each test follows the printed advice literally and ends with the preflight, translate and check all clean.
import { execFileSync } from 'node:child_process';

import { describe, expect, it } from 'vitest';

import { LOCK_FILE } from '../src/product.js';
import type { Problem } from '../src/problem.js';
import { fakeClient } from '../src/translate/client.js';
import { translate } from '../src/translate/run.js';
import { copyFixture, lines, read, readJson, runCheck, runPreflight, runSync, SEE_RECOVERY, TAKE_ONE_SIDE, write, writeJson } from './helpers.js';
import { CELLS, KEEP } from './translate/prompts.js';

type English = Record<string, { message: string; context?: string }>;

const git = (cwd: string, ...args: string[]): string =>
  execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@t.test', '-c', 'commit.gpgsign=false', ...args], {
    cwd,
    encoding: 'utf8',
    stdio: ['ignore', 'pipe', 'pipe'],
  });
const tr = async (root: string) => translate(root, { client: fakeClient({ keep: KEEP }), cells: CELLS });

/** Each scenario: what branch a and branch b change in English. b merges a. */
const SCENARIOS = {
  // Neighbours in the sorted lock: the branches' entry lines conflict.
  neighbours: {
    a: (en: English) => void ((en['home.title'] as { message: string }).message = 'Welcome back to Nightale'),
    b: (en: English) => void ((en['legal.terms'] as { message: string }).message = 'Read the <link>terms</link> before you begin.'),
    kept: { 'home.title': 'Welcome back to Nightale', 'legal.terms': 'Read the <link>terms</link> before you begin.' },
  },
  // A added key beside the other branch's change: entry lines conflict, and messages.d.ts changed on one side only.
  add: {
    a: (en: English) => void (en['home.subtitle'] = { message: 'Stories for tonight', context: 'Line under the heading.' }),
    b: (en: English) => void ((en['home.title'] as { message: string }).message = 'Welcome back to Nightale'),
    kept: { 'home.subtitle': 'Stories for tonight', 'home.title': 'Welcome back to Nightale' },
  },
  // A added key far from the other branch's change: only the lock's files lines conflict.
  add2: {
    a: (en: English) => void (en['zz.extra'] = { message: 'One more line', context: 'Footer line.' }),
    b: (en: English) => void ((en['home.title'] as { message: string }).message = 'Welcome back to Nightale'),
    kept: { 'zz.extra': 'One more line', 'home.title': 'Welcome back to Nightale' },
  },
} as const;
type Scenario = keyof typeof SCENARIOS;

async function branched(scenario: Scenario): Promise<string> {
  const root = copyFixture('web-only');
  runSync(root);
  await tr(root);
  runSync(root);
  git(root, 'init', '-q', '-b', 'main');
  git(root, 'add', '-A');
  git(root, 'commit', '-q', '-m', 'base');
  for (const name of ['a', 'b'] as const) {
    git(root, 'switch', '-q', '-c', name, 'main');
    const en = readJson<English>(root, 'i18n/en.json');
    SCENARIOS[scenario][name](en);
    writeJson(root, 'i18n/en.json', en);
    runSync(root);
    expect((await tr(root)).problems).toEqual([]);
    runSync(root);
    expect(runCheck(root)).toEqual([]);
    git(root, 'add', '-A');
    git(root, 'commit', '-q', '-m', name);
  }
  return root;
}

/** What the printed recovery says each side is called, by whether the merge is committed. */
const NAMED: Record<string, string> = {
  'HEAD^1': 'HEAD^1 for yours',
  'HEAD^2': 'HEAD^2 for theirs once the merge is committed',
  HEAD: 'HEAD or MERGE_HEAD before.',
  MERGE_HEAD: 'HEAD or MERGE_HEAD before.',
};
const RESTORE = /run git restore --source=<side> --staged --worktree -- (.+?), then gco-i18n sync and gco-i18n translate, /;
const DELETE = /^delete (.+) from (\S+), then run gco-i18n translate/;

/**
 * Runs translate, and while it refuses, does what the first followable fix says, as printed: the recovery with `side`,
 * or a delete. Fails on a refusal with neither, or after four rounds. Returns each refusal it acted on, as `lines` prints it.
 */
async function follow(root: string, side: string): Promise<string[]> {
  const followed: string[] = [];
  for (let round = 0; round < 4; round++) {
    const { problems } = await tr(root);
    if (problems.length === 0) return followed;
    // The recovery is one trailing entry, whatever number of refusals point at it, and only refusals point at it.
    const pointing = problems.filter((p) => p.fix.endsWith(SEE_RECOVERY) || p.fix === TAKE_ONE_SIDE);
    const entries = problems.filter((p) => RESTORE.test(p.fix));
    expect(entries.length).toBe(pointing.length > 0 ? 1 : 0);
    for (const p of problems.filter((q) => q !== entries[0])) expect(p.fix).not.toMatch(/git restore/);
    const recovery = entries[0];
    if (recovery !== undefined) {
      expect(problems.at(-1)).toBe(recovery);
      expect(recovery.kind).toBe('merge-recovery');
      expect(recovery.fix).toContain(NAMED[side]);
      const paths = (RESTORE.exec(recovery.fix) as RegExpExecArray)[1] as string;
      git(root, 'restore', `--source=${side}`, '--staged', '--worktree', '--', ...paths.split(' '));
      runSync(root);
      followed.push(...lines(problems));
      continue;
    }
    const deletes = problems.filter((p) => DELETE.test(p.fix));
    followed.push(...lines(deletes));
    if (deletes.length !== problems.length) throw new Error(`no followable fix: ${lines(problems.filter((p: Problem) => !DELETE.test(p.fix))).join('\n')}`);
    for (const p of deletes) {
      const [, keys, file] = DELETE.exec(p.fix) as RegExpExecArray;
      const catalog = readJson<Record<string, unknown>>(root, file as string);
      for (const key of (keys as string).split(', ')) delete catalog[key];
      writeJson(root, file as string, catalog);
    }
  }
  throw new Error('still refused after four rounds');
}

async function clean(root: string, scenario: Scenario): Promise<void> {
  runSync(root);
  expect(runPreflight(root)).toEqual([]);
  expect((await tr(root)).problems).toEqual([]);
  expect(lines(runCheck(root))).toEqual([]);
  const en = readJson<English>(root, 'i18n/en.json');
  for (const [key, message] of Object.entries(SCENARIOS[scenario].kept)) expect(en[key]?.message).toBe(message);
}

/** The lock with each conflict hunk resolved to one side's lines. */
function takeHunks(text: string, keep: 'ours' | 'theirs'): string {
  return text.replace(/^<{7} [^\n]*\n([\s\S]*?)^={7}\n([\s\S]*?)^>{7} [^\n]*\n/gm, (_m, ours: string, theirs: string) =>
    keep === 'ours' ? ours : theirs,
  );
}

const SIDES_AFTER = ['HEAD^1', 'HEAD^2'] as const;
const SIDES_BEFORE = ['HEAD', 'MERGE_HEAD'] as const;

describe('a merge of two translated branches: following the printed advice ends clean', () => {
  for (const scenario of Object.keys(SCENARIOS) as Scenario[]) {
    describe(scenario, () => {
      for (const strategy of ['ours', 'theirs']) {
        it.each(SIDES_AFTER)(`-X ${strategy}, committed, taking %s`, async (side) => {
          const root = await branched(scenario);
          git(root, 'merge', '-q', '--no-edit', '-X', strategy, 'a');
          // add2 needs no recovery; the others' entry lines conflict, so one side's lines refuse a catalog.
          expect((await follow(root, side)).length > 0).toBe(scenario !== 'add2');
          await clean(root, scenario);
        });

        it.each(SIDES_BEFORE)(`-X ${strategy} --no-commit, taking %s`, async (side) => {
          const root = await branched(scenario);
          git(root, 'merge', '-q', '--no-commit', '-X', strategy, 'a');
          expect((await follow(root, side)).length > 0).toBe(scenario !== 'add2');
          await clean(root, scenario);
          git(root, 'add', '-A');
          git(root, 'commit', '-q', '--no-edit');
          expect(runPreflight(root)).toEqual([]);
        });
      }

      it.each(SIDES_BEFORE)('a plain merge that conflicts in the lock, taking %s', async (side) => {
        const root = await branched(scenario);
        expect(() => git(root, 'merge', '-q', '--no-edit', 'a')).toThrow();
        expect(git(root, 'diff', '--name-only', '--diff-filter=U').trim()).toBe(LOCK_FILE);
        const followed = await follow(root, side);
        expect(followed[0]).toBe(`${LOCK_FILE}: has merge conflict markers. | ${TAKE_ONE_SIDE}`);
        await clean(root, scenario);
        git(root, 'add', '-A');
        git(root, 'commit', '-q', '--no-edit');
        expect(runPreflight(root)).toEqual([]);
      });
    });
  }

  // The commonest merge: one branch adds a key, the other changes one far from it. Only the files lines conflict, and
  // either side of them leaves sync's own output under the other side's hash, which the preflight takes as sync's.
  describe('add2 recovers with no recipe and no model call', () => {
    it.each(['ours', 'theirs'])('-X %s', async (strategy) => {
      const root = await branched('add2');
      git(root, 'merge', '-q', '--no-edit', '-X', strategy, 'a');
      expect(runPreflight(root)).toEqual([]);
      const run = await tr(root);
      expect([run.problems, run.calls]).toEqual([[], 0]);
      await clean(root, 'add2');
    });

    it.each(['ours', 'theirs'] as const)('a plain merge, each files-line conflict resolved to %s', async (keep) => {
      const root = await branched('add2');
      expect(() => git(root, 'merge', '-q', '--no-edit', 'a')).toThrow();
      const text = read(root, LOCK_FILE);
      const hunks = [...text.matchAll(/^<{7} [^\n]*\n([\s\S]*?)^={7}\n([\s\S]*?)^>{7} /gm)];
      expect(hunks.length).toBeGreaterThan(0);
      for (const [, ours, theirs] of hunks) {
        for (const line of `${ours}${theirs}`.trimEnd().split('\n')) expect(line).toMatch(/^ {4}"[^"]+\/[^"]+": "[^"]+",?$/);
      }
      write(root, LOCK_FILE, takeHunks(text, keep));
      git(root, 'add', LOCK_FILE);
      expect(runPreflight(root)).toEqual([]);
      const run = await tr(root);
      expect([run.problems, run.calls]).toEqual([[], 0]);
      await clean(root, 'add2');
      git(root, 'commit', '-q', '--no-edit');
      expect(runPreflight(root)).toEqual([]);
    });
  });
});
