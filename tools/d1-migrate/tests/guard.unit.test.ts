/**
 * The pure check on SQL derived from real drizzle-kit 0.31.11 output: the shapes drizzle-kit
 * cannot be made to write (a half block, a `DROP COLUMN` kept before a rebuild, a `__new_` in a
 * first migration) and the drop walk's classes.
 */
import { describe, expect, it } from 'vitest';

import { checkFills, checkMigration, splitStatements, type Snapshot, type SnapshotTable } from '../src/rebuild-guard.js';

const BP = '--> statement-breakpoint';

function table(columns: string[], keysTo: string[] = []): SnapshotTable {
  return {
    columns: Object.fromEntries(columns.map((c) => [c, { name: c }])),
    foreignKeys: Object.fromEntries(keysTo.map((to, i) => [`fk${i}`, { tableTo: to }])),
  };
}
function snap(tables: Record<string, SnapshotTable>, renames: Record<string, string> = {}): Snapshot {
  return {
    tables,
    _meta: { tables: Object.fromEntries(Object.entries(renames).map(([f, t]) => [`"${f}"`, `"${t}"`])) },
  };
}

/** drizzle-kit's rebuild block for `t`, its fill list `cols`, double-quoted as it writes them. */
function rebuild(t: string, cols: string[], fk = ''): string[] {
  const list = cols.map((c) => `"${c}"`).join(', ');
  return [
    `CREATE TABLE \`__new_${t}\` (\n\t${cols.map((c) => `\`${c}\` text`).join(',\n\t')}${fk}\n);\n`,
    `INSERT INTO \`__new_${t}\`(${list}) SELECT ${list} FROM \`${t}\`;`,
    `DROP TABLE \`${t}\`;`,
    `ALTER TABLE \`__new_${t}\` RENAME TO \`${t}\`;`,
  ];
}
const sql = (...statements: string[]): string => statements.join(BP);
const pragma = (on: boolean): string => `PRAGMA foreign_keys=${on ? 'ON' : 'OFF'};`;

describe('split', () => {
  it('splits at breakpoints, and at statement ends with breakpoints false, ignoring quoted semicolons', () => {
    expect(splitStatements(`A;${BP}\nB;`, true)).toEqual(['A;', 'B;']);
    expect(splitStatements("CREATE TABLE `a;b` (`c` text DEFAULT ';');\nDROP TABLE `x`;", false)).toEqual([
      "CREATE TABLE `a;b` (`c` text DEFAULT ';');",
      'DROP TABLE `x`;',
    ]);
  });
});

describe('no previous snapshot', () => {
  it('a __new_ statement in a first migration is unrecognised; one without passes', () => {
    const newSnapshot = snap({ users: table(['id', 'name']) });
    expect(
      checkFills({ sql: sql(...rebuild('users', ['id', 'name'])), breakpoints: true, previousSnapshot: null, newSnapshot })
        .unrecognised,
    ).toMatch(/no previous snapshot/);
    expect(
      checkFills({
        sql: 'CREATE TABLE `users` (\n\t`id` integer PRIMARY KEY NOT NULL\n);\n',
        breakpoints: true,
        previousSnapshot: null,
        newSnapshot,
      }),
    ).toEqual({ fills: [], indexes: [] });
  });
});

