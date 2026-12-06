/**
 * `db:check-base`: fail a pull request that changes what the base branch already holds in a class's migrations
 * directory, `drizzle/<Class>/`. The migration test reads one tree, and a tree alone cannot show such a change: a
 * rebase resolved to the branch's side that drops main's entry, an edited deployed `.sql` or a raised deployed `when`
 * each pass it, while every object already set up on the base then skips or misapplies a migration.
 *
 * Where it runs: the Lint job of `gco-workers-ci.yml`, in this host's directory, on a `pull_request` event whose
 * checkout is the event's merge commit at `fetch-depth: 2` (the base tip its first parent, the PR head its second).
 * `GITHUB_HEAD_SHA` is the PR's head sha. On any other event it compares nothing and exits 0: `main` took the PR whose
 * run compared it.
 *
 * The comparison: for every `drizzle/<Class>/` the base tip (`HEAD^1`) has and the merge commit keeps, each of the
 * base's `.sql` files and `meta/*_snapshot.json` files must be unchanged, and the base's `meta/_journal.json` entries
 * an unchanged prefix of the merge commit's. Nothing else there is compared (`migrations.js` follows the journal and
 * the `.sql` files; `migrations.d.ts` is a template file). A base class directory the merge commit lacks is compared,
 * under the new name, with the one class directory the PR adds when the added journal starts with the removed one's
 * first entry (a rename keeps its journal), or the removed journal has none; with none added, the class is deleted and
 * not compared. Any other mix of removed and added class directories fails: a class change ships alone.
 *
 * Paths: git reads every `<rev>:<path>` from the repository root, so each one is named under this host's path (`git
 * rev-parse --show-prefix`) and trees are listed with `--full-tree`. As a check on that, every class the generated
 * file lists whose directory the base has (looked up relative to this directory) must have been compared.
 *
 * Exit codes: 0 passes or not a pull request; 1 fails, the message naming the file and the fix.
 */
import { execFileSync } from 'node:child_process';
import { pathToFileURL } from 'node:url';

const RESTORE = 'then run one db:generate';

function git(...args) {
  return execFileSync('git', args, { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] });
}

function has(spec) {
  try {
    git('cat-file', '-e', spec);
    return true;
  } catch {
    return false;
  }
}

function fail(message) {
  console.error(`db:check-base: ${message}`);
  process.exit(1);
}

/** The NUL-separated names `git ls-tree -z --name-only` prints. */
function names(output) {
  return output.split('\0').filter(Boolean);
}

/** The class directories under the host's `drizzle/` at `rev`, none when it has no `drizzle/`. */
function classDirs(rev, prefix) {
  const spec = `${rev}:${prefix}drizzle`;
  if (!has(spec)) return [];
  return names(git('ls-tree', '--full-tree', '-d', '-z', '--name-only', spec));
}

/** The journal's entries at `rev`, or undefined when the file is missing or unreadable. */
function journalEntries(rev, dir) {
  try {
    return JSON.parse(git('show', `${rev}:${dir}/meta/_journal.json`)).entries;
  } catch {
    return undefined;
  }
}

/** The files the comparison reads: the `.sql` files, the snapshots and the journal. */
function compared(file) {
  return (
    file === 'meta/_journal.json' ||
    /^[^/]+\.sql$/.test(file) ||
    /^meta\/[^/]+_snapshot\.json$/.test(file)
  );
}

function checkHead() {
  const headSha = process.env.GITHUB_HEAD_SHA;
  if (!headSha)
    fail('GITHUB_HEAD_SHA is not set: the step must pass github.event.pull_request.head.sha');
  if (!has('HEAD^2')) {
    fail("HEAD has no second parent: check out the pull request's merge commit at fetch-depth 2");
  }
  const second = git('rev-parse', 'HEAD^2').trim();
  if (second !== headSha) {
    fail(
      `HEAD^2 is ${second}, not the PR head ${headSha}: push again (a re-run reuses the same merge commit)`,
    );
  }
}

