/**
 * ESLint rule: delete-all-in-erase
 *
 * `deleteAll()` wipes an object's storage. The class shell's erase is the one place that does it
 * in order: what the object made outside itself first, then its alarm, then its storage, then a
 * fresh scheduler and the object marked not set up. A `deleteAll()` anywhere else skips that
 * order, so the rule flags every read of `deleteAll`, written out or destructured, but one
 * directly in the module function `erase` of `src/object-shell.ts`: not a nested function or
 * arrow inside it, not a class method. Test files are exempt.
 *
 * Plain AST, no options: which files are host code is the host's lint config.
 */

import type { Rule } from 'eslint';

import { enclosingModuleFunction, isShellFile, isTestFile, methodReads } from '../../utils/durable-object.js';

/** The class shell's erase helper, its only place for `deleteAll()`. */
const ERASE = 'erase';

const rule: Rule.RuleModule = {
  meta: {
    type: 'problem',
    docs: {
      description: '`deleteAll` only in the class shell\'s erase helper',
      recommended: false,
    },
    schema: [],
    messages: {
      deleteAll:
        '`deleteAll` belongs only to the class shell\'s erase (`erase` in `src/object-shell.ts`), which deletes external data and the alarm first. Call `eraseObject()` instead.',
    },
  },

  create(context: Rule.RuleContext): Rule.RuleListener {
    if (isTestFile(context.filename)) return {};
    const inShell = isShellFile(context.filename);
    return methodReads('deleteAll', (node) => {
      if (inShell && enclosingModuleFunction(node) === ERASE) return;
      context.report({ node, messageId: 'deleteAll' });
    });
  },
};

export default rule;
