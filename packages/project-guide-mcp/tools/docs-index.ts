import { formatCatalogEntries } from '../lib/catalog-formatter.js';
import { buildCatalog, getProjectRoot } from '../lib/docs-scanner.js';

/**
 * Build the docsIndex() response.
 * Returns only the catalog -- no project guide, no root rules, no in-progress work.
 */
export function buildDocsIndex(): string {
  const projectRoot = getProjectRoot();
  const catalog = buildCatalog(projectRoot);

  const lines = [
    '# Documentation Index',
    '',
    'Paths are full docs()-compatible paths — use them as-is in `docs(["path"])` calls.',
  ];
  lines.push(...formatCatalogEntries(catalog.categories, { headingLevel: 2, verbose: false }));

  return lines.join('\n');
}