describe('replay', () => {
  const previousSnapshot = snap({ users: table(['id', 'name', 'y']) }, {});
  it('a DROP COLUMN before a rebuild leaves the column out: a fill naming it is refused', () => {
    const result = checkFills({
      sql: sql('ALTER TABLE `users` DROP COLUMN `y`;', pragma(false), ...rebuild('users', ['id', 'name', 'y']), pragma(true)),
      breakpoints: true,
      previousSnapshot,
      newSnapshot: snap({ users: table(['id', 'name', 'y']) }),
    });
    expect(result.fills).toEqual([{ table: 'users', column: 'y' }]);
  });
  it('ADD and RENAME COLUMN before a rebuild (double-quoted, as drizzle-kit writes it) are replayed', () => {
    const result = checkFills({
      sql: sql(
        'ALTER TABLE `users` RENAME TO `members`;',
        'ALTER TABLE `members` RENAME COLUMN "y" TO "z";',
        'ALTER TABLE `members` ADD `x` text;',
        'DROP INDEX `users_name_idx`;',
        ...rebuild('members', ['id', 'name', 'z', 'x']),
      ),
      breakpoints: true,
      previousSnapshot: snap({ users: { ...table(['id', 'name', 'y']), indexes: { users_name_idx: {} } } }),
      newSnapshot: snap({ members: table(['id', 'name', 'z', 'x']) }, { users: 'members' }),
    });
    expect(result).toEqual({ fills: [], indexes: [] });
  });
  it('a case-only difference is the same column, as SQLite resolves names', () => {
    const result = checkFills({
      sql: sql(...rebuild('users', ['ID', 'Name', 'Y'])),
      breakpoints: true,
      previousSnapshot,
      newSnapshot: snap({ users: table(['ID', 'Name', 'Y']) }),
    });
    expect(result.fills).toEqual([]);
  });
});

describe('unrecognised', () => {
  const previousSnapshot = snap({ users: table(['id', 'name']) });
  const newSnapshot = snap({ users: table(['id', 'name']) });
  const check = (text: string): string | undefined =>
    checkFills({ sql: text, breakpoints: true, previousSnapshot, newSnapshot }).unrecognised;
  const [create, insert, drop, rename] = rebuild('users', ['id', 'name']) as [string, string, string, string];

  it('a half block', () => {
    expect(check(sql(create, insert))).toMatch(/incomplete/);
    expect(check(sql(create, insert, rename))).toBe('the rebuild of `users` has no DROP TABLE');
    expect(check(sql(insert, drop, rename))).toBeDefined();
  });
  it('unequal lists', () => {
    expect(check(sql(create, 'INSERT INTO `__new_users`("id", "name") SELECT "id", "nick" FROM `users`;', drop, rename))).toMatch(
      /unequal/,
    );
  });
  it('an unparseable name', () => {
    expect(check(sql(create, 'INSERT INTO `__new_users`("id", name) SELECT "id", name FROM `users`;', drop, rename))).toBeDefined();
  });
  it('a fill from another table, and a table not in the previous snapshot', () => {
    expect(check(sql(create, 'INSERT INTO `__new_users`("id", "name") SELECT "id", "name" FROM `other`;', drop, rename))).toMatch(
      /another table/,
    );
    expect(
      checkFills({ sql: sql(...rebuild('ghost', ['id'])), breakpoints: true, previousSnapshot, newSnapshot }).unrecognised,
    ).toMatch(/not in the previous snapshot/);
  });
  it('an ALTER this check does not model, and a rename the snapshot does not name', () => {
    expect(check(sql('ALTER TABLE `users` ALTER COLUMN `name` SET NOT NULL;', create, insert, drop, rename))).toMatch(
      /statement 1: this check cannot read it/,
    );
    expect(check(sql('ALTER TABLE `people` RENAME TO `users`;', create, insert, drop, rename))).toMatch(/renames/);
  });
  it('a CREATE INDEX before the rebuild is a known shape', () => {
    const result = checkFills({
      sql: sql('CREATE INDEX `users_name_idx` ON `users` (`name`);', create, insert, drop, rename),
      breakpoints: true,
      previousSnapshot,
      newSnapshot,
    });
    expect(result).toEqual({ fills: [], indexes: [{ table: 'users', index: 'users_name_idx' }] });
  });
  it('a name that only contains __new_ is not a rebuild', () => {
    const prev = snap({ orders__new_items: table(['id']) });
    expect(
      checkFills({
        sql: 'ALTER TABLE `orders__new_items` ADD `x` text;',
        breakpoints: true,
        previousSnapshot: prev,
        newSnapshot: snap({ orders__new_items: table(['id', 'x']) }),
      }),
    ).toEqual({ fills: [], indexes: [] });
  });
});

