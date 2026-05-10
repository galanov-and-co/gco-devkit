import { readAndFormat } from '../lib/docs-reader.js';
import { getCoreRoot, getProjectDocsRoot, resolvePaths } from '../lib/docs-scanner.js';
import type { ResolvedFile } from '../lib/docs-scanner.js';

/**
 * Build the docs() response for given paths.
 * Resolves each path against both the universal core and the project corpus. If a path
 * exists in both sources, returns both documents (each with its own source-labeled header)
 * so the agent can apply the precedence rule from projectGuide()/workflow.md.
 */
export function buildDocs(paths: string[]): string {
  const coreRoot = getCoreRoot();
  const projectDocsRoot = getProjectDocsRoot();

  const deduplicatedPaths = deduplicatePaths(paths);
  const { resolved, warnings } = resolvePaths(coreRoot, projectDocsRoot, deduplicatedPaths);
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

/**
 * Dedupe by (source, resolvedPath). Identical paths from the same source are collapsed; the
 * same path appearing in both core and project is preserved twice so the agent can compare.
 */
function deduplicateResolved(resolved: ResolvedFile[]): ResolvedFile[] {
  const seen = new Set<string>();
  const unique: ResolvedFile[] = [];

  for (const file of resolved) {
    const key = `${file.source}::${file.resolvedPath}`;
    if (seen.has(key)) continue;
    seen.add(key);
    unique.push(file);
  }

  return unique;
}
