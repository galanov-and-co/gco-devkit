/**
 * The Spec row: the `.gco.spec.json` `i18n` block validated and resolved by the registry (Phase 5's schema).
 */
import { I18nSpecError, LANGUAGES, PSEUDO_LOCALES, resolveSets } from '@galanov-and-co/i18n/registry';
import type { Mode, ResolvedSets } from '@galanov-and-co/i18n/registry';

import type { Problem } from '../problem.js';
import { SPEC_FILE } from '../product.js';
import type { Product } from '../product.js';

/**
 * Whether an `i18n` block has the registry's shape (`maxTier`), which the tool reads. The old shape (`defaultLocale`
 * and `locales`, as gco-iam and nightale have today) keeps gco-doctor's own checks (decisions.md PD-35).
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
  try {
    return { sets: resolveSets(spec, { mode }), problems: [] };
  } catch (error) {
    if (!(error instanceof I18nSpecError)) throw error;
    return {
      problems: error.problems.map((text) => {
        const at = text.indexOf(': ');
        return { file: SPEC_FILE, key: text.slice(0, at), problem: `${text.slice(at + 2)}.`, fix: FIX };
      }),
    };
  }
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
