/**
 * ESLint rule: no-set-alarm
 *
 * An object has one alarm, and the scheduler package (`@galanov-and-co/do-scheduler`) owns it:
 * the class shell's `alarm()` hands each wake to it, and its tasks are how an object does work
 * later. A `setAlarm` anywhere in host code would move that alarm under the scheduler, so the
 * rule flags every read of it, written out or destructured, whatever it is read from. Test files
 * are exempt, so a test can arm the alarm to drive the scheduler.
 *
 * Plain AST, no options: which files are host code is the host's lint config.
 */

import type { Rule } from 'eslint';

import { isTestFile, methodReads } from '../../utils/durable-object.js';

const rule: Rule.RuleModule = {
  meta: {
    type: 'problem',
    docs: {
      description: 'No `setAlarm` in Durable Object host code: the scheduler owns the alarm',
      recommended: false,
    },
    schema: [],
    messages: {
      setAlarm:
        'The scheduler owns the object\'s alarm, so host code never calls `setAlarm`. Schedule a task with the shell\'s `scheduleTask()` instead.',
    },
  },

  create(context: Rule.RuleContext): Rule.RuleListener {
    if (isTestFile(context.filename)) return {};
    return methodReads('setAlarm', (node) => context.report({ node, messageId: 'setAlarm' }));
  },
};

export default rule;
