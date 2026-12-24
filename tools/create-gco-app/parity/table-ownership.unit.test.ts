/**
 * A generated Worker holds a module to its own tables twice: ESLint's `local/schema-ownership` in the editor, and the
 * architecture test's `tableProblems()`. Both read `tests/cross-module-queries.ts`, so one table of cases holds both.
 */
import { mkdirSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';

import rules from '@galanov-and-co/eslint-rules';
import { Linter } from 'eslint';
import tseslint from 'typescript-eslint';
import { afterAll, describe, expect, it } from 'vitest';

import { tableProblems } from '../templates/components/worker/base/tests/helpers/table-scan.js';

const MODULES = ['audit', 'orders', 'users'];
const FILE = 'orders/repository.ts';
const LIST = 'tests/cross-module-queries.ts: ordersWithBuyers in src/orders/repository.ts';

/** The one listed function of the cases. */
const LISTED = {
  file: FILE,
  function: 'ordersWithBuyers',
  tables: ['users__profile'],
  reason: 'one read for the order list',
};

const project = mkdtempSync(path.join(tmpdir(), 'cga-table-ownership-'));
for (const module of MODULES) mkdirSync(path.join(project, 'src', module), { recursive: true });
afterAll(() => rmSync(project, { recursive: true, force: true }));

type Queries = readonly (typeof LISTED)[];

function lint(file: string, content: string, queries: Queries): string[] {
  return new Linter({ cwd: project })
    .verify(
      content,
      {
        files: ['**/*.ts'],
        languageOptions: { parser: tseslint.parser },
        plugins: { local: rules },
        rules: {
          'local/schema-ownership': [
            'error',
            { schemaPaths: ['#schema'], crossModuleQueries: queries },
          ],
        },
      },
      path.join(project, 'src', file),
    )
    .map((message) => message.message);
}

const scan = (file: string, content: string, queries: Queries): string[] =>
  tableProblems({
    files: [{ path: file, content }],
    modules: new Set(MODULES),
    schemaPaths: ['#schema'],
    queries,
  });

const IMPORT = "import {\n  profile,\n} from '#schema/users';\n";
const fn = (body: string, name = 'ordersWithBuyers') =>
  `export function ${name}(db: Db) { ${body} }\n`;

const USE = `src/${FILE}: ordersWithBuyers uses users__profile`;
const WHOLE = `src/${FILE}: the file uses '#schema/users' as a whole`;

interface Case {
  readonly what: string;
  readonly file?: string;
  readonly code: string;
  /** The tables of the entry, `LISTED`'s when left out. */
  readonly tables?: string[];
  /** The architecture test's problems with an empty list, and with the entry in it. */
  readonly unlisted: readonly string[];
  readonly listed: readonly string[];
}

const CASES: readonly Case[] = [
  {
    what: "an import of another module's table",
    code: IMPORT + fn('return db.select().from(profile);'),
    unlisted: [USE],
    listed: [],
  },
  {
    what: "another module's table named in SQL",
    code: fn('return db.all(sql`SELECT ${1} FROM users__profile`);'),
    unlisted: [USE],
    listed: [],
  },
  {
    what: 'an arrow function and a renamed import',
    code: "import { profile as p } from '#schema/users';\nexport const ordersWithBuyers = () => p;\n",
    unlisted: [USE],
    listed: [],
  },
  {
    what: 'an export that carries its module, as its table does',
    code: "import { users__profile } from '#schema/users';\n" + fn('return users__profile;'),
    unlisted: [USE],
    listed: [],
  },
  {
    what: 'an entry of two tables',
    tables: ['users__profile', 'audit__event'],
    code: IMPORT + fn('return [profile, sql`SELECT * FROM audit__event`];'),
    unlisted: [USE, `src/${FILE}: ordersWithBuyers uses audit__event`],
    listed: [],
  },
  {
    what: 'the listed function gone',
    code: IMPORT + fn('return profile;', 'buyers'),
    unlisted: [`src/${FILE}: buyers uses users__profile`],
    listed: [`src/${FILE}: buyers uses users__profile`, `${LIST} is gone`],
  },
  {
    what: 'a table its entry does not name',
    code: IMPORT + fn('return [profile, sql`SELECT * FROM audit__event`];'),
    unlisted: [USE, `src/${FILE}: ordersWithBuyers uses audit__event`],
    listed: [`src/${FILE}: ordersWithBuyers uses audit__event`],
  },
  {
    what: 'a use outside the listed function',
    code: IMPORT + fn('return profile;') + 'export const p = profile;\n',
    unlisted: [USE, `src/${FILE}: the file uses users__profile`],
    listed: [`src/${FILE}: the file uses users__profile`],
  },
  {
    what: 'a namespace import',
    code: "import * as users from '#schema/users';\n" + fn("return [users, 'users__profile'];"),
    unlisted: [WHOLE, USE],
    listed: [WHOLE],
  },
  {
    what: 'a re-export',
    code: "export { profile } from '#schema/users';\n" + fn("return 'users__profile';"),
    unlisted: [WHOLE, USE],
    listed: [WHOLE],
  },
  {
    what: "a foreign key to another module's table",
    file: 'orders/schema.ts',
    code:
      "import { profile } from '../users/schema.js';\n" +
      "export const order = sqliteTable('orders__order', { user: text('user').references(() => profile.id) });\n",
    unlisted: [],
    listed: [`${LIST} is gone`],
  },
  {
    what: 'its own tables, a member of the same name and a name no module owns',
    code:
      "import { order } from '#schema/orders';\n" +
      fn("return [order, 'orders__order', 'card__title', { profile: 1 }];"),
    unlisted: [],
    listed: [`${LIST} does not use users__profile`],
  },
];

describe("a module's use of another module's tables", () => {
  it.each(CASES)('$what', ({ file = FILE, code, tables = LISTED.tables, unlisted, listed }) => {
    const queries = [{ ...LISTED, tables }];
    expect(scan(file, code, [])).toEqual(unlisted);
    expect(scan(file, code, queries)).toEqual(listed);
    // The lint reads one file at a time, so an entry's unused table and another file's entry are the test's alone.
    const inFile = listed.filter(
      (line) => !line.endsWith('does not use users__profile') && file === FILE,
    );
    expect(lint(file, code, []).length > 0, 'lint with an empty list').toBe(unlisted.length > 0);
    expect(lint(file, code, queries).length > 0, 'lint with the entry').toBe(inFile.length > 0);
  });

  it("refuses a host's relative import of another module's schema outside a schema file", () => {
    const code = "import { profile } from '../users/schema.js';\n" + fn('return profile;');
    expect(scan(FILE, code, [])).toEqual([USE]);
  });
});