describe('referenced', () => {
  const fk = (to: string): string => `,\n\tFOREIGN KEY (\`pid\`) REFERENCES \`${to}\`(\`id\`) ON UPDATE no action ON DELETE cascade`;
  it('a parent rebuilt after its child block, the child key in the previous snapshot: rebuilt, referenced', () => {
    const result = checkMigration({
      sql: sql(pragma(false), ...rebuild('child', ['id', 'pid', 'm'], fk('parent')), pragma(true), ...rebuild('parent', ['id', 'n'])),
      breakpoints: true,
      previousSnapshot: snap({ parent: table(['id', 'n']), child: table(['id', 'pid', 'm'], ['parent']) }),
      newSnapshot: snap({ parent: table(['id', 'n']), child: table(['id', 'pid', 'm'], ['parent']) }),
    });
    expect(result.drops).toEqual([{ table: 'parent', kind: 'rebuilt-referenced', referencing: ['child'] }]);
  });
  it('keys under renamed tables: RN_P reads the old child key to parent as a key to mother', () => {
    const result = checkMigration({
      sql: sql('ALTER TABLE `parent` RENAME TO `mother`;', pragma(false), ...rebuild('mother', ['id', 'n']), pragma(true)),
      breakpoints: true,
      previousSnapshot: snap({ parent: table(['id', 'n']), child: table(['id', 'pid'], ['parent']) }),
      newSnapshot: snap({ mother: table(['id', 'n']), child: table(['id', 'pid'], ['mother']) }, { parent: 'mother' }),
    });
    expect(result.drops).toEqual([{ table: 'mother', kind: 'rebuilt-referenced', referencing: ['child'] }]);
  });
  it("SK's file is self-referencing, not key added first", () => {
    const result = checkMigration({
      sql: sql(pragma(false), ...rebuild('node', ['id', 'pid'], fk('node')), pragma(true)),
      breakpoints: true,
      previousSnapshot: snap({ node: table(['id', 'pid']) }),
      newSnapshot: snap({ node: table(['id', 'pid'], ['node']) }),
    });
    expect(result.drops).toEqual([{ table: 'node', kind: 'rebuilt-self-referencing', referencing: ['node'] }]);
  });
  it('a child block before its parent, its key not in the previous snapshot: key added first', () => {
    const result = checkMigration({
      sql: sql(pragma(false), ...rebuild('child', ['id', 'pid'], fk('parent')), pragma(true), ...rebuild('parent', ['id', 'n'])),
      breakpoints: true,
      previousSnapshot: snap({ parent: table(['id', 'n']), child: table(['id', 'pid']) }),
      newSnapshot: snap({ parent: table(['id', 'n']), child: table(['id', 'pid'], ['parent']) }),
    });
    expect(result.drops).toEqual([{ table: 'parent', kind: 'rebuilt-key-added-first', referencing: ['child'] }]);
  });
  it('an ADD of a key column adds no referencing row', () => {
    const result = checkMigration({
      sql: sql(
        'ALTER TABLE `child` ADD `pid` integer REFERENCES parent(id);',
        pragma(false),
        ...rebuild('parent', ['id', 'n']),
        pragma(true),
      ),
      breakpoints: true,
      previousSnapshot: snap({ parent: table(['id', 'n']), child: table(['id']) }),
      newSnapshot: snap({ parent: table(['id', 'n']), child: table(['id', 'pid'], ['parent']) }),
    });
    expect(result.drops).toEqual([]);
  });
  it('a parent dropped while a surviving child references it: dropped, still referenced', () => {
    const result = checkMigration({
      sql: sql('DROP TABLE `parent`;', pragma(false), ...rebuild('child', ['id', 'pid']), pragma(true)),
      breakpoints: true,
      previousSnapshot: snap({ parent: table(['id']), child: table(['id', 'pid'], ['parent']) }),
      newSnapshot: snap({ child: table(['id', 'pid']) }),
    });
    expect(result.drops).toEqual([{ table: 'parent', kind: 'dropped-still-referenced', referencing: ['child'] }]);
  });
  it('checkFills leaves the drop check out', () => {
    const input = {
      sql: sql('DROP TABLE `parent`;'),
      breakpoints: true,
      previousSnapshot: snap({ parent: table(['id']), child: table(['id', 'pid'], ['parent']) }),
      newSnapshot: snap({ child: table(['id', 'pid'], ['parent']) }),
    };
    expect(checkFills(input)).toEqual({ fills: [], indexes: [] });
    expect(checkMigration(input).drops).toHaveLength(1);
  });
});

