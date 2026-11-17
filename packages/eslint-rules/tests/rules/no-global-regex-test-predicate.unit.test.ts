/**
 * Tests for no-global-regex-test-predicate rule
 *
 * Imports the BUILT rule (dist/) — run `pnpm build` first (quality:local does).
 */

import { RuleTester } from 'eslint';

import rule from '../../dist/plugin/rules/no-global-regex-test-predicate.js';

const ruleTester = new RuleTester({
  languageOptions: {
    ecmaVersion: 2022,
    sourceType: 'module',
  },
});

ruleTester.run('no-global-regex-test-predicate', rule, {
  valid: [
    // Non-global literals — no `lastIndex` statefulness.
    '/foo/.test(x);',
    '/foo/m.test(x);',
    '/foo/iu.test(x);',
    // Non-global `const` bindings.
    'const RE = /foo/; RE.test(x);',
    'const RE = /foo/m; RE.test(x);',
    // `.exec()` on a global regex — the legitimate `while ((m = re.exec(s)))` idiom.
    '/foo/g.exec(x);',
    'const RE = /foo/g; let m; while ((m = RE.exec(x))) { break; }',
    // `.matchAll()` / `.match()` — no shared `lastIndex` state.
    'const RE = /foo/g; [...str.matchAll(RE)];',
    're.matchAll(x);',
    'str.match(re);',
    'const RE = /foo/g; str.match(RE);',
    // Receiver is not a statically-known regex literal.
    'foo.bar.test(x);',
    'function f(re) { return re.test(x); }',
    // Reassigned `let` — cannot know which regex reaches `.test()`; stay silent.
    'let RE = /foo/g; RE = /bar/; RE.test(x);',
    // Computed member `re["test"]` — an intentional miss (sound-and-incomplete).
    'const RE = /foo/g; RE["test"](x);',
  ],

  invalid: [
    // Inline global / sticky literals.
    { code: '/foo/g.test(x);', errors: [{ messageId: 'globalRegexTestPredicate' }] },
    { code: '/foo/y.test(x);', errors: [{ messageId: 'globalRegexTestPredicate' }] },
    { code: '/foo/gim.test(x);', errors: [{ messageId: 'globalRegexTestPredicate' }] },
    // `const` bound to a global literal.
    { code: 'const RE = /foo/g; RE.test(x);', errors: [{ messageId: 'globalRegexTestPredicate' }] },
    // Never-reassigned `let` bound to a sticky literal.
    { code: 'let RE = /foo/y; RE.test(x);', errors: [{ messageId: 'globalRegexTestPredicate' }] },
    // The real 5d0f012 shape: a `const`-bound global regex used as a predicate
    // across subjects inside an arrow function (scope-chain resolution).
    {
      code: 'const NODE = /^FROM\\s+node:/gm; NODE.test(s);',
      errors: [{ messageId: 'globalRegexTestPredicate' }],
    },
    {
      code: 'const NODE = /^FROM\\s+node:(\\S+)/gm; ["a", "b"].filter((df) => NODE.test(df));',
      errors: [{ messageId: 'globalRegexTestPredicate' }],
    },
    // Optional-chained call on a `const`-bound global regex — still caught.
    {
      code: 'const RE = /foo/g; RE?.test(x);',
      errors: [{ messageId: 'globalRegexTestPredicate' }],
    },
  ],
});
