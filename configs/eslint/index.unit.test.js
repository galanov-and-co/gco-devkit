/**
 * Import ordering must report and fix on the ESLint the package peers, with its
 * options intact, and no exported lint config may carry a rule key whose plugin it
 * does not register (gco-devkit#213). The i18n restricted syntax reports on every
 * TypeScript and JavaScript config, and `createTsConfig` enables the local plugin's
 * `no-physical-direction-class` per platform only when it is handed the plugin.
 * Run with `node --test`.
 */

import { ESLint } from 'eslint';
import { defineConfig } from 'eslint/config';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { test } from 'node:test';

import {
  baseJsConfig,
  baseTsConfig,
  createTestConfig,
  createTsConfig,
  i18nRestrictedSyntax,
} from './index.js';

const FIXTURES = path.join(import.meta.dirname, 'test-fixtures');

const localPlugin = {
  rules: {
    'test-filename-pattern': { create: () => ({}) },
    'no-physical-direction-class': {
      meta: { schema: [{ type: 'object' }] },
      create: () => ({}),
    },
  },
};

// An eslint-rules release before the rule existed: `createTestConfig` must still
// load with it, since its `off` names a rule this plugin lacks.
const pluginWithoutDirectionRule = {
  rules: { 'test-filename-pattern': { create: () => ({}) } },
};

const ORDER_MESSAGES = [
  {
    ruleId: 'import-x/order',
    line: 1,
    column: 1,
    message: 'There should be at least one empty line between import groups',
  },
  {
    ruleId: 'import-x/order',
    line: 2,
    column: 1,
    message: '`node:path` import should occur before import of `./b.js`',
  },
];

const FIXED_SOURCE =
  "import path from 'node:path';\n\nimport { b } from './b.js';\n\nexport { b, path };\n";

function eslintFor(config, options = {}) {
  return new ESLint({
    cwd: FIXTURES,
    overrideConfigFile: true,
    overrideConfig: defineConfig([config]),
    ...options,
  });
}

async function lintFixture(eslint, name) {
  const filePath = path.join(FIXTURES, name);
  const code = await readFile(filePath, 'utf8');
  return eslint.lintText(code, { filePath });
}

function shape(messages) {
  return messages.map(({ ruleId, line, column, message }) => ({
    ruleId,
    line,
    column,
    message,
  }));
}

test('(a) baseJsConfig reports the out-of-order block instead of throwing', async () => {
  const [result] = await lintFixture(eslintFor(baseJsConfig), 'order.js');
  assert.deepStrictEqual(shape(result.messages), ORDER_MESSAGES);
});

test('(b) createTsConfig reports the out-of-order block instead of throwing', async () => {
  const [result] = await lintFixture(
    eslintFor(createTsConfig({}, FIXTURES)),
    'order.ts',
  );
  assert.deepStrictEqual(shape(result.messages), ORDER_MESSAGES);
});

test('(c) the fixer reorders the block', async () => {
  const [result] = await lintFixture(
    eslintFor(baseJsConfig, { fix: true }),
    'order.js',
  );
  assert.deepStrictEqual(result.output, FIXED_SOURCE);
});

// Same-group pairs out of alphabetical order: the builtins pin `alphabetize`, and
// `./Zed.js` above `./alpha.js` pins `caseInsensitive` (case-sensitive order puts `Z` first).
const ALPHA_MESSAGES = [
  {
    ruleId: 'import-x/order',
    line: 2,
    column: 1,
    message: '`node:fs` import should occur before import of `node:path`',
  },
  {
    ruleId: 'import-x/order',
    line: 5,
    column: 1,
    message: '`./alpha.js` import should occur before import of `./Zed.js`',
  },
];

const ALPHA_FIXED_SOURCE =
  "import fs from 'node:fs';\nimport path from 'node:path';\n\nimport { a } from './alpha.js';\nimport { z } from './Zed.js';\n\nexport { a, fs, path, z };\n";

test('(e) baseJsConfig reports same-group imports out of case-insensitive order', async () => {
  const [result] = await lintFixture(eslintFor(baseJsConfig), 'alpha.js');
  assert.deepStrictEqual(shape(result.messages), ALPHA_MESSAGES);
});