/** The shapes drizzle-kit 0.31.11 does not write but a later release might: each stops generate. */
describe('fails closed', () => {
  const previousSnapshot = snap({ parent: table(['id']), child: table(['id', 'pid'], ['parent']) });
  const newSnapshot = snap({ child: table(['id', 'pid'], ['parent']) });
  const drop = (text: string, breakpoints = true): ReturnType<typeof checkMigration> =>
    checkMigration({ sql: text, breakpoints, previousSnapshot, newSnapshot });
  const unread = { fills: [], indexes: [], drops: [] };
  const users = { previousSnapshot: snap({ users: table(['id', 'name']) }), newSnapshot: snap({ users: table(['id', 'name', 'x']) }) };

  it('a double-quoted __new_ rebuild is read: a fill naming a column the table lacks is refused', () => {
    const text = sql(
      'CREATE TABLE "__new_users" (\n\t"id" text,\n\t"name" text,\n\t"x" text\n);\n',
      'INSERT INTO "__new_users"("id", "name", "x") SELECT "id", "name", "x" FROM "users";',
      'DROP TABLE "users";',
      'ALTER TABLE "__new_users" RENAME TO "users";',
    );
    expect(checkMigration({ sql: text, breakpoints: true, ...users })).toEqual({
      fills: [{ table: 'users', column: 'x' }],
      indexes: [],
      drops: [],
    });
  });
  it('a bracket-quoted or upper-case __new_ rebuild is unrecognised', () => {
    const bracket = sql(
      'CREATE TABLE [__new_users] (\n\t[id] text,\n\t[name] text,\n\t[x] text\n);\n',
      'INSERT INTO [__new_users]([id], [name], [x]) SELECT [id], [name], [x] FROM [users];',
      'DROP TABLE [users];',
      'ALTER TABLE [__new_users] RENAME TO [users];',
    );
    expect(checkMigration({ sql: bracket, breakpoints: true, ...users })).toEqual({
      ...unread,
      unrecognised: 'statement 1: this check cannot read it: CREATE TABLE [__new_users] ( [id] text, [name] text, [x] text );',
    });
    expect(checkMigration({ sql: bracket.split(BP)[1] ?? '', breakpoints: true, ...users })).toEqual({
      ...unread,
      unrecognised:
        'statement 1: this check cannot read its INSERT INTO: INSERT INTO [__new_users]([id], [name], [x]) SELECT [id], [name], [x] FROM [users];',
    });
    const upper = sql(...rebuild('users', ['id', 'name', 'x'])).replaceAll('__new_', '__NEW_');
    expect(checkMigration({ sql: upper, breakpoints: true, ...users })).toEqual({
      ...unread,
      unrecognised:
        'statement 2: an INSERT outside a rebuild: INSERT INTO `__NEW_users`("id", "name", "x") SELECT "id", "name", "x" FROM `users`;',
    });
  });
  it('a comment before a DROP TABLE of a referenced table is unrecognised, in both modes', () => {
    expect(drop(sql('-- drop the parent\nDROP TABLE `parent`;'))).toEqual({
      ...unread,
      unrecognised: 'statement 1 has a comment: -- drop the parent DROP TABLE `parent`;',
    });
    expect(drop('/* drop */ DROP TABLE `parent`;', false)).toEqual({
      ...unread,
      unrecognised: 'the migration has a comment',
    });
  });
  it('an unquoted or schema-qualified DROP TABLE of a referenced table is unrecognised', () => {
    const reason = (text: string): object => ({ ...unread, unrecognised: `statement 1: this check cannot read its DROP TABLE: ${text}` });
    expect(drop(sql('DROP TABLE parent;'))).toEqual(reason('DROP TABLE parent;'));
    expect(drop(sql('DROP TABLE `main`.`parent`;'))).toEqual(reason('DROP TABLE `main`.`parent`;'));
    expect(drop('DROP TABLE parent;', false)).toEqual(reason('DROP TABLE parent;'));
  });
  it('an unreadable RENAME TO or INSERT INTO is unrecognised', () => {
    expect(drop(sql('ALTER TABLE parent RENAME TO mother;')).unrecognised).toBe(
      'statement 1: this check cannot read its RENAME TO: ALTER TABLE parent RENAME TO mother;',
    );
    expect(drop(sql('INSERT INTO `parent` VALUES (1);')).unrecognised).toBe(
      'statement 1: this check cannot read its INSERT INTO: INSERT INTO `parent` VALUES (1);',
    );
  });
  it('a rebuild round trip through a table not named __new_ is unrecognised', () => {
    const text = sql(
      'CREATE TABLE `tmp_users` AS SELECT * FROM `users`;',
      'DROP TABLE `users`;',
      'CREATE TABLE `users` (\n\t`id` text,\n\t`name` text,\n\t`x` text\n);\n',
      'INSERT INTO `users`("id", "name", "x") SELECT "id", "name", "x" FROM `tmp_users`;',
      'DROP TABLE `tmp_users`;',
    );
    expect(checkMigration({ sql: text, breakpoints: true, ...users }).unrecognised).toBe(
      'statement 1: this check cannot read it: CREATE TABLE `tmp_users` AS SELECT * FROM `users`;',
    );
    const withoutCreateAs = text.split(BP).slice(1).join(BP);
    expect(checkMigration({ sql: withoutCreateAs, breakpoints: true, ...users }).unrecognised).toBe(
      'statement 3: an INSERT outside a rebuild: INSERT INTO `users`("id", "name", "x") SELECT "id", "name", "x" FROM `tmp_users`;',
    );
  });
  describe('an unquoted statement before a rebuild under a table rename is unrecognised', () => {
    const renamed = {
      previousSnapshot: snap({ members: table(['id', 'y']) }),
      newSnapshot: snap({ users: table(['id', 'y', 'x']) }, { members: 'users' }),
    };
    const block = rebuild('users', ['id', 'y', 'x']);
    it.each([
      ['DROP COLUMN', 'ALTER TABLE members DROP COLUMN y;'],
      ['RENAME COLUMN', 'ALTER TABLE members RENAME COLUMN y TO z;'],
      ['CREATE INDEX', 'CREATE INDEX idx ON members (y);'],
    ])('%s', (_, first) => {
      const text = sql('ALTER TABLE `members` RENAME TO `users`;', first, pragma(false), ...block, pragma(true));
      expect(checkMigration({ sql: text, breakpoints: true, ...renamed })).toEqual({
        ...unread,
        unrecognised: `statement 2: this check cannot read it: ${first}`,
      });
    });
  });
  it.each([
    ['an UPDATE', 'UPDATE `users` SET `name` = \'x\';'],
    ['a DELETE', 'DELETE FROM `users`;'],
    ['a PRAGMA other than foreign_keys', 'PRAGMA legacy_alter_table=ON;'],
  ])('%s anywhere is unrecognised, before or after the rebuild', (_, unknown) => {
    const block = rebuild('users', ['id', 'name', 'x']);
    for (const [text, at] of [
      [sql(unknown, ...block), 1],
      [sql(...block, unknown), block.length + 1],
    ] as const) {
      expect(checkMigration({ sql: text, breakpoints: true, ...users })).toEqual({
        ...unread,
        unrecognised: `statement ${at}: this check cannot read it: ${unknown}`,
      });
    }
  });
  it('drizzle-kit\'s PRAGMA foreign_keys, CREATE VIEW and DROP VIEW pass', () => {
    const text = sql(
      'DROP VIEW `v_old`;',
      pragma(false),
      ...rebuild('users', ['id', 'name', 'x']),
      pragma(true),
      'CREATE VIEW `v` AS select "id" from "users";',
    );
    expect(checkMigration({ sql: text, breakpoints: true, ...users })).toEqual({
      fills: [{ table: 'users', column: 'x' }],
      indexes: [],
      drops: [],
    });
  });
  describe('a statement inside or between a rebuild\'s statements is unrecognised', () => {
    // A fill naming only columns `users` has, so the block alone is accepted.
    const block = rebuild('users', ['id', 'name']);
    const inside = (at: number, statement: string): string =>
      sql(pragma(false), ...block.slice(0, at), statement, ...block.slice(at), pragma(true));
    it.each([
      ['DROP COLUMN', 'ALTER TABLE `users` DROP COLUMN `name`;'],
      ['RENAME COLUMN', 'ALTER TABLE `users` RENAME COLUMN "name" TO "nick";'],
      ['CREATE INDEX', 'CREATE INDEX `users_name_idx` ON `users` (`name`);'],
    ])('%s between CREATE TABLE and INSERT', (_, statement) => {
      expect(checkMigration({ sql: inside(1, statement), breakpoints: true, ...users })).toEqual({
        ...unread,
        unrecognised: `statement 3: inside the rebuild of \`users\`, where drizzle-kit writes only its INSERT, DROP TABLE and RENAME TO: ${statement}`,
      });
    });
    it.each([
      ['between INSERT and DROP TABLE', 2, 4],
      ['between DROP TABLE and RENAME TO', 3, 5],
    ])('any statement %s', (_, at, n) => {
      const statement = 'CREATE VIEW `v` AS select "id" from "users";';
      expect(checkMigration({ sql: inside(at, statement), breakpoints: true, ...users })).toEqual({
        ...unread,
        unrecognised: `statement ${String(n)}: inside the rebuild of \`users\`, where drizzle-kit writes only its INSERT, DROP TABLE and RENAME TO: ${statement}`,
      });
    });
    it('any statement between a PRAGMA and its rebuild, or a PRAGMA where drizzle-kit writes none', () => {
      const view = 'DROP VIEW `v`;';
      const misplaced = 'statement 1: a PRAGMA foreign_keys where drizzle-kit does not write one: PRAGMA foreign_keys=OFF;';
      expect(checkMigration({ sql: sql(pragma(false), view, ...block, pragma(true)), breakpoints: true, ...users })).toEqual({
        ...unread,
        unrecognised: misplaced,
      });
      expect(checkMigration({ sql: sql(pragma(false), ...block, view, pragma(true)), breakpoints: true, ...users })).toEqual({
        ...unread,
        unrecognised: 'statement 7: a PRAGMA foreign_keys where drizzle-kit does not write one: PRAGMA foreign_keys=ON;',
      });
      expect(checkMigration({ sql: sql(pragma(false), view), breakpoints: true, ...users })).toEqual({
        ...unread,
        unrecognised: misplaced,
      });
    });
  });
  it('a statement that ends inside an open quote is unrecognised, in both modes', () => {
    // drizzle-kit 0.31.11's output for two raw-SQL views, `select 'a` and `select '; DELETE FROM users; select 'b'`.
    // SQLite reads the whole file, so the first view's open quote swallows the breakpoint and the DELETE runs.
    const views = "CREATE VIEW `v` AS select 'a;--> statement-breakpoint\nCREATE VIEW `w` AS select '; DELETE FROM users; select 'b';";
    expect(checkMigration({ sql: views, breakpoints: true, ...users })).toEqual({
      ...unread,
      unrecognised: "statement 1 ends inside an open quote: CREATE VIEW `v` AS select 'a;",
    });
    expect(checkMigration({ sql: "CREATE VIEW `v` AS select 'a;", breakpoints: false, ...users })).toEqual({
      ...unread,
      unrecognised: 'the migration ends inside an open quote',
    });
  });
  it('two statements in one breakpoint chunk are unrecognised', () => {
    expect(drop(sql('DROP TABLE `other`;\nDROP TABLE `parent`;'))).toEqual({
      ...unread,
      unrecognised: 'statement 1 holds more than one statement: DROP TABLE `other`; DROP TABLE `parent`;',
    });
  });
  it('keywords inside quoted names do not count', () => {
    const prev = snap({ 'drop table': table(['id']) });
    expect(
      checkMigration({
        sql: sql('ALTER TABLE `drop table` ADD `insert into` text;'),
        breakpoints: true,
        previousSnapshot: prev,
        newSnapshot: snap({ 'drop table': table(['id', 'insert into']) }),
      }),
    ).toEqual(unread);
  });
});