/** The [base, head] class directory pairs to compare, and the base classes deleted. */
function pairClasses(prefix) {
  const base = classDirs('HEAD^1', prefix);
  const head = classDirs('HEAD', prefix);
  const removed = base.filter((c) => !head.includes(c));
  const added = head.filter((c) => !base.includes(c));
  const pairs = base.filter((c) => head.includes(c)).map((c) => ({ base: c, head: c }));
  if (removed.length === 0) return { pairs, deleted: [] };
  if (added.length === 0) return { pairs, deleted: removed };
  if (removed.length > 1 || added.length > 1) {
    fail(
      `drizzle/${removed.join(', drizzle/')} removed while drizzle/${added.join(', drizzle/')} added: ` +
        'ship each class change in a PR of its own',
    );
  }
  const [from, to] = [removed[0], added[0]];
  const first = journalEntries('HEAD^1', `${prefix}drizzle/${from}`)?.[0];
  const empty = first === undefined;
  if (
    !empty &&
    JSON.stringify(first) !== JSON.stringify(journalEntries('HEAD', `${prefix}drizzle/${to}`)?.[0])
  ) {
    fail(
      `drizzle/${from} removed and drizzle/${to} added share no migration. If ${to} is ${from} renamed, restore ` +
        `drizzle/${from} as the base has it and git mv it to drizzle/${to}, ${RESTORE}. If ${from} is deleted and ` +
        `${to} is new, ship them in separate PRs`,
    );
  }
  pairs.push({ base: from, head: to, empty });
  return { pairs, deleted: [] };
}

/** Fails on any base `.sql`, snapshot or journal entry the merge commit deletes or changes. */
function comparePair(pair, prefix) {
  const baseDir = `${prefix}drizzle/${pair.base}`;
  const headDir = `${prefix}drizzle/${pair.head}`;
  const renamed = pair.base !== pair.head;
  const as = renamed ? ` (the base's drizzle/${pair.base}, compared as its rename)` : '';
  const fix = renamed
    ? `restore drizzle/${pair.base} as the base has it under drizzle/${pair.head}, ${RESTORE}`
    : `restore drizzle/${pair.head} as the base has it, ${RESTORE}`;
  const files = names(
    git('ls-tree', '--full-tree', '-r', '-z', '--name-only', `HEAD^1:${baseDir}`),
  ).filter(compared);
  for (const file of files) {
    const at = `drizzle/${pair.head}/${file}${as}`;
    if (!has(`HEAD:${headDir}/${file}`)) fail(`${at}: deleted from the base: ${fix}`);
    if (file === 'meta/_journal.json') {
      const baseEntries = journalEntries('HEAD^1', baseDir) ?? [];
      const headEntries = journalEntries('HEAD', headDir);
      if (headEntries === undefined) fail(`${at}: does not parse: ${fix}`);
      const bad = baseEntries.findIndex(
        (entry, i) => JSON.stringify(entry) !== JSON.stringify(headEntries[i]),
      );
      if (bad >= 0) {
        fail(
          `${at}: the base's entry ${baseEntries[bad].tag} is ${headEntries[bad] ? 'changed' : 'gone'}: ${fix}`,
        );
      }
    } else if (
      git('rev-parse', `HEAD^1:${baseDir}/${file}`) !== git('rev-parse', `HEAD:${headDir}/${file}`)
    ) {
      fail(`${at}: changed from the base: ${fix}`);
    }
  }
}

async function listedClasses() {
  try {
    const generated = await import(pathToFileURL(`${process.cwd()}/src/worker.generated.ts`).href);
    return generated.classes;
  } catch (error) {
    return fail(`src/worker.generated.ts does not import from ${process.cwd()}: ${error.message}`);
  }
}

const event = process.env.GITHUB_EVENT_NAME;
if (event !== 'pull_request') {
  console.log(`db:check-base: ${event || 'no event'} is not a pull request: nothing compared`);
  process.exit(0);
}
checkHead();
const prefix = git('rev-parse', '--show-prefix').trim();
const { pairs, deleted } = pairClasses(prefix);
for (const pair of pairs) comparePair(pair, prefix);

const comparedClasses = new Set(pairs.map((pair) => pair.head));
for (const cls of await listedClasses()) {
  if (!comparedClasses.has(cls) && has(`HEAD^1:./drizzle/${cls}`)) {
    fail(
      `${cls}: src/worker.generated.ts lists it and the base has drizzle/${cls}, but it was not compared`,
    );
  }
}
const named = pairs.map((pair) => {
  if (pair.base === pair.head) return pair.head;
  return `${pair.base} as ${pair.head}${pair.empty ? ` (${pair.base} had no migration)` : ''}`;
});
console.log(
  `db:check-base: passes: compared ${named.join(', ') || 'none'}` +
    (deleted.length > 0 ? `; not compared (deleted): ${deleted.join(', ')}` : ''),
);
