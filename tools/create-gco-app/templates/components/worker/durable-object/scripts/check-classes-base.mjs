/**
 * The second half of `db:check-base`: fail a pull request whose `wrangler.toml` drops a Durable Object class the base
 * branch declares, or marks it deleted, renamed or transferred. Deploying that loses the class or moves its objects.
 * A wanted change passes with the label `class-change` on the pull request (`CLASS_CHANGE` is `true` then).
 *
 * It runs after `check-migrations-base.mjs`, which has checked that `HEAD` is the pull request's merge commit, so
 * `HEAD^1` is the base. On any event but a pull request it compares nothing. A deploy makes the same comparison with
 * the classes Cloudflare holds.
 *
 * Exit codes: 0 passes or not a pull request; 1 fails, the message naming the class and the fix.
 */
import { execFileSync } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';

import { unstable_readConfig as readConfig } from 'wrangler';

const CONFIG = 'wrangler.toml';
const LOSING_STATES = ['deleted', 'renamed', 'transferred'];

function git(...args) {
  return execFileSync('git', args, { encoding: 'utf8' });
}

/** Each class `file` declares for `env`, with its state. wrangler resolves what an environment inherits. */
function classes(file, env) {
  const { exports } = readConfig({ config: file, env }, { hideWarnings: true });
  return new Map(
    Object.entries(exports ?? {})
      .filter(([, entry]) => entry.type === 'durable-object')
      .map(([name, entry]) => [name, entry.state ?? 'created']),
  );
}

/** One line per class that the base holds in `env` and the pull request would lose there. */
function lostClasses(baseFile, env) {
  const declared = classes(CONFIG, env);
  return [...classes(baseFile, env)].flatMap(([name, baseState]) => {
    if (LOSING_STATES.includes(baseState)) return [];
    const state = declared.get(name);
    if (state === undefined) return [`${name} is missing (${env})`];
    return LOSING_STATES.includes(state) ? [`${name} is marked ${state} (${env})`] : [];
  });
}

/** What the pull request loses, in either environment; nothing for a host the base does not have. */
function lostFromBase() {
  if (git('ls-tree', '--name-only', 'HEAD^1', `./${CONFIG}`) === '') return [];
  const dir = mkdtempSync(path.join(tmpdir(), 'base-config-'));
  try {
    const baseFile = path.join(dir, CONFIG);
    writeFileSync(baseFile, git('show', `HEAD^1:./${CONFIG}`));
    return ['staging', 'production'].flatMap((env) => lostClasses(baseFile, env));
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

if (process.env.GITHUB_EVENT_NAME === 'pull_request') {
  const lost = lostFromBase();
  if (lost.length === 0) {
    console.log('Classes against the base: none is lost');
  } else if (process.env.CLASS_CHANGE === 'true') {
    console.log(`Classes against the base: class change declared: ${lost.join('; ')}`);
  } else {
    console.error(
      `Classes against the base: ${lost.join('; ')}. If you want this change, add the label class-change to the ` +
        `pull request and push again (a re-run reads the old labels); if not, restore the class in ${CONFIG}.`,
    );
    process.exitCode = 1;
  }
}
