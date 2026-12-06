/**
 * The migration test's rules on each class's migrations directory, `drizzle/<Class>/`, as pure functions: the test
 * reads the real directories through `import.meta.glob` and hands the same shape to these functions as each planted
 * case does, so a planted tree and a real one meet one code path.
 *
 * The rules, in the order they run; a class's first failure is its message, since each picks its own fix:
 * - **journal:** a class `src/worker.generated.ts` lists has `meta/_journal.json`.
 * - **consistency:** every `.sql` is named by a journal entry and every entry has its `.sql`; each entry's `idx` is its
 *   position; `migrations.js` exports the journal (deep-equal to `meta/_journal.json`, which drizzle-orm's migrator
 *   reads through it) and exactly the keys `m<idx>` (four digits), each the text of its entry's `.sql`.
 * - **chain:** each entry's snapshot (`meta/<prefix>_snapshot.json`, the prefix being its tag up to the first `_`)
 *   exists, parses, and has the previous entry's snapshot `id` as its `prevId` (the first entry's being all zeros);
 *   every snapshot in `meta/` is named by an entry.
 * - **order:** the entries' `when` values strictly increase, since the migrator skips an entry whose `when` is not
 *   above the greatest it applied.
 * - **mark:** every entry's `.sql` starts with the post-step's mark line, so no migration skipped the post-step.
 */

/** The post-step's mark: the first line of every `.sql` it wrote. */
export const POST_STEP_MARK = '-- gco:object-post-step v1';

/** The `prevId` of a class's first snapshot, as drizzle-kit writes it. */
export const FIRST_PREV_ID = '00000000-0000-0000-0000-000000000000';

/** One entry of `meta/_journal.json`, the fields the rules read. */
export interface JournalEntry {
  readonly idx: number;
  readonly when: number;
  readonly tag: string;
}

/** `meta/_journal.json`, parsed. */
export interface Journal {
  readonly entries: readonly JournalEntry[];
}

/** `migrations.js`'s default export, as the class imports it: `.sql` imports load as text. */
export interface MigrationsModule {
  readonly journal: unknown;
  readonly migrations: Readonly<Record<string, unknown>>;
}

/** One class's migrations directory, read as the test's globs read it. */
export interface ClassTree {
  /** `meta/_journal.json`, parsed. */
  readonly journal: Journal;
  /** Each `meta/*_snapshot.json` by file name, raw, so one that does not parse is named. */
  readonly snapshots: Readonly<Record<string, string>>;
  /** Each `*.sql` by file name, raw. */
  readonly sqls: Readonly<Record<string, string>>;
  /** `migrations.js`'s default export. */
  readonly module: MigrationsModule;
}

/** The fix every consistency failure names: the base's directory back, then one generate. */
function restoreFix(cls: string): string {
  return (
    `Fix: restore this class's migrations directory as the base branch has it (\`git rm -r drizzle/${cls}\`, then ` +
    `\`git checkout origin/<base> -- drizzle/${cls}\`; for a renamed class, then \`git mv\` it to the new name), ` +
    'then run one `pnpm db:generate`.'
  );
}

/** The fix a broken chain or an unmarked entry names: everything from the entry on, generated again as one. */
function regenerateFix(cls: string, tag: string): string {
  return (
    `Fix: regenerate from ${tag} on: remove the \`.sql\`, the snapshot and the journal entry of ${tag} and of every ` +
    `later entry, restore drizzle/${cls}/migrations.js as it was before ${tag}, then run one \`pnpm db:generate\`, ` +
    'which writes one migration for them all.'
  );
}

/**
 * What every message ends with: an object set up on the failing tree may re-run an entry once it is fixed and fail
 * its start with `DrizzleError: Rollback`. Only a local object can be one, since the test fails before the merge.
 */
function afterFix(cls: string): string {
  return (
    'After the fix, delete the local object state of this host and of every component that binds it, since an ' +
    'object set up on this tree may re-run an entry and fail its start with `DrizzleError: Rollback`: in the dev ' +
    'stack, `pnpm stack:down`, then `docker volume rm <project>_wrangler-state-<name>` for each, <project> being ' +
    'the `Compose project: <project>` line `pnpm stack:up` prints; under `pnpm dev`, ' +
    `\`edge/.wrangler/v3/do/<script>-${cls}/\`, <script> being the top-level \`name\` in this host's wrangler.toml.`
  );
}

/** A failure message: what is wrong, then the fix, then the local-state note. */
function fail(cls: string, rule: string, what: string, fix: string): string {
  return `${cls}: ${rule}: ${what}\n${fix}\n${afterFix(cls)}`;
}

/** The entry before `index`, as a message names it. */
function before(entries: readonly JournalEntry[], index: number): string {
  return index === 0 ? 'the first entry' : `after ${entries[index - 1]!.tag}`;
}

