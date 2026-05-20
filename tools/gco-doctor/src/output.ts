import type { ProjectManifest } from './manifest.js';
import type { RuleResult } from './types.js';

/**
 * Format rule results as a per-resource report. Every manifest resource (plus
 * `docs`) is listed, so resources with no issues still print "✓ All checks
 * passed" — the report is exhaustive, not just issue-filtered.
 */
export function formatResults(
  projectName: string,
  manifest: ProjectManifest,
  results: RuleResult[],
): { output: string; hasIssues: boolean } {
  const byResource = new Map<string, RuleResult[]>();
  const resourceOrder: string[] = [
    ...manifest.spec.components.map((c) => c.path),
    ...manifest.spec.databases.map((d) => d.path),
    'docs',
  ];
  for (const resource of resourceOrder) {
    byResource.set(resource, []);
  }
  for (const result of results) {
    const list = byResource.get(result.resource);
    if (list) list.push(result);
    else byResource.set(result.resource, [result]);
  }

  const lines: string[] = [];
  const resourceCount = byResource.size;
  lines.push(
    `Checking project: ${projectName} (${resourceCount} resource${resourceCount !== 1 ? 's' : ''})`,
  );
  lines.push('');

  let totalIssues = 0;
  let resourcesWithIssues = 0;

  for (const [resourcePath, issues] of byResource) {
    lines.push(resourcePath);

    if (issues.length === 0) {
      lines.push('  ✓ All checks passed');
    } else {
      resourcesWithIssues++;
      totalIssues += issues.length;
      for (const issue of issues) {
        const location = issue.line != null ? `${issue.file}:${issue.line}` : issue.file;
        lines.push(`  ✗ ${location} — ${issue.message}`);
        lines.push(`      → ${issue.action}`);
      }
    }

    lines.push('');
  }

  if (totalIssues === 0) {
    lines.push('All checks passed');
  } else {
    lines.push(
      `Summary: ${totalIssues} issue${totalIssues !== 1 ? 's' : ''} in ${resourcesWithIssues} resource${resourcesWithIssues !== 1 ? 's' : ''}`,
    );
  }

  return { output: lines.join('\n'), hasIssues: totalIssues > 0 };
}
