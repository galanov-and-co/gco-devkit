import {
  checkClasses,
  type ClassTree,
  type Journal,
  type MigrationsModule,
  treesFromGlobs,
} from '@tests/helpers/migration-rules';
import { describe, expect, it } from 'vitest';

import { classes } from '@/worker.generated';

declare global {
  /**
   * Vite's `import.meta.glob`, the two shapes this test calls: the host's types do not include `vite/client`. Vite
   * rewrites each call at transform time, so the call must stay literal.
   */
  interface ImportMeta {
    glob<T>(
      pattern: string,
      options: { import: 'default'; eager: true; query?: string },
    ): Record<string, T>;
    glob<T>(
      pattern: string,
      options: { import: 'default'; eager?: false; query?: string },
    ): Record<string, () => Promise<T>>;
  }
}

/** The host's class names, widened so a host whose list is empty type-checks too. */
const listed: readonly string[] = classes;

/** Each class's migrations directory, read from the host's root: the class imports `migrations.js` the same way. */
const journalLoaders = import.meta.glob<Journal>('/drizzle/*/meta/_journal.json', {
  import: 'default',
});
const moduleLoaders = import.meta.glob<MigrationsModule>('/drizzle/*/migrations.js', {
  import: 'default',
});
const snapshots = import.meta.glob<string>('/drizzle/*/meta/*_snapshot.json', {
  query: '?raw',
  import: 'default',
  eager: true,
});
const sqls = import.meta.glob<string>('/drizzle/*/*.sql', {
  query: '?raw',
  import: 'default',
  eager: true,
});

async function loadAll<T>(loaders: Record<string, () => Promise<T>>): Promise<Record<string, T>> {
  const entries = await Promise.all(
    Object.entries(loaders).map(async ([path, load]) => [path, await load()] as const),
  );
  return Object.fromEntries(entries);
}

describe('the class migrations directories', () => {
  it('pass every rule for each class src/worker.generated.ts lists', async () => {
    const trees = treesFromGlobs({
      journals: await loadAll(journalLoaders),
      modules: await loadAll(moduleLoaders),
      snapshots,
      sqls,
    });
    expect(checkClasses(listed, trees)).toEqual([]);
  });
});

/** A planted tree, captured with drizzle-kit 0.31.11 by `fixtures/migration-rules/capture.mjs`. */
interface Planted {
  readonly listed: readonly string[];
  readonly classes: Readonly<Record<string, ClassTree>>;
}

const planted = Object.fromEntries(
  Object.entries(
    import.meta.glob<Planted>('./fixtures/migration-rules/*.json', {
      import: 'default',
      eager: true,
    }),
  ).map(([path, tree]) => [
    path
      .split('/')
      .at(-1)!
      .replace(/\.json$/, ''),
    tree,
  ]),
);

/** The case's tree, failing the test when the capture did not write it. */
function tree(name: string): Planted {
  const found = planted[name];
  if (found === undefined) throw new Error(`no fixture ${name}.json`);
  return found;
}

/** The case's one failure message. */
function failure(name: string): string {
  const messages = checkClasses(tree(name).listed, tree(name).classes);
  expect(messages).toHaveLength(1);
  return messages[0]!;
}

/** The tag of entry `idx` of a case's class. */
function tag(name: string, idx: number, cls = 'Room'): string {
  return tree(name).classes[cls]!.journal.entries[idx]!.tag;
}

/** The case's `.sql` files that no journal entry names. */
function unnamedSqls(name: string): string[] {
  const room = tree(name).classes['Room']!;
  const named = new Set(room.journal.entries.map((entry) => `${entry.tag}.sql`));
  return Object.keys(room.sqls).filter((file) => !named.has(file));
}

const RESTORE = "restore this class's migrations directory as the base branch has it";
const CLOCK = "check this machine's clock first";
const regenerate = (from: string) => `regenerate from ${from} on`;

