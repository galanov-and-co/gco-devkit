/**
 * What the Durable Object lifecycle rules share: which files are tests or the
 * host's class shell, the module function a node sits in, and the reads of a
 * name, written out or destructured.
 */

import type { Rule } from 'eslint';

import { destructuredKey, propertyName, unwrap } from './ast.js';
import { toPosix } from './path.js';

/** Just enough of what can hold an object pattern: a declarator, an assignment or an outer pattern's property. */
interface PatternHolder {
  type: string;
  id?: unknown;
  init?: Rule.Node | null;
  left?: unknown;
  right?: Rule.Node;
  value?: unknown;
}

/** The class shell of a generated host, where its storage, erase and schema helpers live. */
export const SHELL_FILE = 'src/object-shell.ts';

/** A test file by the portfolio's naming, `name.unit.test.ts` and the rest. */
const TEST_FILE = /\.test\.[cm]?[jt]sx?$/;

/**
 * Whether `node` names `name`: the identifier itself (`ctx`), or a member that reads it
 * written out (`this.ctx`, `object.ctx`, `this['ctx']`), through any TypeScript wrapper.
 */
export function namesProperty(node: Rule.Node, name: string): boolean {
  const target = unwrap(node);
  if (target.type === 'Identifier') return target.name === name;
  return target.type === 'MemberExpression' && propertyName(target) === name;
}

/**
 * Whether the object pattern holding `property` takes apart `name`: one declared or assigned from it
 * (`const { storage } = ctx`, `= this.ctx`), or nested under its key (`const { ctx: { storage } } = this`).
 */
export function destructuresFrom(property: Rule.Node, name: string): boolean {
  const pattern = property.parent as unknown;
  const holder = (property.parent?.parent ?? null) as PatternHolder | null;
  if (holder?.type === 'VariableDeclarator' && holder.id === pattern) {
    return holder.init != null && namesProperty(holder.init, name);
  }
  if (holder?.type === 'AssignmentExpression' && holder.left === pattern) {
    return holder.right !== undefined && namesProperty(holder.right, name);
  }
  return holder?.type === 'Property' && holder.value === pattern && destructuredKey(holder as Rule.Node) === name;
}

/** Whether `filename` is a test file, which may drive the object machinery directly. */
export function isTestFile(filename: string): boolean {
  return TEST_FILE.test(toPosix(filename));
}

/** Whether `filename` is the host's class shell, `src/object-shell.ts`, wherever the lint runs from. */
export function isShellFile(filename: string): boolean {
  const path = toPosix(filename);
  return path === SHELL_FILE || path.endsWith(`/${SHELL_FILE}`);
}

/**
 * The name of the module-level function declaration `node` sits directly in:
 * `erase` for a call in `async function erase() { … }`, exported or not. A
 * call inside a nested function, a method or an arrow sits in that one
 * instead, so it has none.
 */
export function enclosingModuleFunction(node: Rule.Node): string | undefined {
  for (let current: Rule.Node | null = node.parent; current; current = current.parent) {
    if (
      current.type !== 'FunctionDeclaration' &&
      current.type !== 'FunctionExpression' &&
      current.type !== 'ArrowFunctionExpression'
    ) {
      continue;
    }
    if (current.type !== 'FunctionDeclaration' || !current.id) return undefined;
    const parent = current.parent;
    const atModuleLevel =
      parent.type === 'Program' ||
      (parent.type === 'ExportNamedDeclaration' && parent.parent.type === 'Program');
    return atModuleLevel ? current.id.name : undefined;
  }
  return undefined;
}

/**
 * Listeners that call `report` on each read of the method `name`, written out
 * (`storage.deleteAll()`, `storage['deleteAll']`) or destructured
 * (`const { deleteAll } = storage`), whatever it is read from.
 */
export function methodReads(name: string, report: (node: Rule.Node) => void): Rule.RuleListener {
  return {
    MemberExpression(node) {
      if (propertyName(node) === name) report(node);
    },
    Property(node) {
      if (destructuredKey(node) === name) report(node);
    },
  };
}
