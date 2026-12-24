// Captures real drizzle-kit generate runs for the object post-step's tests (`devkit-object-post-step.unit.test.ts`
// and the host template's `tests/post-step.integration.test.ts`), and writes the post-step's output the pool tests
// apply. Run by hand, from tools/create-gco-app after `pnpm install`, when create-gco-app's drizzle-kit pin moves (it
// equals the scaffold catalog's; `src/dependencies/drizzle-kit-pin.test.ts`):
//   node acceptance/fixtures/object-post-step/capture.mjs [case ...]   capture every case, or those named
//   node acceptance/fixtures/object-post-step/capture.mjs --post-only  rewrite only the pool cases' post-step output
// Each case is a list of schema steps that drizzle-kit (`dialect: 'sqlite', driver: 'durable-sqlite'`, the default
// `index` prefix) generates in turn, under a pseudo-terminal that answers each rename prompt with the case's next key
// (d1-migrate's `@lydell/node-pty`). A step's `triggers` are added to its migration, as a person adds them by hand. The migrations directory as drizzle-kit wrote it, `migrations.js` left out, goes
// to `<case>/kit/`, and `<case>/case.json` holds the class's `withoutRowid` list. A pool case lives in the host
// template's `tests/fixtures/post-step/`, with the post-step's output in `<case>/post/`; a unit-only case (refused,
// or not applied in an object) lives beside this file.
import {
  appendFileSync,
  cpSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { execFileSync } from 'node:child_process';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import path from 'node:path';

import { postStepClass } from '../../../templates/components/worker/durable-object/scripts/object-post-step.mjs';

const TOOL = path.resolve(import.meta.dirname, '../../..');
const KIT = path.join(TOOL, 'node_modules', '.bin', 'drizzle-kit');
const POOL_DIR = path.join(
  TOOL,
  'templates/components/worker/durable-object/tests/fixtures/post-step',
);
const UNIT_DIR = import.meta.dirname;
const POST_ONLY = process.argv.includes('--post-only');
const ONLY = process.argv.slice(2).filter((a) => !a.startsWith('--'));

/** Cases the pool tests do not apply: each refused, or read by the unit test alone. */
const UNIT = new Set([
  'numeric',
  'custom-type',
  'text-length',
  'cycle',
  'non-pk-key',
  'dropped-references-rebuilt',
  'rebuild-add-column',
  'rebuild-rename-column',
  'view-rebuild',
  'renamed-add-lost',
  'renamed-index',
  'renamed-drop-index',
  'later-child',
]);
/** The class's `withoutRowid` list, by case. */
const WITHOUT_ROWID = { 'without-rowid': ['kv'] };

const ESC = String.fromCharCode(27);
const RENAME = `${ESC}[B\r`;
const HEAD = `import { sql } from 'drizzle-orm';
import { check, customType, index, integer, numeric, sqliteTable, sqliteView, text, uniqueIndex, type AnySQLiteColumn } from 'drizzle-orm/sqlite-core';
`;

const P = (n = "text('n')") =>
  `export const parent = sqliteTable('parent', { id: integer('id').primaryKey(), n: ${n} });\n`;
const PNN = P("text('n').notNull()");
const C = (action, extra = '', table = 'child') =>
  `export const child = sqliteTable('${table}', { id: integer('id').primaryKey(), pid: integer('pid').references(() => parent.id, { onDelete: '${action}' })${extra} });\n`;
const CPLAIN = (extra = '', table = 'child') =>
  `export const child = sqliteTable('${table}', { id: integer('id').primaryKey(), pid: integer('pid')${extra} });\n`;
const G = (action = 'cascade') =>
  `export const grand = sqliteTable('grand', { id: integer('id').primaryKey(), cid: integer('cid').references(() => child.id, { onDelete: '${action}' }) });\n`;

const ACTIONS = ['cascade', 'set null', 'no action'];
const slug = (a) => a.replace(' ', '-');

/** Logs a member and counts it in its parent's row: several statements, and a `;` and an `END;` that end none. */
const MEMBER_ADDED = `CREATE TRIGGER \`member_added\` AFTER INSERT ON \`member\` WHEN NEW.\`pid\` IS NOT NULL BEGIN
  -- The log; the count follows
  INSERT INTO \`log\` (\`line\`) SELECT CASE NEW.\`role\` WHEN 'owner' THEN 'added; owner' ELSE 'added' END;
  UPDATE \`parent\` SET \`members\` = \`members\` + 1 WHERE \`id\` = NEW.\`pid\`;
END;`;

/** @type {Record<string, { steps: string[]; keys?: string[][]; triggers?: (string | undefined)[] }>} */
const CASES = {
  'strict-first': {
    steps: [
      `export const item = sqliteTable('example__item', { id: text('id').primaryKey(), name: text('name'), createdAt: integer('created_at').notNull() }, (t) => [index('example__item_name_idx').on(t.name)]);\nexport const tag = sqliteTable('example__tag', { id: integer('id').primaryKey(), label: text('label').notNull() });\n`,
    ],
  },
  'strict-rebuild': {
    steps: [
      `export const item = sqliteTable('example__item', { id: text('id').primaryKey(), name: text('name'), createdAt: integer('created_at').notNull() });\n`,
      `export const item = sqliteTable('example__item', { id: text('id').primaryKey(), name: text('name').notNull(), createdAt: integer('created_at').notNull() });\n`,
    ],
  },
  'without-rowid': {
    steps: [
      `export const kv = sqliteTable('kv', { k: text('k').primaryKey(), v: text('v') });\nexport const log = sqliteTable('log', { id: integer('id').primaryKey(), msg: text('msg') });\n`,
      `export const kv = sqliteTable('kv', { k: text('k').primaryKey(), v: text('v').notNull() });\nexport const log = sqliteTable('log', { id: integer('id').primaryKey(), msg: text('msg') });\n`,
    ],
  },
  numeric: {
    steps: [
      `export const price = sqliteTable('price', { id: integer('id').primaryKey(), amount: numeric('amount') });\n`,
    ],
  },
  'custom-type': {
    steps: [
      `const jsonb = customType<{ data: string }>({ dataType: () => 'jsonb' });\nexport const doc = sqliteTable('doc', { id: integer('id').primaryKey(), body: jsonb('body') });\n`,
    ],
  },
  'text-length': {
    steps: [
      `export const word = sqliteTable('word', { id: integer('id').primaryKey(), w: text('w', { length: 20 }) });\n`,
    ],
  },
  ...Object.fromEntries(
    ACTIONS.flatMap((a) => [
      [`referenced-${slug(a)}`, { steps: [P() + C(a), PNN + C(a)] }],
      [
        `self-referencing-${slug(a)}`,
        {
          steps: [
            `export const node = sqliteTable('node', { id: integer('id').primaryKey(), pid: integer('pid').references((): AnySQLiteColumn => node.id, { onDelete: '${a}' }), n: text('n') });\n`,
            `export const node = sqliteTable('node', { id: integer('id').primaryKey(), pid: integer('pid').references((): AnySQLiteColumn => node.id, { onDelete: '${a}' }), n: text('n').notNull() });\n`,
          ],
        },
      ],
      [`grandchild-${slug(a)}`, { steps: [P() + C(a) + G(a), PNN + C(a) + G(a)] }],
      [`dropped-parent-${slug(a)}`, { steps: [P() + C(a), CPLAIN()] }],
      [`dropped-parent-grandchild-${slug(a)}`, { steps: [P() + C(a) + G(a), CPLAIN() + G(a)] }],
      [
        `dropped-together-${slug(a)}`,
        {
          steps: [
            P() +
              C(a) +
              `export const other = sqliteTable('other', { id: integer('id').primaryKey() });\n`,
            `export const other = sqliteTable('other', { id: integer('id').primaryKey() });\n`,
          ],
        },
      ],
      [
        `child-drops-key-grandchild-${slug(a)}`,
        { steps: [P() + C(a) + G(a), PNN + CPLAIN() + G(a)] },
      ],
      [
        `child-drops-key-parent-drops-own-${slug(a)}`,
        {
          steps: [
            `export const other = sqliteTable('other', { id: integer('id').primaryKey() });\nexport const parent = sqliteTable('parent', { id: integer('id').primaryKey(), oid: integer('oid').references(() => other.id, { onDelete: '${a}' }), n: text('n') });\n` +
              C(a) +
              G(a),
            `export const other = sqliteTable('other', { id: integer('id').primaryKey() });\nexport const parent = sqliteTable('parent', { id: integer('id').primaryKey(), oid: integer('oid'), n: text('n').notNull() });\n` +
              CPLAIN() +
              G(a),
          ],
        },
      ],
    ]),
  ),
  // A parent column an earlier migration adds (`ALTER TABLE … ADD`), then the parent's rewritten rebuild: the pool
  // seeds a value in it after 0001 and reads it back after 0002.
  'added-column-then-rebuild': {
    steps: [
      P() + C('cascade'),
      P("text('n'), x: text('x')") + C('cascade'),
      P("text('n').notNull(), x: text('x')") + C('cascade'),
    ],
  },
  'child-gains-column': { steps: [P() + C('cascade'), PNN + C('cascade', ", x: text('x')")] },
  'child-loses-column': { steps: [P() + C('cascade', ", x: text('x')"), PNN + C('cascade')] },
  'child-gains-index': {
    steps: [
      P() + C('cascade'),
      PNN +
        `export const child = sqliteTable('child', { id: integer('id').primaryKey(), pid: integer('pid').references(() => parent.id, { onDelete: 'cascade' }) }, (t) => [index('child_pid_idx').on(t.pid)]);\n`,
    ],
  },
  'child-also-rebuilt': {
    steps: [P() + C('cascade', ", v: text('v')"), PNN + C('cascade', ", v: text('v').notNull()")],
  },
  'parent-own-index': {
    steps: [
      `export const parent = sqliteTable('parent', { id: integer('id').primaryKey(), n: text('n') }, (t) => [index('parent_n_idx').on(t.n)]);\n` +
        C('cascade'),
      `export const parent = sqliteTable('parent', { id: integer('id').primaryKey(), n: text('n').notNull() }, (t) => [index('parent_n_idx').on(t.n)]);\n` +
        C('cascade'),
    ],
  },
  'child-check': {
    steps: [
      P() +
        `export const child = sqliteTable('child', { id: integer('id').primaryKey(), pid: integer('pid').references(() => parent.id, { onDelete: 'cascade' }), v: integer('v') }, (t) => [check('child_v_positive', sql\`\${t.v} > 0\`), uniqueIndex('child_v_unique').on(t.v)]);\n`,
      PNN +
        `export const child = sqliteTable('child', { id: integer('id').primaryKey(), pid: integer('pid').references(() => parent.id, { onDelete: 'cascade' }), v: integer('v') }, (t) => [check('child_v_positive', sql\`\${t.v} > 0\`), uniqueIndex('child_v_unique').on(t.v)]);\n`,
    ],
  },
  'unrelated-index': {
    steps: [
      P() +
        C('cascade') +
        `export const other = sqliteTable('other', { id: integer('id').primaryKey(), w: text('w') });\n`,
      PNN +
        C('cascade') +
        `export const other = sqliteTable('other', { id: integer('id').primaryKey(), w: text('w') }, (t) => [index('other_w_idx').on(t.w)]);\n`,
    ],
  },
  'new-view': {
    steps: [
      P() + C('cascade'),
      PNN +
        C('cascade') +
        `export const named = sqliteView('parent_named').as((qb) => qb.select().from(parent));\n`,
    ],
  },
  'generated-column': {
    steps: [
      `export const parent = sqliteTable('parent', { id: integer('id').primaryKey(), n: text('n'), up: text('up').generatedAlwaysAs(sql\`upper(n)\`, { mode: 'virtual' }) });\n` +
        C('cascade'),
      `export const parent = sqliteTable('parent', { id: integer('id').primaryKey(), n: text('n').notNull(), up: text('up').generatedAlwaysAs(sql\`upper(n)\`, { mode: 'virtual' }) });\n` +
        C('cascade'),
    ],
  },
  'key-added-first-x3': {
    steps: [P() + CPLAIN(", m: text('m')"), PNN + C('cascade', ", m: text('m').notNull()")],
  },
  'renamed-child-parent-rebuilt': {
    steps: [P() + C('cascade'), PNN + C('cascade', '', 'kid')],
    keys: [[], [RENAME]],
  },
  'renamed-child-parent-dropped': {
    steps: [P() + C('cascade'), CPLAIN('', 'kid')],
    keys: [[], [RENAME]],
  },
  'renamed-parent-rebuilt': {
    steps: [
      P() + C('cascade'),
      `export const parent = sqliteTable('mother', { id: integer('id').primaryKey(), n: text('n').notNull() });\n` +
        C('cascade'),
    ],
    keys: [[], [RENAME]],
  },
  ...Object.fromEntries(
    ['cascade', 'set null'].map((a) => [
      `add-key-column-${slug(a)}`,
      {
        steps: [
          P() + `export const child = sqliteTable('child', { id: integer('id').primaryKey() });\n`,
          P() +
            `export const child = sqliteTable('child', { id: integer('id').primaryKey(), pid: integer('pid').references(() => parent.id, { onDelete: '${a}' }) });\n`,
        ],
      },
    ]),
  ),
  'case-q': {
    steps: [
      PNN,
      P() +
        `export const child = sqliteTable('child', { id: integer('id').primaryKey(), pid: integer('pid').references(() => parent.id, { onDelete: 'cascade' }) }, (t) => [index('child_pid_idx').on(t.pid)]);\n`,
    ],
  },
  'renamed-add-check': {
    steps: [
      P(),
      `export const parent = sqliteTable('mother', { id: integer('id').primaryKey(), n: text('n'), x: text('x') }, (t) => [check('mother_id_positive', sql\`\${t.id} > 0\`)]);\n`,
    ],
    keys: [[], [RENAME]],
  },
  'renamed-rename-column': {
    steps: [
      `export const parent = sqliteTable('parent', { id: integer('id').primaryKey(), n: text('n'), y: text('y') });\n`,
      `export const parent = sqliteTable('mother', { id: integer('id').primaryKey(), n: text('n').notNull(), z: text('z') });\n`,
    ],
    keys: [[], [RENAME, RENAME]],
  },
  'renamed-add-lost': {
    steps: [
      PNN,
      `export const parent = sqliteTable('mother', { id: integer('id').primaryKey(), n: text('n'), x: text('x') });\n`,
    ],
    keys: [[], [RENAME]],
  },
  'renamed-index': {
    steps: [
      P(),
      `export const parent = sqliteTable('mother', { id: integer('id').primaryKey(), n: text('n') }, (t) => [index('mother_n_idx').on(t.n), check('mother_id_positive', sql\`\${t.id} > 0\`)]);\n`,
    ],
    keys: [[], [RENAME]],
  },
  'renamed-drop-index': {
    steps: [
      `export const parent = sqliteTable('parent', { id: integer('id').primaryKey(), n: text('n') }, (t) => [index('parent_n_idx').on(t.n)]);\n`,
      `export const parent = sqliteTable('mother', { id: integer('id').primaryKey(), n: text('n') }, (t) => [check('mother_id_positive', sql\`\${t.id} > 0\`)]);\n`,
    ],
    keys: [[], [RENAME]],
  },
  'rebuild-add-column': {
    steps: [
      `export const users = sqliteTable('users', { id: integer('id').primaryKey(), name: text('name').notNull(), y: text('y').notNull() });\n`,
      `export const users = sqliteTable('users', { id: integer('id').primaryKey(), name: text('name').notNull(), y: text('y'), x: text('x') });\n`,
    ],
  },
  'rebuild-rename-column': {
    steps: [
      `export const users = sqliteTable('users', { id: integer('id').primaryKey(), name: text('name').notNull(), y: text('y').notNull(), x: text('x') });\n`,
      `export const users = sqliteTable('users', { id: integer('id').primaryKey(), name: text('name').notNull(), y: text('y'), z: text('z') });\n`,
    ],
    keys: [[], [RENAME]],
  },
  'view-rebuild': {
    steps: [
      P() +
        `export const named = sqliteView('parent_named').as((qb) => qb.select().from(parent));\n`,
      PNN +
        `export const named = sqliteView('parent_named').as((qb) => qb.select().from(parent));\n`,
    ],
  },
  cycle: {
    steps: [
      `export const a = sqliteTable('a', { id: integer('id').primaryKey(), bid: integer('bid').references((): AnySQLiteColumn => b.id), n: text('n') });\nexport const b = sqliteTable('b', { id: integer('id').primaryKey(), aid: integer('aid').references((): AnySQLiteColumn => a.id) });\n`,
      `export const a = sqliteTable('a', { id: integer('id').primaryKey(), bid: integer('bid').references((): AnySQLiteColumn => b.id), n: text('n').notNull() });\nexport const b = sqliteTable('b', { id: integer('id').primaryKey(), aid: integer('aid').references((): AnySQLiteColumn => a.id) });\n`,
    ],
  },
  'non-pk-key': {
    steps: [
      `export const parent = sqliteTable('parent', { id: integer('id').primaryKey(), code: text('code').unique(), n: text('n') });\nexport const child = sqliteTable('child', { id: integer('id').primaryKey(), pcode: text('pcode').references(() => parent.code) });\n`,
      `export const parent = sqliteTable('parent', { id: integer('id').primaryKey(), code: text('code').unique(), n: text('n').notNull() });\nexport const child = sqliteTable('child', { id: integer('id').primaryKey(), pcode: text('pcode').references(() => parent.code) });\n`,
    ],
  },
  'dropped-references-rebuilt': {
    steps: [
      P() +
        `export const mid = sqliteTable('mid', { id: integer('id').primaryKey(), pid: integer('pid').references(() => parent.id) });\nexport const leaf = sqliteTable('leaf', { id: integer('id').primaryKey(), mid: integer('mid').references(() => mid.id) });\n`,
      PNN +
        `export const leaf = sqliteTable('leaf', { id: integer('id').primaryKey(), mid: integer('mid') });\n`,
    ],
  },
  trigger: {
    steps: [
      P("text('n'), members: integer('members').notNull()"),
      P("text('n').notNull(), members: integer('members').notNull()") +
        `export const member = sqliteTable('member', { id: integer('id').primaryKey(), pid: integer('pid').references(() => parent.id), role: text('role') }, (t) => [index('member_pid_idx').on(t.pid)]);\nexport const log = sqliteTable('log', { id: integer('id').primaryKey(), line: text('line') });\n`,
    ],
    triggers: [undefined, MEMBER_ADDED],
  },
  'later-child': {
    steps: [
      P() + C('cascade'),
      PNN + C('cascade'),
      PNN +
        `export const child = sqliteTable('child', { id: integer('id').primaryKey(), pid: integer('pid').references(() => parent.id, { onDelete: 'cascade' }) }, (t) => [index('child_pid_idx').on(t.pid)]);\n` +
        G(),
    ],
  },
};

function run(cwd, keys) {
  const pty = createRequire(import.meta.url)(
    path.join(TOOL, '../d1-migrate/node_modules/@lydell/node-pty'),
  );
  return new Promise((resolve) => {
    const term = pty.spawn(KIT, ['generate', '--config', './drizzle.config.ts'], {
      cwd,
      cols: 200,
      rows: 50,
      env: { ...process.env, NO_COLOR: '1' },
    });
    let raw = '';
    let answered = 0;
    term.onData((data) => {
      raw += data;
      const plain = raw.replace(new RegExp(`${ESC}\\[[0-9;?]*[A-Za-z]`, 'g'), '');
      const asked = new Set(
        plain.match(/Is [^\r\n?]+ created or renamed from another (?:table|column)\?/g),
      ).size;
      if (asked > answered && answered < keys.length) {
        const key = keys[answered];
        answered++;
        setTimeout(() => term.write(key), 150);
      }
    });
    term.onExit(({ exitCode }) => resolve({ code: exitCode, output: raw }));
  });
}

/** Writes the post-step's output for a pool case from its `kit/`: each migration as the post-step writes it. */
async function writePost(name) {
  const target = path.join(POOL_DIR, name);
  const copy = mkdtempSync(path.join(tmpdir(), 'post-step-capture-'));
  try {
    cpSync(path.join(target, 'kit'), copy, { recursive: true });
    await postStepClass({ dir: copy, withoutRowid: WITHOUT_ROWID[name] ?? [], label: name });
    rmSync(path.join(target, 'post'), { recursive: true, force: true });
    mkdirSync(path.join(target, 'post'));
    for (const file of readdirSync(copy).filter((f) => f.endsWith('.sql'))) {
      cpSync(path.join(copy, file), path.join(target, 'post', file));
    }
  } finally {
    rmSync(copy, { recursive: true, force: true });
  }
}

const work = path.join(TOOL, '.capture-post-step');
for (const [name, c] of Object.entries(CASES)) {
  if (ONLY.length > 0 && !ONLY.includes(name)) continue;
  if (POST_ONLY) {
    if (!UNIT.has(name)) await writePost(name);
    continue;
  }
  const dir = path.join(work, name);
  rmSync(dir, { recursive: true, force: true });
  mkdirSync(dir, { recursive: true });
  writeFileSync(
    path.join(dir, 'drizzle.config.ts'),
    "export default { dialect: 'sqlite', driver: 'durable-sqlite', schema: './schema.ts', out: './out' };\n",
  );
  for (const [i, source] of c.steps.entries()) {
    writeFileSync(path.join(dir, 'schema.ts'), HEAD + source);
    const result = await run(dir, c.keys?.[i] ?? []);
    if (result.code !== 0 || /Error/.test(result.output)) {
      console.error(`${name} step ${i + 1} failed:\n${result.output}`);
      process.exit(1);
    }
    const trigger = c.triggers?.[i];
    if (trigger !== undefined) {
      const out = path.join(dir, 'out');
      const sql =
        readdirSync(out)
          .filter((f) => f.endsWith('.sql'))
          .sort()
          .at(-1) ?? '';
      appendFileSync(path.join(out, sql), `--> statement-breakpoint\n${trigger}`);
    }
  }
  const target = path.join(UNIT.has(name) ? UNIT_DIR : POOL_DIR, name);
  rmSync(target, { recursive: true, force: true });
  mkdirSync(target, { recursive: true });
  cpSync(path.join(dir, 'out'), path.join(target, 'kit'), {
    recursive: true,
    filter: (src) => !src.endsWith('migrations.js'),
  });
  writeFileSync(
    path.join(target, 'case.json'),
    `${JSON.stringify({ withoutRowid: WITHOUT_ROWID[name] ?? [] })}\n`,
  );
  if (!UNIT.has(name)) await writePost(name);
  const tags = JSON.parse(
    readFileSync(path.join(target, 'kit', 'meta', '_journal.json'), 'utf8'),
  ).entries.map((e) => e.tag);
  console.log(`captured ${name}: ${tags.join(', ')}`);
}
if (existsSync(work)) rmSync(work, { recursive: true, force: true });
// The JSON drizzle-kit writes, formatted as the host's `format:check` reads it (the worker base layer's config), with
// devkit's own prettier.
execFileSync(
  path.join(TOOL, '../../configs/prettier/node_modules/.bin/prettier'),
  [
    '--config',
    path.join(TOOL, 'templates/components/worker/base/prettier.config.cjs'),
    '--log-level',
    'warn',
    '--write',
    `${POOL_DIR}/**/*.json`,
    `${UNIT_DIR}/**/*.json`,
  ],
  { stdio: 'inherit' },
);
