/**
 * The acceptance skip lint: a local ESLint rule over the acceptance files.
 *
 * A test that does not run must say so where the reporter sees it. The suite
 * already has two guards for that: `NoUnexpectedSkips` in every vitest config,
 * and the declared capability gates of `GCO_ACCEPTANCE_CAPS`. Four patterns
 * get past both, because each turns a test off in the source, not at run time:
 *
 * - `.skip` and `.todo` on `it`, `test`, `describe` or `suite`;
 * - `.only`, which turns every other test in the file off;
 * - an early `return` on a capability gate inside a test body, which reports
 *   the test as PASSED while it ran nothing.
 *
 * A gate is an `if` whose condition reads a `.skip` member or a name that says
 * skip (`gate.skip`, `skipDocker`). The gate belongs on the registration,
 * `it.skipIf(gate.skip)(…)` or `it.runIf(…)(…)`, where a skipped test is a
 * visible skip; this rule allows both. An early return in a hook
 * (`beforeAll`) is allowed: the hook has no result of its own and the gated
 * tests still report as skipped.
 *
 * No devkit catalog carries the vitest ESLint plugin, so the rule is local. It
 * is plain ESTree: no type information, so it runs on any parser.
 *
 * `eslint.config.js` imports this file directly (Node strips the types), so it
 * imports nothing at run time.
 */

import type { Rule } from 'eslint';

// ESTree's node types, reached through eslint's own types: `@types/estree` is
// eslint's dependency, not this package's.
type Node = Rule.Node;
type NodeOf<T extends Node['type']> = Extract<Node, { type: T }>;

const TEST_APIS = new Set(['it', 'test', 'describe', 'suite']);
const BANNED = new Set(['skip', 'only', 'todo']);
const TEST_CALLS = new Set(['it', 'test']);
const FUNCTIONS = new Set(['FunctionExpression', 'ArrowFunctionExpression', 'FunctionDeclaration']);

/** The identifier a member chain starts from: `it` for `it.concurrent.skip`. */
function rootName(node: Node): string | undefined {
  let current: Node = node;
  for (;;) {
    if (current.type === 'Identifier') return current.name;
    if (current.type === 'MemberExpression') current = current.object as Node;
    else if (current.type === 'CallExpression') current = current.callee as Node;
    else return undefined;
  }
}

function propertyName(node: NodeOf<'MemberExpression'>): string | undefined {
  const property = node.property as Node;
  if (!node.computed && property.type === 'Identifier') return property.name;
  if (property.type === 'Literal' && typeof property.value === 'string') return property.value;
  return undefined;
}

/** Whether an expression reads a gate: a `.skip` member or a name that says skip. */
function readsGate(node: Node): boolean {
  if (node.type === 'Identifier') return /skip/i.test(node.name);
  if (node.type === 'MemberExpression' && propertyName(node) === 'skip') return true;
  return Object.entries(node).some(([key, value]) => {
    if (key === 'parent') return false;
    const children: unknown[] = Array.isArray(value) ? value : [value];
    return children.some(
      (child) =>
        child !== null &&
        typeof child === 'object' &&
        typeof (child as { type?: unknown }).type === 'string' &&
        readsGate(child as Node),
    );
  });
}

/** Whether a function is the body of an `it`/`test` registration. */
function isTestBody(fn: Node): boolean {
  const call = fn.parent;
  if (call?.type !== 'CallExpression' || !(call.arguments as Node[]).includes(fn)) return false;
  const root = rootName(call.callee as Node);
  return root !== undefined && TEST_CALLS.has(root);
}

function enclosingFunction(node: Node): Node | undefined {
  let current: Node | null = node.parent;
  while (current && !FUNCTIONS.has(current.type)) current = current.parent;
  return current ?? undefined;
}

/** The `if` whose consequent is, or directly holds, the return. */
function guardingIf(node: Node): NodeOf<'IfStatement'> | undefined {
  const holder = node.parent?.type === 'BlockStatement' ? node.parent : node;
  const parent = holder.parent;
  return parent?.type === 'IfStatement' && parent.consequent === holder ? parent : undefined;
}

export const noAcceptanceSkips: Rule.RuleModule = {
  meta: {
    type: 'problem',
    docs: {
      description:
        'Ban .skip, .only, .todo and a gate early return inside a test in the acceptance suite',
    },
    schema: [],
    messages: {
      banned:
        '`{{name}}` turns tests off in the source, where no reporter sees it. Gate the ' +
        'registration with `.skipIf(gate.skip)` or `.runIf(…)`, or delete the test.',
      gateReturn:
        'An early return on a gate inside a test reports it PASSED while it ran nothing. ' +
        'Gate the registration with `.skipIf(gate.skip)` instead.',
    },
  },
  create(context) {
    return {
      MemberExpression(node) {
        const name = propertyName(node);
        if (name === undefined || !BANNED.has(name)) return;
        const root = rootName(node.object as Node);
        if (root === undefined || !TEST_APIS.has(root)) return;
        context.report({ node, messageId: 'banned', data: { name: `${root}.${name}` } });
      },
      ReturnStatement(node) {
        const guard = guardingIf(node);
        if (guard === undefined || !readsGate(guard.test as Node)) return;
        const fn = enclosingFunction(node);
        if (fn !== undefined && isTestBody(fn)) {
          context.report({ node, messageId: 'gateReturn' });
        }
      },
    };
  },
};

/** The plugin `eslint.config.js` registers as `acceptance`. */
export const acceptanceLintPlugin = {
  rules: { 'no-skips': noAcceptanceSkips },
};