/** Every planted case that fails, with what its message must name. */
const failing: Record<string, () => { rule: string; names: string[]; fix: string }> = {
  'when-below': () => ({
    rule: 'Room: order:',
    names: [tag('when-below', 1), tag('when-below', 0)],
    fix: CLOCK,
  }),
  'when-equal': () => ({
    rule: 'Room: order:',
    names: [tag('when-equal', 1), tag('when-equal', 0)],
    fix: CLOCK,
  }),
  'merge-in-order': () => ({
    rule: 'Room: chain:',
    names: [tag('merge-in-order', 2), tag('merge-in-order', 1)],
    fix: regenerate(tag('merge-in-order', 2)),
  }),
  'merge-out-of-order': () => ({
    rule: 'Room: chain:',
    names: [tag('merge-out-of-order', 2), tag('merge-out-of-order', 1)],
    fix: regenerate(tag('merge-out-of-order', 2)),
  }),
  'merge-out-of-order-raised': () => ({
    rule: 'Room: chain:',
    names: [tag('merge-out-of-order-raised', 2), tag('merge-out-of-order-raised', 1)],
    fix: regenerate(tag('merge-out-of-order-raised', 2)),
  }),
  'merge-two-entries': () => ({
    rule: 'Room: chain:',
    names: [tag('merge-two-entries', 2), tag('merge-two-entries', 1)],
    fix: regenerate(tag('merge-two-entries', 2)),
  }),
  'unnamed-snapshot': () => ({
    rule: 'Room: chain:',
    names: ['meta/0002_snapshot.json', tag('unnamed-snapshot', 1), tag('unnamed-snapshot', 0)],
    fix: 'delete meta/0002_snapshot.json',
  }),
  'rebase-branch-side': () => ({
    rule: 'Room: consistency:',
    names: [
      ...unnamedSqls('rebase-branch-side'),
      tag('rebase-branch-side', 1),
      tag('rebase-branch-side', 0),
    ],
    fix: RESTORE,
  }),
  'migrations-js-lost-key': () => ({
    rule: 'Room: consistency:',
    names: ['m0002', tag('migrations-js-lost-key', 2), tag('migrations-js-lost-key', 1)],
    fix: RESTORE,
  }),
  'migrations-js-inline-journal': () => ({
    rule: 'Room: consistency:',
    names: [
      "migrations.js's journal",
      tag('migrations-js-inline-journal', 2),
      tag('migrations-js-inline-journal', 1),
    ],
    fix: RESTORE,
  }),
  'rebase-main-journal-branch-js': () => ({
    rule: 'Room: consistency:',
    names: [
      ...unnamedSqls('rebase-main-journal-branch-js'),
      tag('rebase-main-journal-branch-js', 1),
      tag('rebase-main-journal-branch-js', 0),
    ],
    fix: RESTORE,
  }),
  'listed-no-directory': () => ({
    rule: 'Room: src/worker.generated.ts lists Room',
    names: ['drizzle/Room/meta/_journal.json'],
    fix: 'git checkout origin/<base> -- drizzle/Room',
  }),
  unmarked: () => ({
    rule: 'Room: mark:',
    names: [`${tag('unmarked', 1)}.sql`, tag('unmarked', 0)],
    fix: regenerate(tag('unmarked', 1)),
  }),
  'second-class': () => ({
    rule: 'Lobby: order:',
    names: [tag('second-class', 1, 'Lobby'), tag('second-class', 0, 'Lobby')],
    fix: CLOCK,
  }),
};

/** Every planted case that passes: an in-order journal, a new class's empty set, and each case after its fix. */
const passing = [
  'in-order',
  'empty-class',
  ...Object.keys(failing)
    .filter((name) => name !== 'second-class')
    .map((name) => `${name}-fixed`),
];

describe('the migration rules on planted trees', () => {
  it('has a fixture for every case and a case for every fixture', () => {
    expect(Object.keys(planted).sort()).toEqual([...Object.keys(failing), ...passing].sort());
  });

  it.each(Object.keys(failing))(
    'fails %s, naming the entry, the one before it and the fix',
    (name) => {
      const message = failure(name);
      const { rule, names, fix } = failing[name]!();
      expect(message.startsWith(rule)).toBe(true);
      for (const named of names) expect(message).toContain(named);
      expect(message).toContain(fix);
    },
  );

  it.each(passing)('passes %s', (name) => {
    expect(checkClasses(tree(name).listed, tree(name).classes)).toEqual([]);
  });

  it('says after every fix to delete the local object state', () => {
    for (const name of Object.keys(failing).filter((name) => name !== 'listed-no-directory')) {
      expect(failure(name)).toContain('DrizzleError: Rollback');
    }
  });
});