test('(f) the fixer alphabetizes within a group', async () => {
  const [result] = await lintFixture(
    eslintFor(baseJsConfig, { fix: true }),
    'alpha.js',
  );
  assert.deepStrictEqual(result.output, ALPHA_FIXED_SOURCE);
});

// prettierConfig is exported but excluded: eslint-config-prettier only sets rules
// `off`, deliberately across plugins it does not register, and ESLint accepts an
// `off` key for an unregistered plugin.
const EXPORTED = {
  baseJsConfig: [baseJsConfig, 'order.js'],
  baseTsConfig: [baseTsConfig, 'order.ts'],
  'createTsConfig()': [createTsConfig({}, FIXTURES), 'order.ts'],
  'createTsConfig(plugin)': [
    createTsConfig({}, FIXTURES, {}, { plugin: localPlugin }),
    'order.ts',
  ],
  'createTestConfig()': [
    createTestConfig(localPlugin, {}, FIXTURES),
    'order.ts',
  ],
};

test('(d) no exported config names a rule of a plugin it does not register', async () => {
  assert.deepStrictEqual(Object.keys(EXPORTED), [
    'baseJsConfig',
    'baseTsConfig',
    'createTsConfig()',
    'createTsConfig(plugin)',
    'createTestConfig()',
  ]);
  const orphans = {};
  for (const [name, [config, fixture]] of Object.entries(EXPORTED)) {
    const resolved = await eslintFor(config).calculateConfigForFile(
      path.join(FIXTURES, fixture),
    );
    const registered = Object.keys(resolved.plugins ?? {});
    orphans[name] = Object.keys(resolved.rules)
      .filter((rule) => rule.includes('/'))
      .filter(
        (rule) => !registered.includes(rule.slice(0, rule.lastIndexOf('/'))),
      );
  }
  assert.deepStrictEqual(orphans, {
    baseJsConfig: [],
    baseTsConfig: [],
    'createTsConfig()': [],
    'createTsConfig(plugin)': [],
    'createTestConfig()': [],
  });
});

// ---------------------------------------------------------------------------
// i18n restricted syntax (portfolio/rules/i18n.md §4)
// ---------------------------------------------------------------------------

