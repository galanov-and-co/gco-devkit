/**
 * ESLint rule: no-global-regex-test-predicate
 *
 * Forbids using a `g`/`y`-flagged RegExp as a `.test()` predicate.
 *
 * `RegExp.prototype.test` on a global (`g`) or sticky (`y`) regex advances
 * `lastIndex` and resumes the next call from it. Reused as a predicate across
 * several subjects — `subjects.filter((s) => RE.test(s))` — it silently skips
 * subjects (the 5d0f012 bug: a `databases/d1` Dockerfile slipped past the
 * pnpm-setup guard). A predicate must use a NON-global regex.
 *
 * Catches the two STATIC shapes:
 *   - an inline regex literal:                       `/…/g.test(x)`
 *   - a `const` (or never-reassigned `let`) bound to
 *     a regex literal:               `const RE = /…/gm; RE.test(x)`
 *
 * Out of static reach — CONVENTION ONLY (see `core/rules/code-style.md`): a
 * regex built dynamically, `new RegExp(str, flags)`, because `flags` is a
 * runtime string no static tool can resolve. This rule cannot see that shape;
 * it is covered by the portfolio-wide directive and review, not by this rule.
 *
 * Targets `.test()` ONLY. `.exec()` on a global regex is the legitimate
 * `while ((m = re.exec(s)))` iteration idiom, and `.matchAll()`/`.match()` do
 * not carry shared `lastIndex` state — none of these are flagged.
 */

import type { Rule, Scope, SourceCode } from 'eslint';

// The ESTree node types, derived from eslint's own exports so this rule needs
// no direct `estree` type dependency (matching the other rules in this package).
type EsCallExpression = Extract<Rule.Node, { type: 'CallExpression' }>;
/** An `ESTree.Expression | ESTree.Super` — a `.test()` call's receiver. */
type EsReceiver = EsCallExpression['callee'];

/** Walk the scope chain to the binding for `name`, or null. */
function findVariable(scope: Scope.Scope | null, name: string): Scope.Variable | null {
  for (let current = scope; current; current = current.upper) {
    const variable = current.set.get(name);
    if (variable) {
      return variable;
    }
  }
  return null;
}

/** The flags of a regex-literal expression, or null if it is not one. */
function regexLiteralFlags(node: EsReceiver): string | null {
  if (node.type === 'Literal' && 'regex' in node && node.regex) {
    return node.regex.flags;
  }
  return null;
}

/**
 * Flags of the regex the `.test()` receiver evaluates to, when statically
 * knowable: an inline regex literal, or an identifier bound by a single
 * `const` (or never-reassigned `let`) initialiser that is a regex literal.
 * Returns null for anything else (dynamic `new RegExp`, parameters, imports,
 * reassigned bindings, member expressions) — sound and incomplete.
 */
function receiverRegexFlags(node: EsReceiver, sourceCode: SourceCode): string | null {
  const literalFlags = regexLiteralFlags(node);
  if (literalFlags !== null) {
    return literalFlags;
  }

  if (node.type !== 'Identifier') {
    return null;
  }

  const variable = findVariable(sourceCode.getScope(node), node.name);
  // Undeclared, or declared more than once (redeclared) — not statically safe.
  if (!variable || variable.defs.length !== 1) {
    return null;
  }

  const def = variable.defs[0];
  // Parameters, imports, function/class names — not a bound regex literal.
  if (!def || def.type !== 'Variable') {
    return null;
  }

  const { kind } = def.parent;
  if (kind !== 'const' && kind !== 'let') {
    return null;
  }
  if (kind === 'let') {
    // A never-reassigned `let` has exactly one write: its initialiser. Any more
    // and we cannot know which regex reaches the `.test()` call — stay silent.
    const writes = variable.references.filter((ref) => ref.isWrite()).length;
    if (writes > 1) {
      return null;
    }
  }

  return def.node.init ? regexLiteralFlags(def.node.init) : null;
}

const rule: Rule.RuleModule = {
  meta: {
    type: 'problem',
    docs: {
      description:
        'Forbid a `g`/`y`-flagged RegExp used as a `.test()` predicate (carries `lastIndex` across calls, silently skipping subjects)',
      recommended: true,
    },
    schema: [],
    messages: {
      globalRegexTestPredicate:
        'A `g`/`y`-flagged RegExp reused as a `.test()` predicate carries `lastIndex` across calls and silently skips subjects. Use a non-global regex for the predicate (drop the `g`/`y` flag), or `String.prototype.match`/`matchAll` for a shared pattern.',
    },
  },

  create(context: Rule.RuleContext): Rule.RuleListener {
    return {
      CallExpression(node) {
        const callee = node.callee;
        if (
          callee.type !== 'MemberExpression' ||
          callee.computed ||
          callee.property.type !== 'Identifier' ||
          callee.property.name !== 'test'
        ) {
          return;
        }

        const flags = receiverRegexFlags(callee.object, context.sourceCode);
        if (flags !== null && (flags.includes('g') || flags.includes('y'))) {
          context.report({ node: callee, messageId: 'globalRegexTestPredicate' });
        }
      },
    };
  },
};

export default rule;
