import { existsSync } from 'node:fs';
import path from 'node:path';
import { validateDocs } from '@galanov-and-co/gco-docs-check';
import type { Rule, RuleResult } from '../types.js';

/**
 * Delegates to `gco-docs-check`'s programmatic API. Only `error`-severity
 * issues become RuleResults — `gco-doctor` fails on any RuleResult, whereas the
 * `gco-docs-check` CLI fails only on errors; emitting warnings would change
 * that pass/fail behavior.
 */
export const docsRule: Rule = {
  name: 'docs',
  async run(projectRoot) {
    const docsDir = path.join(projectRoot, 'docs');
    if (!existsSync(docsDir)) return [];

    const results: RuleResult[] = [];
    for (const issue of validateDocs(docsDir)) {
      if (issue.severity !== 'error') continue;
      results.push({
        resource: 'docs',
        file: issue.path,
        line: issue.line,
        message: issue.message,
        action: `Fix docs convention violation (${issue.code})`,
      });
    }
    return results;
  },
};
