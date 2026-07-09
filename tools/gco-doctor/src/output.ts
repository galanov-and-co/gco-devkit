import type { ProjectManifest } from './manifest.js';
import type { RuleResult } from './types.js';

export function formatResults(
  projectName: string,
  manifest: ProjectManifest,
  results: RuleResult[],
): { output: string; hasIssues: boolean } {
  const byResource = new Map<string, RuleResult[]>();
  const resourceOrder: string[] = [
    ...manifest.spec.components.map((c) => c.path),
    ...manifest.spec.databases.map((d) => d.path),
    'project',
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

  let totalErrors = 0;
  let totalWarnings = 0;
  let resourcesWithErrors = 0;

  for (const [resourcePath, issues] of byResource) {
    lines.push(resourcePath);

    if (issues.length === 0) {
      lines.push('  ✓ All checks passed');
    } else {
      const resourceErrors = issues.filter((i) => (i.severity ?? 'error') === 'error').length;
      if (resourceErrors > 0) resourcesWithErrors++;
      totalErrors += resourceErrors;
      totalWarnings += issues.length - resourceErrors;

      for (const issue of issues) {
        const location = issue.line != null ? `${issue.file}:${issue.line}` : issue.file;
        const icon = (issue.severity ?? 'error') === 'warn' ? '⚠' : '✗';
        lines.push(`  ${icon} ${location} — ${issue.message}`);
        lines.push(`      → ${issue.action}`);
      }
    }

    lines.push('');
  }

  const hasIssues = totalErrors > 0;
  if (totalErrors === 0 && totalWarnings === 0) {
    lines.push('All checks passed');
  } else if (totalErrors === 0) {
    lines.push(`Summary: ${totalWarnings} warning${totalWarnings !== 1 ? 's' : ''}`);
  } else {
    const warnPart =
      totalWarnings > 0 ? `, ${totalWarnings} warning${totalWarnings !== 1 ? 's' : ''}` : '';
    lines.push(
      `Summary: ${totalErrors} error${totalErrors !== 1 ? 's' : ''}${warnPart} in ${resourcesWithErrors} resource${resourcesWithErrors !== 1 ? 's' : ''}`,
    );
  }

  return { output: lines.join('\n'), hasIssues };
}
