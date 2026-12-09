/**
 * ESLint rule: storage-in-shell
 *
 * Only the class shell, `src/object-shell.ts`, touches an object's raw storage: it creates and
 * upgrades the schema, keeps the set-up mark and erases. Product code reaches storage through
 * `this.db`, or the `db` of the object a hook or task is given, so every write goes through the
 * shell's guard. The rule flags, outside the shell:
 *   - the `storage` of `ctx` or of any `.ctx`: `ctx.storage`, `this.ctx.storage`,
 *     `object.ctx.storage`, written out or destructured (`const { storage } = this.ctx`,
 *     `const { ctx: { storage } } = this`);
 *   - Drizzle's raw client, the same storage: the `$client` of `db` or of any `.db`
 *     (`this.db.$client`), written out or destructured.
 * Storage passed on under another name (`const c = this.ctx; c.storage`) or destructured from a
 * parameter is not traced. Test files are exempt.
 *
 * Plain AST, no options: which files are host code is the host's lint config.
 */

import type { Rule } from 'eslint';

import { destructuredKey, propertyName } from '../../utils/ast.js';
import { destructuresFrom, isShellFile, isTestFile, namesProperty } from '../../utils/durable-object.js';

/** Each raw way into storage: the property read, and what it is read from. */
const RAW = [
  { property: 'storage', from: 'ctx', messageId: 'storage' },
  { property: '$client', from: 'db', messageId: 'client' },
] as const;

const rule: Rule.RuleModule = {
  meta: {
    type: 'problem',
    docs: {
      description: '`ctx.storage` only in the Durable Object class shell; product code uses `db`',
      recommended: false,
    },
    schema: [],
    messages: {
      storage:
        'Only the class shell (`src/object-shell.ts`) reads `ctx.storage`. Use `this.db`, or the `db` of the object a hook is given.',
      client:
        '`db.$client` is the raw storage, which only the class shell reads. Query through `db` itself.',
    },
  },

  create(context: Rule.RuleContext): Rule.RuleListener {
    if (isTestFile(context.filename) || isShellFile(context.filename)) return {};
    return {
      MemberExpression(node) {
        const name = propertyName(node);
        const raw = RAW.find((entry) => entry.property === name);
        if (raw && namesProperty(node.object as Rule.Node, raw.from)) {
          context.report({ node, messageId: raw.messageId });
        }
      },
      Property(node) {
        const key = destructuredKey(node);
        const raw = RAW.find((entry) => entry.property === key);
        if (raw && destructuresFrom(node, raw.from)) context.report({ node, messageId: raw.messageId });
      },
    };
  },
};

export default rule;