/** The `no-restricted-syntax` reports for `code` linted as `name` under `config`. */
async function restricted(config, name, code) {
  const [result] = await eslintFor(config).lintText(code, {
    filePath: path.join(FIXTURES, name),
  });
  return result.messages
    .filter((message) => message.ruleId === 'no-restricted-syntax')
    .map(({ line, message }) => ({ line, names: message.match(/`[^`]+`/g) }));
}

// gco-iam `frontend/src/modules/sign-in/components/SignIn.svelte:286`, verbatim.
const SIGN_IN_LINE =
  "    code = target.value.replace(/\\D/g, '').slice(0, CODE_LENGTH);";

const RESTRICTED_CASES = [
  ['the SignIn.svelte:286 digit strip', SIGN_IN_LINE, 'toAsciiDigits'],
  ['a [^0-9] strip', "x.replace(/[^0-9]+/g, '');", 'toAsciiDigits'],
  ['a [^\\d] strip', "x.replace(/[^\\d]/g, '');", 'toAsciiDigits'],
  ['a [^0-9.] class anywhere', '/[^0-9.]/.test(x);', 'toAsciiDigits'],
  ['new Intl.NumberFormat', "new Intl.NumberFormat('de-DE');", 'Intl'],
  ['new Intl.Locale', "new Intl.Locale('en').maximize();", 'Intl'],
  ['Intl.DateTimeFormat without new', "Intl.DateTimeFormat('en');", 'Intl'],
  ['a bare localeCompare', 'a.localeCompare(b);', 'localeCompare'],
  ['a localeCompare with a locale', "a.localeCompare(b, 'en');", 'localeCompare'],
  ['new globalThis.Intl.NumberFormat', "new globalThis.Intl.NumberFormat('de-DE');", 'Intl'],
  // Red controls for the toAsciiDigits exemption: only that receiver is exempt.
  ['a \\D strip on another receiver', "x.replace(/\\D/g, '');", 'toAsciiDigits'],
  ['a [^0-9] strip on another call', "foo(x).replace(/[^0-9]/g, '');", 'toAsciiDigits'],
  ['a strip nested inside toAsciiDigits', "toAsciiDigits(x.replace(/\\D/g, ''));", 'toAsciiDigits'],
  // A partial native-digit list still erases every script it does not name (Devanagari, Bengali, …).
  ['a class naming some native digits', "x.replace(/[^0-9\u0660-\u0669]/g, '');", 'toAsciiDigits'],
];

const UNRESTRICTED_CASES = [
  ['parseInt', 'parseInt(raw, 10);'],
  ['a whitespace replace', "x.replace(/\\s+/g, '-');"],
  ['a positive digit class', "x.replace(/[0-9]/g, '');"],
  // A slug class keeps letters too; it is not a digit strip.
  ['a slug class', "name.replace(/[^a-z0-9-]/g, '-');"],
  ['a hex class', "x.replace(/[^\\dA-F]/g, '');"],
  ['a digit test', '/\\d+/.test(x);'],
  ['Intl.getCanonicalLocales', "Intl.getCanonicalLocales('en');"],
  ['a Unicode digit class', "x.replace(/[^\\p{Nd}]/gu, '');"],
  // The documented remedy: normalize with toAsciiDigits, then strip.
  ['the helper, then a [^0-9] strip', "toAsciiDigits(raw).replace(/[^0-9]/g, '');"],
  ['the helper, then a \\D strip', "toAsciiDigits(raw).replace(/\\D/g, '');"],
  ['the namespaced helper, then replaceAll', "i18n.toAsciiDigits(raw).replaceAll(/\\D/g, '');"],
  [
    'the SignIn.svelte:286 line after its fix',
    "    code = toAsciiDigits(target.value).replace(/\\D/g, '').slice(0, CODE_LENGTH);",
  ],
];

for (const [label, config, fixture] of [
  ['createTsConfig()', createTsConfig({}, FIXTURES), 'i18n.ts'],
  ['createTestConfig()', createTestConfig(localPlugin, {}, FIXTURES), 'i18n.ts'],
  ['baseJsConfig', baseJsConfig, 'i18n.js'],
]) {
  test(`(g) ${label} reports each restricted i18n shape once, naming its remedy`, async () => {
    for (const [name, code, remedy] of RESTRICTED_CASES) {
      const reports = await restricted(config, fixture, code);
      assert.equal(reports.length, 1, `${name}: ${JSON.stringify(reports)}`);
      assert.ok(
        reports[0].names.includes(`\`${remedy}\``),
        `${name} names ${remedy}: ${JSON.stringify(reports)}`,
      );
    }
  });
}

test('(h) the digit-strip, Intl and localeCompare controls stay green', async () => {
  const config = createTsConfig({}, FIXTURES);
  for (const [name, code] of UNRESTRICTED_CASES) {
    assert.deepStrictEqual(await restricted(config, 'i18n.ts', code), [], name);
  }
});

test('(i) a local block keeps the shared entries by spreading the export', async () => {
  const colour = {
    selector: "Literal[value=/^#[0-9a-f]{6}$/i]",
    message: 'Use a colour token.',
  };
  const code = "export const c = ['#ffffff', 'b'].sort((a, b) => a.localeCompare(b));";
  const merged = defineConfig([
    createTsConfig({}, FIXTURES),
    {
      files: ['**/*.ts'],
      rules: { 'no-restricted-syntax': ['error', ...i18nRestrictedSyntax, colour] },
    },
  ]);
  const respread = defineConfig([
    createTsConfig({}, FIXTURES),
    { files: ['**/*.ts'], rules: { 'no-restricted-syntax': ['error', colour] } },
  ]);
  const viaRules = createTsConfig({}, FIXTURES, { 'no-restricted-syntax': ['error', colour] });
  assert.equal((await restricted(merged, 'i18n.ts', code)).length, 2);
  // A `no-restricted-syntax` in createTsConfig's additionalRules drops them the same way.
  assert.equal((await restricted(viaRules, 'i18n.ts', code)).length, 1);
  // Respread without the export, the local block silently drops the shared entries.
  assert.equal((await restricted(respread, 'i18n.ts', code)).length, 1);
});

// ---------------------------------------------------------------------------
// no-physical-direction-class enablement
// ---------------------------------------------------------------------------

