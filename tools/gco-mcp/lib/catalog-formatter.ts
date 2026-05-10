import type { Catalog, CategoryEntry, ScopeEntry, Source, SourceCatalog } from './docs-scanner.js';

const SOURCE_LABELS: Record<Source, string> = {
  core: 'Universal core',
  project: 'Project-specific',
};

const CATEGORY_DESCRIPTIONS: Record<string, string> = {
  rules: '"What must be true?" — prescriptive constraints loaded before implementing.',
  'how-to': '"How do I do X?" — step-by-step procedures loaded before acting.',
  overview: '"How does X work?" — system descriptions loaded for understanding.',
  planning: 'Active and historical project planning artifacts.',
};

export interface FormatCatalogOptions {
  /** When set, prepended to the rules subsection on the project side. */
  rulesPreamble?: string;
}

export function formatFileEntry(resolvedPath: string, description: string): string {
  return description ? `- ${resolvedPath} — ${description}` : `- ${resolvedPath}`;
}

export function formatScopeHeader(scope: ScopeEntry, category: string): string {
  const prefix = `${category}/${scope.name}`;
  return scope.description ? `#### ${prefix}/ — ${scope.description}` : `#### ${prefix}/`;
}

export function formatCategoryHeader(category: string): string {
  const desc = CATEGORY_DESCRIPTIONS[category];
  return desc ? `### ${category}/ — ${desc}` : `### ${category}/`;
}

function isCategoryEmpty(cat: CategoryEntry): boolean {
  return cat.rootFiles.length === 0 && cat.scopes.every((s) => s.files.length === 0);
}

function formatSourceSection(
  catalog: SourceCatalog,
  options: FormatCatalogOptions,
): string[] {
  const lines: string[] = [];
  lines.push(`## ${SOURCE_LABELS[catalog.source]}`);

  const nonEmpty = catalog.categories.filter((c) => !isCategoryEmpty(c));
  if (nonEmpty.length === 0) {
    lines.push('');
    lines.push('_(none)_');
    return lines;
  }

  for (const cat of catalog.categories) {
    lines.push('');
    lines.push(formatCategoryHeader(cat.category));

    if (isCategoryEmpty(cat)) {
      lines.push('');
      lines.push('_(none)_');
      continue;
    }

    if (options.rulesPreamble && cat.category === 'rules' && catalog.source === 'project') {
      lines.push('');
      lines.push(options.rulesPreamble);
    }

    if (cat.rootFiles.length > 0) {
      lines.push('');
      for (const file of cat.rootFiles) {
        lines.push(formatFileEntry(file.resolvedPath, file.description));
      }
    }

    for (const scope of cat.scopes) {
      lines.push('');
      lines.push(formatScopeHeader(scope, cat.category));
      for (const file of scope.files) {
        lines.push(formatFileEntry(file.resolvedPath, file.description));
      }
    }
  }

  return lines;
}

/**
 * Format the two-source catalog for both `projectGuide()` and `docsIndex()`.
 */
export function formatCatalog(catalog: Catalog, options: FormatCatalogOptions = {}): string {
  const lines: string[] = [];
  lines.push(...formatSourceSection(catalog.core, options));
  lines.push('');
  lines.push(...formatSourceSection(catalog.project, options));
  return lines.join('\n');
}
