import { readAndFormat } from '../lib/docs-reader.js';
import { getProjectRoot, resolvePaths } from '../lib/docs-scanner.js';
import type { ResolvedPath } from '../lib/docs-scanner.js';

/**
 * Build the docs() response for given paths.
 * Pure document serving -- resolves each path, reads content, returns formatted markdown.
 * Stateless and idempotent.
 */
export function buildDocs(paths: string[]): string {
  const projectRoot = getProjectRoot();
  const deduplicatedPaths = deduplicatePaths(paths);
  const { resolved, warnings } = resolvePaths(projectRoot, deduplicatedPaths);
  const uniqueResolved = deduplicateResolved(resolved);

  if (uniqueResolved.length === 0 && warnings.length === 0) {
    return 'No documents found for the requested paths.';
  }

  const parts: string[] = [
    '# Documents',
    '',
    `**Requested:** ${String(deduplicatedPaths.length)} paths`,
    `**Resolved:** ${String(uniqueResolved.length)} documents`,
    `**Warnings:** ${String(warnings.length)}`,
  ];

  if (uniqueResolved.length > 0) {
    parts.push('', readAndFormat(uniqueResolved));
  }

  if (warnings.length > 0) {
    parts.push('', '## Warnings');
    for (const warning of warnings) {
      parts.push(`- ${warning}`);
    }
  }

  return parts.join('\n');
}

function deduplicatePaths(paths: string[]): string[] {
  return [...new Set(paths)];
}

function deduplicateResolved(resolved: ResolvedPath[]): ResolvedPath[] {
  const seen = new Set<string>();
  const unique: ResolvedPath[] = [];

  for (const file of resolved) {
    if (seen.has(file.resolvedPath)) continue;
    seen.add(file.resolvedPath);
    unique.push(file);
  }

  return unique;
}
