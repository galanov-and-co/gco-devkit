/** What the page weight check prints for a budget a page breaks: once for all its languages, with the files to look at. */

import { describePages, splitLanguage, type SiteLanguages } from '../page-language.ts';

const BYTES_PER_KB = 1024;
const BYTE_UNITS = ['B', 'KB', 'MB', 'GB'] as const;
const ROUNDING_THRESHOLD = 0.1;

/** One budget a page breaks. */
export interface OverBudget {
  /** `html`, `Total`, or an asset category. */
  readonly category: string;
  readonly transferSize: number;
  readonly maxSize: number;
  /** What the category holds. Empty for `html`, which is the page itself. */
  readonly files: readonly {
    readonly file: string;
    readonly transferSize: number;
    readonly estimated: boolean;
  }[];
}

/**
 * Format bytes to human-readable string
 */
export function formatBytes(bytes: number): string {
  if (bytes === 0) return '0 B';
  const i = Math.floor(Math.log(bytes) / Math.log(BYTES_PER_KB));
  const value = bytes / Math.pow(BYTES_PER_KB, i);

  // For values >= 1 KB, show whole numbers if they're close to whole numbers
  if (i >= 1 && Math.abs(value - Math.round(value)) < ROUNDING_THRESHOLD) {
    return Math.round(value) + ' ' + BYTE_UNITS[i];
  }

  return parseFloat(value.toFixed(1)) + ' ' + BYTE_UNITS[i];
}

export function violationMessage({ category, transferSize, maxSize }: OverBudget): string {
  return `${category} transfer size: ${formatBytes(transferSize)} > ${formatBytes(maxSize)}`;
}

/** Each broken budget: the message, the pages, and the files, largest first. The largest page is the example. */
export function overBudgetLines(
  pages: readonly { readonly pagePath: string; readonly overBudget: readonly OverBudget[] }[],
  languages: SiteLanguages,
): string[] {
  const groups = new Map<string, { worst: OverBudget; pagePath: string; found: Set<string> }>();
  for (const { pagePath, overBudget } of pages) {
    const { language, page } = splitLanguage(pagePath, languages);
    for (const over of overBudget) {
      const key = `${page} ${over.category} ${over.maxSize}`;
      const group = groups.get(key) ?? { worst: over, pagePath, found: new Set<string>() };
      groups.set(key, group);
      if (language !== undefined) group.found.add(language);
      if (over.transferSize > group.worst.transferSize) {
        group.worst = over;
        group.pagePath = pagePath;
      }
    }
  }
  return [...groups.values()].flatMap(({ worst, pagePath, found }) => [
    violationMessage(worst),
    `  ${describePages(found, pagePath)}`,
    ...[...worst.files]
      .sort((a, b) => b.transferSize - a.transferSize)
      .map(
        ({ file, transferSize, estimated }) =>
          `    ${formatBytes(transferSize)}${estimated ? ' (estimate)' : ''}  ${file}`,
      ),
  ]);
}
