/**
 * The acceptance skip lint: a local ESLint rule over the acceptance files.
 *
 * A test that does not run must say so where the reporter sees it. The suite
 * already has two guards for that: `NoUnexpectedSkips` in every vitest config,
 * and the declared capability gates of `GCO_ACCEPTANCE_CAPS`. These patterns
 * get past both, because each turns a test off in the source, not at run time:
 *
 * - `.skip` and `.todo` on `it`, `test`, `describe`, `suite` or a row
 *   registrar (`const rows = rowGate(…)`);
 * - `.only`, which turns every other test in the file off;
 * - `.skipIf(…)` or `.runIf(…)` whose condition names no gate (`skipIf(true)`
 *   is a `.skip`), holds a constant (`gate.skip || true`, `gate.skip || 1`),
 *   or inverts the gate (`skipIf(!gate.skip)`, `skipIf(hasDocker)`,
 *   `runIf(gate.skip)`, `runIf(gate.missing.length > 0)`,
 *   `skipIf(gate.missing.length === 0)`), at the top or as an
 *   operand of `&&`, `||` or `??`, each of which turns the test off on every
 *   capable host;
 * - an early `return` directly under an `if` that names a gate, inside a test
 *   body, which reports the test as PASSED while it ran nothing.
 *
 * The rule reads names and a few literal shapes; any other expression passes,
 * so review checks every condition. A gate is an expression that reads a
 * `.skip` member, a member of a name that says gate (`gate.missing`), or a
 * name anywhere in the condition, a property too, that contains skip or gate
 * in any case or starts with `has` and a capital (`skipDocker`, `buildGate`,
 * `hasDocker`, and `process.env.SKIP_E2E`). A constant bound to such a name
 * (`const skipNow = true`), a `!` over a group (`!(gate.skip || ready)`) and
 * a gate return nested in a further `if` pass, so in review check every name
 * in a `skipIf`/`runIf` condition and every early `return` in a test body.
 * The gate belongs on the registration,
 * `it.skipIf(gate.skip)(…)` or `it.runIf(…)(…)`, where a skipped test is a
 * visible skip. An early return in a hook (`beforeAll`) is allowed: the hook
 * has no result of its own and the gated tests still report as skipped.
 *
 * A test body is a function passed to a test registration: inline, by name
 * (`it('x', body)`), through an alias (`const t = it`), or through a curried
 * registrar (`rows('k').skipIf(gate.skip)(name, fn)`).
 *
 * No devkit catalog carries the vitest ESLint plugin, so the rule is local. It
 * is plain ESTree: no type information, so it runs on any parser.
 *
 * `eslint.config.js` imports this file directly (Node strips the types), so it
 * imports nothing at run time.
 */

import type { Rule, Scope } from 'eslint';

// ESTree's node types, reached through eslint's own types: `@types/estree` is
// eslint's dependency, not this package's.
type Node = Rule.Node;
type NodeOf<T extends Node['type']> = Extract<Node, { type: T }>;

const TEST_APIS = new Set(['it', 'test', 'describe', 'suite']);
const BANNED = new Set(['skip', 'only', 'todo']);
const CONDITIONAL = new Set(['skipIf', 'runIf']);
const TEST_CALLS = new Set(['it', 'test']);
/** The harness factory whose result registers tests like `it` (`harness/run.ts`). */
const ROW_REGISTRAR_FACTORY = 'rowGate';
const FUNCTIONS = new Set(['FunctionExpression', 'ArrowFunctionExpression', 'FunctionDeclaration']);

function propertyName(node: NodeOf<'MemberExpression'>): string | undefined {
  const property = node.property as Node;
  if (!node.computed && property.type === 'Identifier') return property.name;
  if (property.type === 'Literal' && typeof property.value === 'string') return property.value;
  return undefined;
}

/** The identifier a member chain starts from: `it` for `it.concurrent.skip`. */
function rootIdentifier(node: Node): NodeOf<'Identifier'> | undefined {
  let current: Node = node;
  for (;;) {
    if (current.type === 'Identifier') return current;
    if (current.type === 'MemberExpression') current = current.object as Node;
    else if (current.type === 'CallExpression') current = current.callee as Node;
    else return undefined;
  }
}

/** The variable an identifier refers to, searched up the scope chain. */
function resolveVariable(
  context: Rule.RuleContext,
  identifier: NodeOf<'Identifier'>,
): Scope.Variable | undefined {
  let scope: Scope.Scope | null = context.sourceCode.getScope(identifier);
  while (scope) {
    const variable = scope.set.get(identifier.name);
    if (variable) return variable;
    scope = scope.upper;
  }
  return undefined;
}

/**
 * The test API an identifier stands for: `it` for `it`, for `const t = it`,
 * and for `const rows = rowGate(…, it)`. Undefined for anything else.
 */
