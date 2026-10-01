/**
 * The ONE place that reads both halves of "the same property at two levels".
 *
 * Plan step 5.6 rests on a claim: `local/no-hardcoded-user-string` enforces at
 * SOURCE level exactly the property the string-coverage sweep enforces on the
 * RENDERED page, over exactly the same user-facing attributes. That claim is
 * only true if the two lists are the same list — and the template cannot import
 * the rule's, because a scaffolded project's `scripts/` cannot reach devkit's
 * `packages/` (the template is not a package), so the set is restated.
 *
 * Restated sets drift. Before this file, each side had a test that asserted its
 * own set against an INLINE LITERAL COPY of itself, and nothing anywhere read
 * both files — so the two could diverge with every gate green.
 *
 * It lives HERE, and it cannot live anywhere else:
 *
 *  - `templates/.../string-coverage.unit.test.ts` also runs inside the generated
 *    project, where `packages/` does not exist.
 *  - `packages/eslint-rules`' own suite is published separately and has no
 *    reason to know a scaffolder template exists.
 *
 * `acceptance/tests/devkit-*.unit.test.ts` is the established home for a test
 * that reads devkit's own tree across package boundaries, and it runs under the
 * default `pnpm test` rather than the acceptance config.
 *
 * Read as TEXT and parsed, not imported: importing the rule module would pull in
 * `packages/eslint-rules`' build, and the rule's own set is a module-private
 * `const` with no export to import.
 */

import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { describe, expect, it } from 'vitest';

import { DEVKIT_ROOT, PACKAGE_ROOT } from '../harness/devkit-root.js';

/** The template's copy — the set the rendered-page sweep grades. */
const TEMPLATE_SOURCE = path.join(
  PACKAGE_ROOT,
  'templates/components/frontend/scripts/i18n/string-coverage.ts',
);

/** The ESLint rule's copy — the set the source-level rule enforces. */
const RULE_SOURCE = path.join(
  DEVKIT_ROOT,
  'packages/eslint-rules/src/plugin/rules/no-hardcoded-user-string.ts',
);

/**
 * React Native props the rule may also grade. They never reach a rendered web
 * page, so the sweep's set leaves them out on purpose, and the rule's set is
 * compared without them.
 */
const NATIVE_ONLY_ATTRIBUTES = ['accessibilityHint', 'accessibilityLabel'] as const;

/**
 * Pull `USER_FACING_ATTRIBUTES`' string members out of a module's text.
 *
 * Anchored on the DECLARATION (`const USER_FACING_ATTRIBUTES … = [` or
 * `= new Set([`), not on the identifier: both files mention the name in prose in
 * their docblocks, and a match starting there would report whatever array came
 * next.
 */
function declaredAttributes(source: string, file: string): string[] {
  const declaration = /^(?:export )?const USER_FACING_ATTRIBUTES\b[^=]*=\s*(?:new Set\(\s*)?\[([^\]]*)\]/gmu;
  const matches = [...source.matchAll(declaration)];
  if (matches.length !== 1) {
    throw new Error(
      `${file} declares USER_FACING_ATTRIBUTES ${matches.length} time(s) — this comparison ` +
        'reads exactly one declaration per file, and a second would make it read the wrong half',
    );
  }
  const members = [...matches[0]![1]!.matchAll(/'([^']+)'/gu)].map((entry) => entry[1]!);
  if (members.length === 0) {
    throw new Error(`${file}: USER_FACING_ATTRIBUTES parsed to an EMPTY set — a set comparison ` +
      'over two empty sets passes for free');
  }
  return members.sort();
}

describe('`no-hardcoded-user-string` and the string-coverage sweep grade the same attributes', () => {
  it('the two restated sets are the SAME set', async () => {
    const template = declaredAttributes(await readFile(TEMPLATE_SOURCE, 'utf-8'), TEMPLATE_SOURCE);
    const rule = declaredAttributes(await readFile(RULE_SOURCE, 'utf-8'), RULE_SOURCE).filter(
      (attribute) => !(NATIVE_ONLY_ATTRIBUTES as readonly string[]).includes(attribute),
    );

    // Denominators, both sides. `declaredAttributes` already rejects an empty
    // set; this pins the size so a parse that found one member — which would
    // make the equality below nearly free — fails here instead.
    expect(template.length, `${TEMPLATE_SOURCE} parsed to ${template.join(', ')}`).toBeGreaterThan(
      3,
    );
    expect(rule.length, `${RULE_SOURCE} parsed to ${rule.join(', ')}`).toBe(template.length);

    expect(
      rule,
      'the source-level rule and the rendered-page sweep no longer enforce the same property: ' +
        'one of the two restated lists moved. Change both, or say in both docblocks that they ' +
        'are deliberately different sets',
    ).toEqual(template);
  });

  it('parses a real attribute, not an artefact of the regex', async () => {
    // The comparison above is an equality between two parses. If both parses
    // silently returned the same wrong thing it would still pass, so pin one
    // member that must be in the set by `portfolio/rules/i18n.md` §2.
    const template = declaredAttributes(await readFile(TEMPLATE_SOURCE, 'utf-8'), TEMPLATE_SOURCE);
    expect(template).toContain('aria-label');
    expect(template).toContain('placeholder');
  });
});
