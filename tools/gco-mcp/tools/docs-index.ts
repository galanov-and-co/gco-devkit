import { formatCatalog } from '../lib/catalog-formatter.js';
import { buildCatalog, getCoreRoot, getProjectDocsRoot } from '../lib/docs-scanner.js';

/**
 * Build the docsIndex() response.
 * Returns the two-section catalog (Universal core + Project-specific) — no project guide,
 * no root rules, no in-progress work.
 */
export function buildDocsIndex(): string {
  const coreRoot = getCoreRoot();
  const projectDocsRoot = getProjectDocsRoot();
  const catalog = buildCatalog(coreRoot, projectDocsRoot);

  const lines = [
    '# Documentation Index',
    '',
    'Paths are full docs()-compatible paths — use them as-is in `docs(["path"])` calls. Each entry is labeled by source.',
    '',
    formatCatalog(catalog),
  ];

  return lines.join('\n');
}