function testApiOf(context: Rule.RuleContext, identifier: NodeOf<'Identifier'>): string | undefined {
  const variable = resolveVariable(context, identifier);
  if (variable === undefined || variable.defs.length === 0) {
    // An unresolved global: vitest's globals, or an import resolved by name below.
    return TEST_APIS.has(identifier.name) ? identifier.name : undefined;
  }
  const def = variable.defs[0]!;
  if (def.type === 'ImportBinding') {
    const imported = (def.node as { imported?: { name?: string } }).imported?.name;
    return imported !== undefined && TEST_APIS.has(imported) ? imported : undefined;
  }
  if (def.type !== 'Variable') return undefined;
  const init = (def.node as { init?: Node | null }).init;
  if (!init) return undefined;
  if (init.type === 'Identifier' && init !== identifier) return testApiOf(context, init);
  if (
    init.type === 'CallExpression' &&
    (init.callee as Node).type === 'Identifier' &&
    (init.callee as NodeOf<'Identifier'>).name === ROW_REGISTRAR_FACTORY
  ) {
    return 'it';
  }
  return undefined;
}

/** The test API a member chain or call starts from, through aliases. */
function rootApi(context: Rule.RuleContext, node: Node): string | undefined {
  const root = rootIdentifier(node);
  return root === undefined ? undefined : testApiOf(context, root);
}

/** Whether a name says it is a gate: `skip`, `goSkip`, `buildGate`, `hasDocker`. */
function isGateName(name: string): boolean {
  return /skip|gate/i.test(name) || /^has[A-Z_]/.test(name);
}

