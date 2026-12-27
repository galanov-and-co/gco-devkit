/** What the SEO check prints: each mistake once, however many languages repeat it. */

import {
  describePages,
  splitLanguage,
  withoutLanguage,
  type SiteLanguages,
} from '../page-language.ts';

/** One checked page. */
export interface CheckedPage {
  /** The address it is served at. */
  readonly address: string;
  readonly title?: string;
  readonly description?: string;
  readonly issues: readonly string[];
  readonly warnings: readonly string[];
}

export interface FindingLine {
  readonly kind: 'issue' | 'warning';
  /** The first page's own message. */
  readonly text: string;
  /** How many languages repeat it, and one address. */
  readonly pages: string;
  /** The first page's title or description, when the message is about it. */
  readonly about?: string;
}

/** The title or description `text` starts with the name of, shortened. */
function subject(text: string, page: CheckedPage): string | undefined {
  const [name, value] = text.startsWith('Title ')
    ? ['Title', page.title]
    : text.startsWith('Description ')
      ? ['Description', page.description]
      : [];
  if (!value) return undefined;
  return `${name}: "${value.length > 80 ? `${value.slice(0, 80)}...` : value}"`;
}

/** Every finding, issues first: one line for each mistake on each page, all its languages together. */
export function findingLines(
  pages: readonly CheckedPage[],
  languages: SiteLanguages,
): FindingLine[] {
  const lines: FindingLine[] = [];
  for (const kind of ['issue', 'warning'] as const) {
    const groups = new Map<string, { text: string; first: CheckedPage; found: Set<string> }>();
    for (const page of pages) {
      const { language, page: route } = splitLanguage(page.address, languages);
      for (const text of kind === 'issue' ? page.issues : page.warnings) {
        // A length differs between languages, and so may its limits.
        const key = `${route} ${withoutLanguage(text, languages).replace(/ \(\d+ chars\).*/, '')}`;
        const group = groups.get(key) ?? { text, first: page, found: new Set<string>() };
        groups.set(key, group);
        const named = language ?? languageOfFirstUrl(text, languages);
        if (named !== undefined) group.found.add(named);
      }
    }
    for (const { text, first, found } of groups.values()) {
      const about = subject(text, first);
      lines.push({
        kind,
        text,
        pages: describePages(found, first.address),
        ...(about === undefined ? {} : { about }),
      });
    }
  }
  return lines;
}

/** The sitemap has no language of its own: its findings name the page they are about first. */
function languageOfFirstUrl(text: string, languages: SiteLanguages): string | undefined {
  const url = /https?:\/\/[^\s/]+(\/[^\s:]*)/.exec(text);
  return url === null ? undefined : splitLanguage(url[1]!, languages).language;
}