/** `migrations.js`'s key for an entry, as drizzle-kit names it and the migrator reads it. */
export function migrationKey(entry: JournalEntry): string {
  return `m${String(entry.idx).padStart(4, '0')}`;
}

/** The snapshot file an entry names: its tag up to the first `_`, as drizzle-kit's `index` prefix writes it. */
export function snapshotName(entry: JournalEntry): string {
  return `${entry.tag.split('_')[0]}_snapshot.json`;
}

/** A canonical text of a JSON value, keys sorted, for a deep comparison that ignores key order. */
function canonical(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(canonical).join(',')}]`;
  if (value !== null && typeof value === 'object') {
    const record = value as Record<string, unknown>;
    return `{${Object.keys(record)
      .sort()
      .map((key) => `${JSON.stringify(key)}:${canonical(record[key])}`)
      .join(',')}}`;
  }
  return JSON.stringify(value) ?? 'undefined';
}

/** The consistency rule's first failure, or undefined. */
export function checkConsistency(cls: string, tree: ClassTree): string | undefined {
  const entries = tree.journal.entries;
  const rule = 'consistency';
  const fix = restoreFix(cls);
  const named = new Set(entries.map((entry) => `${entry.tag}.sql`));
  const unnamed = Object.keys(tree.sqls)
    .sort()
    .find((file) => !named.has(file));
  if (unnamed !== undefined) {
    const last = entries.at(-1);
    const where =
      last === undefined
        ? 'the journal has no entry'
        : `the last entry is ${last.tag}, ${before(entries, entries.length - 1)}`;
    return fail(cls, rule, `${unnamed} is named by no journal entry (${where})`, fix);
  }
  for (const [index, entry] of entries.entries()) {
    if (entry.idx !== index) {
      return fail(
        cls,
        rule,
        `${entry.tag} (${before(entries, index)}) has idx ${entry.idx} at position ${index}`,
        fix,
      );
    }
    if (tree.sqls[`${entry.tag}.sql`] === undefined) {
      return fail(
        cls,
        rule,
        `${entry.tag} (${before(entries, index)}) has no ${entry.tag}.sql`,
        fix,
      );
    }
  }
  if (canonical(tree.module.journal) !== canonical(tree.journal)) {
    const exported = (tree.module.journal as Partial<Journal> | undefined)?.entries ?? [];
    const index = entries.findIndex((entry, at) => canonical(exported[at]) !== canonical(entry));
    const where =
      index === -1
        ? exported.length > entries.length
          ? `: it has ${exported.length - entries.length} entries more`
          : ''
        : `: its entry for ${entries[index]!.tag} (${before(entries, index)}) ${exported[index] === undefined ? 'is missing' : 'differs'}`;
    return fail(cls, rule, `migrations.js's journal is not meta/_journal.json${where}`, fix);
  }
  const keys = Object.keys(tree.module.migrations);
  for (const [index, entry] of entries.entries()) {
    const key = migrationKey(entry);
    if (keys[index] !== key) {
      return fail(
        cls,
        rule,
        `migrations.js has ${keys[index] ?? 'no key'} where ${entry.tag} (${before(entries, index)}) needs ${key}`,
        fix,
      );
    }
    if (tree.module.migrations[key] !== tree.sqls[`${entry.tag}.sql`]) {
      return fail(
        cls,
        rule,
        `migrations.js's ${key} is not the text of ${entry.tag}.sql (${before(entries, index)})`,
        fix,
      );
    }
  }
  if (keys.length > entries.length) {
    return fail(
      cls,
      rule,
      `migrations.js has ${keys.slice(entries.length).join(', ')}, which no journal entry names`,
      fix,
    );
  }
  return undefined;
}

/** The chain rule's first failure, or undefined. */
export function checkChain(cls: string, tree: ClassTree): string | undefined {
  const entries = tree.journal.entries;
  const rule = 'chain';
  const ids: string[] = [];
  for (const [index, entry] of entries.entries()) {
    const name = snapshotName(entry);
    const raw = tree.snapshots[name];
    const at = `${entry.tag} (${before(entries, index)})`;
    if (raw === undefined)
      return fail(cls, rule, `${at} has no meta/${name}`, regenerateFix(cls, entry.tag));
    let snapshot: { id?: unknown; prevId?: unknown };
    try {
      snapshot = JSON.parse(raw) as { id?: unknown; prevId?: unknown };
    } catch {
      return fail(cls, rule, `meta/${name} of ${at} does not parse`, regenerateFix(cls, entry.tag));
    }
    const previous = index === 0 ? FIRST_PREV_ID : ids[index - 1];
    if (snapshot.prevId !== previous) {
      const what =
        index === 0
          ? `${entry.tag}'s snapshot does not start the chain (its prevId is not ${FIRST_PREV_ID})`
          : `${entry.tag} does not follow ${entries[index - 1]!.tag}: its snapshot's prevId is not ${entries[index - 1]!.tag}'s snapshot id`;
      return fail(cls, rule, what, regenerateFix(cls, entry.tag));
    }
    ids.push(String(snapshot.id));
  }
  const named = new Set(entries.map(snapshotName));
  const unnamed = Object.keys(tree.snapshots)
    .sort()
    .find((file) => !named.has(file));
  if (unnamed !== undefined) {
    const last = entries.at(-1);
    const where =
      last === undefined
        ? 'the journal has no entry'
        : `the last entry is ${last.tag}, ${before(entries, entries.length - 1)}`;
    return fail(
      cls,
      rule,
      `meta/${unnamed} is named by no journal entry (${where})`,
      `Fix: delete meta/${unnamed}, or restore its migration, then run \`pnpm db:generate\`: db:generate diffs against the last snapshot in meta/.`,
    );
  }
  return undefined;
}

