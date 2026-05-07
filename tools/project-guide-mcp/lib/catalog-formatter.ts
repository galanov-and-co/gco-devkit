import type { CategoryEntry, ScopeEntry } from './docs-scanner.js';

const CATEGORY_DESCRIPTIONS: Record<string, { short: string; long: string }> = {
  rules: {
    short: '"What must be true?"',
    long: 'Prescriptive constraints, thresholds, and conventions. Load before implementing\nto know what is required and what is forbidden for the affected scopes.',
  },
  'how-to': {
    short: '"How do I do X?"',
    long: 'Step-by-step procedures and skills. Load when you need to perform a specific\ntask. **Always load the relevant how-to before acting** -- project procedures\ntake precedence over your default knowledge.',
  },
  overview: {
    short: '"How does X work?"',
    long: 'Architecture, design patterns, and domain expertise. Load when you need to\nunderstand how a system component works before making changes.',
  },
};

export interface FormatCatalogOptions {
  /** Heading level for categories: 2 → "##", 3 → "###" */
  headingLevel: number;
  /** Include long descriptions and docs() hints in category headers */
  verbose: boolean;
  /** Optional prefix text for the rules category (e.g., "Root rules are inlined above.") */
  rulesPreamble?: string;
}

export function formatFileEntry(docsPath: string, description: string): string {
  return description ? `- ${docsPath}: "${description}"` : `- ${docsPath}`;
}

export function formatScopeEntry(scope: ScopeEntry, category: string, layer: string): string {
  const prefix = `docs/${layer}/${category}/${scope.name}/`;
  return scope.description ? `- ${prefix} -- ${scope.description}` : `- ${prefix}`;
}

export function formatCategoryHeader(category: string, options: FormatCatalogOptions): string {
  const hashes = '#'.repeat(options.headingLevel);
  const desc = CATEGORY_DESCRIPTIONS[category];
  if (!desc) return `${hashes} ${category}/`;

  if (options.verbose) {
    return `${hashes} ${category}/ -- ${desc.short}\n\n${desc.long}`;
  }
  return `${hashes} ${category}/ -- ${desc.short}`;
}

/**
 * Format catalog categories into markdown lines.
 * Used by both projectGuide() and docsIndex().
 *
 * File paths are shown as full docs()-compatible paths (e.g., "docs/core/rules/git.md")
 * that can be passed directly to docs() calls.
 */
export function formatCatalogEntries(
  categories: CategoryEntry[],
  options: FormatCatalogOptions,
): string[] {
  const lines: string[] = [];

  for (const cat of categories) {
    lines.push('');
    lines.push(formatCategoryHeader(cat.category, options));
    lines.push('');

    if (options.rulesPreamble && cat.category === 'rules') {
      lines.push(options.rulesPreamble);
      lines.push('');
    }

    for (const file of cat.rootFiles) {
      lines.push(formatFileEntry(file.resolvedPath, file.description));
    }

    for (const scope of cat.scopes) {
      const coreFiles = scope.files.filter((f) => f.resolvedPath.startsWith('docs/core/'));
      const productFiles = scope.files.filter((f) => f.resolvedPath.startsWith('docs/product/'));

      if (coreFiles.length > 0) {
        lines.push(formatScopeEntry(scope, cat.category, 'core'));
        for (const file of coreFiles) {
          lines.push(`    ${formatFileEntry(file.resolvedPath, file.description)}`);
        }
      }

      if (productFiles.length > 0) {
        lines.push(formatScopeEntry(scope, cat.category, 'product'));
        for (const file of productFiles) {
          lines.push(`    ${formatFileEntry(file.resolvedPath, file.description)}`);
        }
      }

      if (coreFiles.length === 0 && productFiles.length === 0) {
        lines.push(`- docs/core/${cat.category}/${scope.name}/`);
      }
    }
  }

  return lines;
}
