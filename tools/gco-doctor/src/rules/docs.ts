import fs from 'node:fs';
import path from 'node:path';
import { validateDocs } from './docs/validate.js';
import type { Rule, RuleOptions, RuleResult } from '../types.js';

function detectAllowPlanning(docsDir: string): boolean {
  for (const candidate of [docsDir, path.dirname(docsDir)]) {
    const pkgPath = path.join(candidate, 'package.json');
    try {
      const pkg = JSON.parse(fs.readFileSync(pkgPath, 'utf8')) as { name?: unknown };
      if (pkg.name === '@galanov-and-co/gco-docs') return false;
    } catch {
      // ignore missing or unparseable package.json
    }
  }
  return true;
}

export const docsRule: Rule = {
  name: 'docs',
  async run(projectRoot, _manifest, options?: RuleOptions) {
    const docsDir = options?.docsPath ?? path.join(projectRoot, 'docs');
    if (!fs.existsSync(docsDir)) return [];

    const allowPlanning = detectAllowPlanning(docsDir);
    const results: RuleResult[] = [];
    for (const issue of validateDocs(docsDir, { allowPlanning })) {
      results.push({
        resource: 'docs',
        file: issue.path,
        line: issue.line,
        message: issue.message,
        severity: issue.severity,
        action:
          issue.severity === 'error'
            ? `Fix docs convention violation (${issue.code})`
            : `Review docs convention (${issue.code})`,
      });
    }
    return results;
  },
};
