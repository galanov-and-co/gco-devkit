/**
 * The Spec row: the `.gco.spec.json` `i18n` block validated and resolved by the registry.
 */

import { I18nSpecError, LANGUAGES, PSEUDO_LOCALES, resolveSets } from '@galanov-and-co/i18n/registry';
import type { Mode, ResolvedSets } from '@galanov-and-co/i18n/registry';
import path from 'node:path';

import type { Problem } from '../problem.js';
import { SPEC_FILE } from '../product.js';
import type { Product } from '../product.js';

/**
 * Whether an `i18n` block has the registry's shape (`maxTier`), which the tool reads and gco-iam and nightale use. The
 * old shape (`defaultLocale` and `locales`) is refused.
 */
export function isNewShape(i18n: unknown): boolean {
  return typeof i18n === 'object' && i18n !== null && 'maxTier' in i18n && !('locales' in i18n);
}

const FIX = 'correct it in .gco.spec.json.';

/** The sets in `mode`, or the problems that stop them. */
export function resolveSpec(product: Product, mode: Mode): { sets?: ResolvedSets; problems: Problem[] } {
  const { spec } = product;
  if (typeof spec === 'string') {
    return {
      problems: [{ file: SPEC_FILE, problem: spec, fix: 'run gco-i18n in the product root, beside .gco.spec.json.' }],
    };
  }
  if (!isNewShape(spec['i18n'])) {
    return {
      problems: [
        {
          file: SPEC_FILE,
          key: 'i18n',
          problem: 'has no maxTier block; gco-i18n reads the registry shape, not a locales list.',
          fix: 'replace i18n with { "defaultLocale": "en", "maxTier": <0-3> } (portfolio/rules/i18n.md).',
        },
      ],
    };
  }
  const components = componentProblems(product);
  try {
    return { sets: resolveSets(spec, { mode }), problems: components };
  } catch (error) {
    if (!(error instanceof I18nSpecError)) throw error;
    return {
      problems: [
        ...error.problems.map((text) => {
          const at = text.indexOf(': ');
          return { file: SPEC_FILE, key: text.slice(0, at), problem: `${text.slice(at + 2)}.`, fix: FIX };
        }),
        ...components,
      ],
    };
  }
}

/** Why a component's `path` leaves the product, or undefined when it stays inside. */
export function pathOutside(at: string): string | undefined {
  const normal = path.posix.normalize(at);
  return path.posix.isAbsolute(at)
    ? `"${at}" is absolute; a component's path is relative to the product root.`
    : normal === '..' || normal.startsWith('../')
      ? `"${at}" is outside the product root.`
      : undefined;
}

/**
 * A component's `path` must stay inside the product: the tool reads and writes there, and walks up from it to the root.
 * A component of the retired `frontend` type is refused: it is the `website` type under its old name, never read as one.
 */
function componentProblems(product: Product): Problem[] {
  return product.components.flatMap((component) => {
    const retired: Problem[] =
      component.type === 'frontend'
        ? [
            {
              file: SPEC_FILE,
              key: `components.${component.name}.type`,
              problem: '"frontend" is a type gco-i18n no longer reads.',
              fix: 'write "type": "website" in .gco.spec.json; its "path" stays as it is.',
            },
          ]
        : [];
    const problem = pathOutside(component.path);
    return problem === undefined
      ? retired
      : [...retired, { file: SPEC_FILE, key: `components.${component.name}.path`, problem, fix: FIX }];
  });
}

const ORDER = new Map([...LANGUAGES, ...PSEUDO_LOCALES].map((language, index) => [language.code, index]));

/** Every language some component ships, in registry order, pseudo-locales last: the catalogs the product keeps. */
export function productLanguages(sets: ResolvedSets): string[] {
  const all = new Set(Object.values(sets.components).flatMap((component) => component.shipped));
  if (Object.keys(sets.components).length === 0) {
    for (const code of [...sets.product, ...PSEUDO_LOCALES.map((p) => p.code)]) all.add(code);
  }
  return [...all].sort((a, b) => (ORDER.get(a) ?? 0) - (ORDER.get(b) ?? 0));
}
