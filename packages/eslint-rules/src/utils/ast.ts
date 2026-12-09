/**
 * Plain-AST readings the package's rules share: a value with its TypeScript
 * wrappers taken off, the name a member expression or a destructuring property
 * reads when it is written out, and whether a reference sits in a type.
 */

import type { Rule } from 'eslint';

type EsMemberExpression = Extract<Rule.Node, { type: 'MemberExpression' }>;

/** Wrappers that leave the value as it is: `x!`, `x as T`, `x satisfies T`, and an optional chain's `a?.b()`. */
export const VALUE_WRAPPERS: ReadonlySet<string> = new Set([
  'TSNonNullExpression',
  'TSAsExpression',
  'TSSatisfiesExpression',
  'ChainExpression',
]);

/** `node` with any TypeScript value wrappers taken off. */
export function unwrap<T extends { type: string }>(node: T): T;
export function unwrap<T extends { type: string }>(node: T | null | undefined): T | null | undefined;
export function unwrap<T extends { type: string }>(node: T | null | undefined): T | null | undefined {
  let current = node;
  while (current && VALUE_WRAPPERS.has(current.type)) {
    current = (current as { expression?: T }).expression;
  }
  return current;
}

/**
 * The property name a member expression reads when it is written out: `a.b`,
 * `a['b']`, or `` a[`b`] ``, a template with no expression. A computed
 * identifier (`a[key]`) is a variable used as a key, so it has none.
 */
export function propertyName(node: Pick<EsMemberExpression, 'computed' | 'property'>): string | undefined {
  const { property } = node;
  if (!node.computed && property.type === 'Identifier') return property.name;
  if (node.computed && property.type === 'Literal' && typeof property.value === 'string') {
    return property.value;
  }
  if (node.computed && property.type === 'TemplateLiteral' && property.expressions.length === 0) {
    return property.quasis[0]?.value.cooked ?? undefined;
  }
  return undefined;
}

/** The key a destructuring property names when it is written out: `storage` in `{ storage }` or `{ storage: s }`. */
export function destructuredKey(node: Rule.Node): string | undefined {
  if (node.type !== 'Property' || node.parent.type !== 'ObjectPattern') return undefined;
  const { key } = node;
  if (!node.computed && key.type === 'Identifier') return key.name;
  if (key.type === 'Literal' && typeof key.value === 'string') return key.value;
  return undefined;
}

/** Whether an identifier sits in a type, `typeof setTimeout`, which runs nothing. */
export function isTypeQuery(identifier: { parent?: unknown }): boolean {
  return (identifier.parent as { type?: string } | undefined)?.type === 'TSTypeQuery';
}