/** Whether an expression reads a gate. */
function readsGate(node: Node): boolean {
  if (node.type === 'Identifier') return isGateName(node.name);
  if (node.type === 'MemberExpression') {
    if (propertyName(node) === 'skip') return true;
    const root = rootIdentifier(node);
    if (root !== undefined && isGateName(root.name)) return true;
  }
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

/** Whether an expression is a literal, or `!`/`-` over one: `1`, `!0`, `'x'`. */
function isLiteral(node: Node): boolean {
  if (node.type === 'Literal') return true;
  return node.type === 'UnaryExpression' && isLiteral(node.argument as Node);
}

/**
 * Whether an expression holds a constant: a `true` or `false` anywhere, or a
 * literal operand of `||`, `&&` or `??` (`gate.skip || 1`). A call's arguments
 * and a function's body are its own, so neither is looked into.
 */
function holdsConstant(node: Node): boolean {
  if (node.type === 'Literal') return typeof node.value === 'boolean';
  if (node.type === 'CallExpression' || FUNCTIONS.has(node.type)) return false;
  if (
    node.type === 'LogicalExpression' &&
    (isLiteral(node.left as Node) || isLiteral(node.right as Node))
  )
    return true;
  return Object.entries(node).some(([key, value]) => {
    if (key === 'parent') return false;
    const children: unknown[] = Array.isArray(value) ? value : [value];
    return children.some(
      (child) =>
        child !== null &&
        typeof child === 'object' &&
        typeof (child as { type?: unknown }).type === 'string' &&
        holdsConstant(child as Node),
    );
  });
}

/**
 * 1 when the expression is true where the capability is absent (`gate.skip`,
 * `goSkip`, `gate.missing.length > 0`), -1 where it is present (`hasDocker`,
 * `!gate.skip`, `gate.missing.length === 0`), 0 when the name says neither
 * (`noSkip`, `gate`) or the shape is another (`!(gate.skip || ready)`).
 */
function polarity(node: Node): number {
  if (node.type === 'UnaryExpression' && node.operator === '!')
    return -polarity(node.argument as Node);
  if (
    node.type === 'BinaryExpression' &&
    ['>', '!==', '!='].includes(node.operator) &&
    (node.right as Node).type === 'Literal' &&
    (node.right as NodeOf<'Literal'>).value === 0
  ) {
    return polarity(node.left as Node);
  }
  // `gate.missing.length === 0` and `< 1` read the other way round.
  if (
    node.type === 'BinaryExpression' &&
    (node.right as Node).type === 'Literal' &&
    ((['===', '=='].includes(node.operator) && (node.right as NodeOf<'Literal'>).value === 0) ||
      (node.operator === '<' && (node.right as NodeOf<'Literal'>).value === 1))
  ) {
    return -polarity(node.left as Node);
  }
  if (node.type === 'MemberExpression' && propertyName(node) === 'length') {
    return polarity(node.object as Node) === 1 ? 1 : 0;
  }
  const name =
    node.type === 'Identifier'
      ? node.name
      : node.type === 'MemberExpression'
        ? propertyName(node)
        : undefined;
  if (name === undefined) return 0;
  if ((/skip/i.test(name) && !/^no[A-Z_]/.test(name)) || name === 'missing') return 1;
  return /^has[A-Z_]/.test(name) ? -1 : 0;
}

/**
 * Whether the condition, or an operand of its `&&`, `||` or `??`, turns the
 * test off where the capability is present.
 */
function invertsSkip(api: string, condition: Node): boolean {
  if (condition.type === 'LogicalExpression') {
    return invertsSkip(api, condition.left as Node) || invertsSkip(api, condition.right as Node);
  }
  return polarity(condition) === (api === 'skipIf' ? -1 : 1);
}

/** Whether a call registers a test (`it`, `test`, an alias, a curried registrar). */
function isTestRegistration(context: Rule.RuleContext, call: NodeOf<'CallExpression'>): boolean {
  const callee = call.callee as Node;
  // `rows('k').skipIf(gate.skip)(name, fn)` and `it.skipIf(…)(name, fn)`.
  if (
    callee.type === 'CallExpression' &&
    (callee.callee as Node).type === 'MemberExpression' &&
    CONDITIONAL.has(propertyName(callee.callee as NodeOf<'MemberExpression'>) ?? '')
  ) {
    const api = rootApi(context, callee);
    return api !== undefined && TEST_CALLS.has(api);
  }
  const api = rootApi(context, callee);
  return api !== undefined && TEST_CALLS.has(api);
}

/** The variables a function is bound to: `function body() {}` or `const body = () => {}`. */
function boundVariables(context: Rule.RuleContext, fn: Node): Scope.Variable[] {
  if (fn.type === 'FunctionDeclaration') return [...context.sourceCode.getDeclaredVariables(fn)];
  const parent = fn.parent;
  if (parent?.type === 'VariableDeclarator' && parent.init === fn) {
    return [...context.sourceCode.getDeclaredVariables(parent)];
  }
  return [];
}

/** Whether a function is the body of a test registration, inline or by name. */
function isTestBody(context: Rule.RuleContext, fn: Node): boolean {
  const call = fn.parent;
  if (call?.type === 'CallExpression' && (call.arguments as Node[]).includes(fn)) {
    return isTestRegistration(context, call);
  }
  return boundVariables(context, fn).some((variable) =>
    variable.references.some((reference) => {
      const parent = (reference.identifier as Node).parent;
      return (
        parent?.type === 'CallExpression' &&
        (parent.arguments as Node[]).includes(reference.identifier as Node) &&
        isTestRegistration(context, parent)
      );
    }),
  );
}

function enclosingFunction(node: Node): Node | undefined {
  let current: Node | null = node.parent;
  while (current && !FUNCTIONS.has(current.type)) current = current.parent;
  return current ?? undefined;
}

/** The `if` whose consequent or alternate is, or directly holds, the return. */
function guardingIf(node: Node): NodeOf<'IfStatement'> | undefined {
  const holder = node.parent?.type === 'BlockStatement' ? node.parent : node;
  const parent = holder.parent;
  return parent?.type === 'IfStatement' && (parent.consequent === holder || parent.alternate === holder)
    ? parent
    : undefined;
}

export const noAcceptanceSkips: Rule.RuleModule = {
  meta: {
    type: 'problem',
    docs: {
      description:
        'Ban .skip, .only, .todo, an ungated skipIf/runIf and a gate early return inside a test in the acceptance suite',
    },
    schema: [],
    messages: {
      banned:
        '`{{name}}` turns tests off in the source, where no reporter sees it. Gate the ' +
        'registration with `.skipIf(gate.skip)` or `.runIf(…)`, or delete the test.',
      ungated:
        '`{{name}}` reads no gate, so it is a skip in the source. Pass a capability gate ' +
        '(`gate.skip`), or delete the test.',
      constant:
        '`{{name}}` holds a constant, so it is a skip in the source. Pass the capability ' +
        'gate alone (`gate.skip`).',
      inverted:
        '`{{name}}` inverts the skip, so the test runs only where the capability is absent. ' +
        'Use `skipIf(gate.skip)`, `skipIf(!hasX)` or `runIf(!gate.skip)`.',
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
        const api = rootApi(context, node.object as Node);
        if (api === undefined) return;
        context.report({ node, messageId: 'banned', data: { name: `${api}.${name}` } });
      },
      CallExpression(node) {
        const callee = node.callee as Node;
        if (callee.type !== 'MemberExpression') return;
        const name = propertyName(callee);
        if (name === undefined || !CONDITIONAL.has(name)) return;
        if (rootApi(context, callee.object as Node) === undefined) return;
        const condition = node.arguments[0] as Node | undefined;
        if (condition === undefined || !readsGate(condition)) {
          context.report({ node, messageId: 'ungated', data: { name } });
        } else if (holdsConstant(condition)) {
          context.report({ node, messageId: 'constant', data: { name } });
        } else if (invertsSkip(name, condition)) {
          context.report({ node, messageId: 'inverted', data: { name } });
        }
      },
      ReturnStatement(node) {
        const guard = guardingIf(node);
        if (guard === undefined || !readsGate(guard.test as Node)) return;
        const fn = enclosingFunction(node);
        if (fn !== undefined && isTestBody(context, fn)) {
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