/** The order rule's first failure, or undefined. */
export function checkOrder(cls: string, tree: ClassTree): string | undefined {
  const entries = tree.journal.entries;
  for (let index = 1; index < entries.length; index++) {
    const entry = entries[index]!;
    const previous = entries[index - 1]!;
    if (!(entry.when > previous.when)) {
      return fail(
        cls,
        'order',
        `${entry.tag} (when ${entry.when}) is not after ${previous.tag} (when ${previous.when}), so an object that ` +
          `applied ${previous.tag} skips it while a fresh object applies it`,
        "Fix: check this machine's clock first, since a clock still behind writes a low `when` again, then raise " +
          `${entry.tag}'s \`when\` in drizzle/${cls}/meta/_journal.json above ${previous.when}; raise each later ` +
          'entry generated before real time passed its predecessor the same way.',
      );
    }
  }
  return undefined;
}

/** The mark rule's first failure, or undefined. */
export function checkMark(cls: string, tree: ClassTree): string | undefined {
  const entries = tree.journal.entries;
  for (const [index, entry] of entries.entries()) {
    const text = tree.sqls[`${entry.tag}.sql`] ?? '';
    if (text.split('\n', 1)[0] !== POST_STEP_MARK) {
      return fail(
        cls,
        'mark',
        `${entry.tag}.sql (${before(entries, index)}) does not start with \`${POST_STEP_MARK}\`: the post-step ` +
          'did not write it (a bare `drizzle-kit generate`, or a hand edit)',
        regenerateFix(cls, entry.tag),
      );
    }
  }
  return undefined;
}

/** One class's first failure, or undefined; a class with no journal fails, naming it. */
export function checkClass(cls: string, tree: ClassTree | undefined): string | undefined {
  if (tree === undefined) {
    return (
      `${cls}: src/worker.generated.ts lists ${cls}, but drizzle/${cls}/meta/_journal.json does not exist.\n` +
      `Fix: restore drizzle/${cls}/ as the base branch has it (\`git checkout origin/<base> -- drizzle/${cls}\`), ` +
      `or, for a new class, as \`create-gco-app add durable-object --class ${cls}\` writes it, then run one ` +
      '`pnpm db:generate`.'
    );
  }
  return (
    checkConsistency(cls, tree) ??
    checkChain(cls, tree) ??
    checkOrder(cls, tree) ??
    checkMark(cls, tree)
  );
}

/** Every listed class's first failure, in list order; empty when every class passes. */
export function checkClasses(
  listed: readonly string[],
  trees: Readonly<Record<string, ClassTree>>,
): string[] {
  return listed.flatMap((cls) => checkClass(cls, trees[cls]) ?? []);
}

/** The glob results the test reads, each keyed by its root-relative path (`/drizzle/<Class>/...`). */
export interface DirectoryGlobs {
  readonly journals: Readonly<Record<string, Journal>>;
  readonly snapshots: Readonly<Record<string, string>>;
  readonly sqls: Readonly<Record<string, string>>;
  readonly modules: Readonly<Record<string, MigrationsModule>>;
}

/**
 * The class trees in the globs, by class: a class whose journal is missing is absent, so `checkClass` names it. A
 * class with a journal but no `migrations.js` gets an empty module, which consistency then refuses.
 */
export function treesFromGlobs(globs: DirectoryGlobs): Record<string, ClassTree> {
  const classOf = (path: string): string => path.split('/')[2]!;
  const fileOf = (path: string): string => path.split('/').at(-1)!;
  const trees: Record<string, ClassTree> = {};
  for (const [path, journal] of Object.entries(globs.journals)) {
    const cls = classOf(path);
    const pick = (record: Readonly<Record<string, string>>) =>
      Object.fromEntries(
        Object.entries(record)
          .filter(([file]) => classOf(file) === cls)
          .map(([file, text]) => [fileOf(file), text]),
      );
    trees[cls] = {
      journal,
      snapshots: pick(globs.snapshots),
      sqls: pick(globs.sqls),
      module: globs.modules[`/drizzle/${cls}/migrations.js`] ?? {
        journal: undefined,
        migrations: {},
      },
    };
  }
  return trees;
}