async function resolvedRules(config, fixture = 'order.ts') {
  const resolved = await eslintFor(config).calculateConfigForFile(
    path.join(FIXTURES, fixture),
  );
  return { rules: resolved.rules, plugins: resolved.plugins ?? {} };
}

test('(j) createTsConfig turns the rule on per platform only when handed the plugin', async () => {
  const none = await resolvedRules(createTsConfig({}, FIXTURES));
  assert.equal(none.rules['local/no-physical-direction-class'], undefined);
  assert.equal(none.plugins.local, undefined);

  // The pre-existing three-argument call shape is unchanged.
  const withRules = await resolvedRules(
    createTsConfig({}, FIXTURES, { 'no-console': 'error' }),
  );
  assert.equal(withRules.rules['no-console'][0], 2);
  assert.equal(withRules.rules['local/no-physical-direction-class'], undefined);

  const web = await resolvedRules(
    createTsConfig({}, FIXTURES, {}, { plugin: localPlugin }),
  );
  assert.deepStrictEqual(web.rules['local/no-physical-direction-class'], [
    2,
    { direction: true, textCase: false },
  ]);
  assert.equal(web.plugins.local, localPlugin);

  const mobile = await resolvedRules(
    createTsConfig({}, FIXTURES, {}, { plugin: localPlugin, platform: 'mobile' }),
  );
  assert.deepStrictEqual(mobile.rules['local/no-physical-direction-class'], [
    2,
    { direction: false, textCase: true },
  ]);

  // additionalRules come last, so a project can still turn it off.
  const overridden = await resolvedRules(
    createTsConfig(
      {},
      FIXTURES,
      { 'local/no-physical-direction-class': 'off' },
      { plugin: localPlugin },
    ),
  );
  assert.equal(overridden.rules['local/no-physical-direction-class'][0], 0);

  assert.throws(
    () => createTsConfig({}, FIXTURES, {}, { plugin: localPlugin, platform: 'ios' }),
    /unknown platform "ios"/,
  );
});

test('(k) createTestConfig turns the rule off, even over a source block for the same files', async () => {
  const merged = defineConfig([
    createTsConfig({}, FIXTURES, {}, { plugin: localPlugin }),
    createTestConfig(localPlugin, {}, FIXTURES),
  ]);
  // A severity-only entry keeps the earlier block's options; the severity is what counts.
  const { rules } = await resolvedRules(merged);
  assert.equal(rules['local/no-physical-direction-class'][0], 0);
  assert.equal(rules['local/test-filename-pattern'][0], 2);

  // An eslint-rules release without the rule still loads.
  const older = await resolvedRules(
    createTestConfig(pluginWithoutDirectionRule, {}, FIXTURES),
  );
  assert.equal(older.rules['local/no-physical-direction-class'][0], 0);
});

test('(l) the plugin parameter shares the project\'s own `local`; a second copy cannot', async () => {
  // A template registers `local` from its own eslint-rules import in another block.
  const ownBlock = { files: ['**/*.ts'], plugins: { local: localPlugin } };
  await resolvedRules(
    defineConfig([createTsConfig({}, FIXTURES, {}, { plugin: localPlugin }), ownBlock]),
  );

  // What a dependency of this package would register: a separately resolved copy.
  const secondCopy = { ...localPlugin, rules: { ...localPlugin.rules } };
  await assert.rejects(
    resolvedRules(
      defineConfig([createTsConfig({}, FIXTURES, {}, { plugin: secondCopy }), ownBlock]),
    ),
    /Cannot redefine plugin "local"/,
  );
});

test('every peer dependency is one that all users of the package need', () => {
  // GitHub Packages drops `peerDependenciesMeta`, so an optional peer would be installed everywhere (gco-devkit#651).
  const manifest = JSON.parse(readFileSync(new URL('package.json', import.meta.url), 'utf8'));
  assert.equal(manifest.peerDependenciesMeta, undefined);
  assert.deepEqual(Object.keys(manifest.peerDependencies), [
    '@eslint/js',
    'eslint',
    'eslint-config-prettier',
    'eslint-plugin-import-x',
    'eslint-plugin-promise',
    'globals',
    'typescript-eslint',
  ]);
});
