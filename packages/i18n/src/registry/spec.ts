/**
 * The `i18n` settings of `.gco.spec.json`, and the language sets they resolve to.
 *
 * Product: `i18n.defaultLocale` (must be `en`), `maxTier` (the product set is
 * every registry language up to it), `omit` (languages taken out of the product
 * set, and so out of every component and Worker; decisions.md PD-37),
 * `index.maxTier` (narrows what search engines index), `keep` (terms never
 * translated). Component: `i18n.maxTier` narrows the product set, `add` names
 * extra languages from inside it.
 *
 * Unknown keys are refused (so `content` is, until long-form lands), and every
 * problem is reported at once. Hand-written rather than zod: this is the only
 * schema the package reads, and its one runtime dependency is the ICU message
 * parser.
 */
import { I18nSpecError } from '../shared/errors.js';
import { LANGUAGES, PSEUDO_LOCALES, getLanguage, isExcluded } from './languages.js';
import { assertMode } from './match.js';
import type { Mode } from './match.js';
import type { Tier } from './types.js';

export interface I18nProductSpec {
  readonly defaultLocale: 'en';
  readonly maxTier: Tier;
  readonly omit?: readonly string[];
  readonly index?: { readonly maxTier: Tier };
  readonly keep?: readonly string[];
}

export interface I18nComponentSpec {
  readonly maxTier?: Tier;
  readonly add?: readonly string[];
}

/** The parts of `.gco.spec.json` this reads; other keys belong to other readers and are left alone. */
export interface SpecInput {
  readonly i18n?: unknown;
  readonly components?: readonly { readonly name?: unknown; readonly type?: unknown; readonly i18n?: unknown }[];
}

/** One component's languages. Each list is in registry order, pseudo-locales last. */
export interface ComponentSets {
  /** What the component ships: catalogs, the switcher, negotiation. Pseudo-locales too outside production. */
  readonly shipped: readonly string[];
  /** What search engines index: the shipped set up to `index.maxTier`, never a pseudo-locale. */
  readonly indexed: readonly string[];
  /** The product set, after `omit`. */
  readonly product: readonly string[];
}

export interface ResolvedSets {
  readonly product: readonly string[];
  /** Per component name. A `worker` component always gets the product set. */
  readonly components: Readonly<Record<string, ComponentSets>>;
}

/** `budget` raises the i18n tool's repository budget; the tool validates its shape (tools/i18n-cli check/budget.ts). */
const PRODUCT_KEYS = new Set(['defaultLocale', 'maxTier', 'omit', 'index', 'keep', 'budget']);
const INDEX_KEYS = new Set(['maxTier']);
const COMPONENT_KEYS = new Set(['maxTier', 'add']);

type Problems = string[];

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function unknownKeys(where: string, record: Record<string, unknown>, allowed: Set<string>, problems: Problems): void {
  for (const key of Object.keys(record)) {
    if (!allowed.has(key)) problems.push(`${where}.${key}: unknown field`);
  }
}

function tier(where: string, value: unknown, problems: Problems): Tier | undefined {
  if (value === 0 || value === 1 || value === 2 || value === 3) return value;
  problems.push(`${where}: must be 0, 1, 2 or 3, got ${JSON.stringify(value)}`);
  return undefined;
}

function codes(where: string, value: unknown, problems: Problems): string[] {
  if (!Array.isArray(value) || value.some((code) => typeof code !== 'string')) {
    problems.push(`${where}: must be a list of registry codes`);
    return [];
  }
  const list = value as string[];
  const seen = new Set<string>();
  for (const code of list) {
    if (seen.has(code)) problems.push(`${where}: "${code}" is listed twice`);
    seen.add(code);
  }
  return list;
}

/** Why `code` cannot be named in `where`, or `undefined` when it can. */
function registryProblem(where: string, code: string): string | undefined {
  if (isExcluded(code)) return `${where}: "${code}" is excluded from the registry; its reason is under \`excluded\` in registry/languages.yaml`;
  if (getLanguage(code) === undefined) return `${where}: "${code}" is not a registry language`;
  return undefined;
}

/**
 * Validate the `i18n` settings and resolve every component's sets.
 *
 * @throws I18nSpecError listing every problem found.
 */
export function resolveSets(spec: SpecInput, { mode }: { readonly mode: Mode }): ResolvedSets {
  assertMode(mode);
  const problems: Problems = [];
  const raw = spec.i18n;
  if (!isRecord(raw)) throw new I18nSpecError(['i18n: must be an object']);
  unknownKeys('i18n', raw, PRODUCT_KEYS, problems);

  if (raw['defaultLocale'] !== 'en') {
    problems.push(`i18n.defaultLocale: must be "en", got ${JSON.stringify(raw['defaultLocale'])}`);
  }
  const maxTier = tier('i18n.maxTier', raw['maxTier'], problems) ?? 0;
  const tierSet = LANGUAGES.filter((language) => language.tier <= maxTier).map((language) => language.code);

  const omit = raw['omit'] === undefined ? [] : codes('i18n.omit', raw['omit'], problems);
  for (const code of omit) {
    const problem = registryProblem('i18n.omit', code);
    if (problem !== undefined) problems.push(problem);
    else if (code === 'en') problems.push('i18n.omit: "en" is the default locale and cannot be omitted');
    else if (!tierSet.includes(code)) {
      problems.push(`i18n.omit: "${code}" is Tier ${String(getLanguage(code)?.tier)}, outside the product's maxTier ${maxTier}`);
    }
  }

  let indexTier: Tier = 3;
  if (raw['index'] !== undefined) {
    if (!isRecord(raw['index'])) problems.push('i18n.index: must be an object');
    else {
      unknownKeys('i18n.index', raw['index'], INDEX_KEYS, problems);
      indexTier = tier('i18n.index.maxTier', raw['index']['maxTier'], problems) ?? 3;
    }
  }

  if (raw['keep'] !== undefined) {
    const keep = raw['keep'];
    if (!Array.isArray(keep) || keep.some((term) => typeof term !== 'string' || term.trim() === '')) {
      problems.push('i18n.keep: must be a list of non-empty terms');
    }
  }

  const omitted = new Set(omit);
  const product = tierSet.filter((code) => !omitted.has(code));
  const productSet = new Set(product);
  const pseudo = mode === 'production' ? [] : PSEUDO_LOCALES.map((entry) => entry.code);
  const indexed = (shipped: readonly string[]): string[] =>
    shipped.filter((code) => (getLanguage(code)?.tier ?? 3) <= indexTier);

  const components: Record<string, ComponentSets> = {};
  const listed: unknown = spec.components ?? [];
  if (!Array.isArray(listed)) problems.push('components: must be a list of components');
  for (const [index, component] of (Array.isArray(listed) ? (listed as unknown[]) : []).entries()) {
    if (!isRecord(component)) {
      problems.push(`components.#${index}: must be an object`);
      continue;
    }
    const name = typeof component['name'] === 'string' ? component['name'] : `#${index}`;
    const i18n = component['i18n'];
    const where = `components.${name}.i18n`;
    if (name in components) problems.push(`components.${name}: duplicate component name`);
    let shipped = product;
    if (component['type'] === 'worker') {
      // A worker opts in to i18n with `"i18n": true` and ships the product set either way; i18n-cli skips one without it.
      if (i18n !== undefined && i18n !== true) {
        problems.push(
          `${where}: a worker takes only "i18n": true, which opts it in to i18n; it always gets the product set; write true, or remove the key for a worker without i18n`,
        );
      }
    } else if (i18n !== undefined) {
      if (!isRecord(i18n)) {
        problems.push(`${where}: must be an object`);
      } else {
        unknownKeys(where, i18n, COMPONENT_KEYS, problems);
        const componentTier =
          i18n['maxTier'] === undefined ? maxTier : (tier(`${where}.maxTier`, i18n['maxTier'], problems) ?? maxTier);
        if (componentTier > maxTier) {
          problems.push(`${where}.maxTier: ${componentTier} is above the product's ${maxTier}; a component only narrows`);
        }
        const add = i18n['add'] === undefined ? [] : codes(`${where}.add`, i18n['add'], problems);
        for (const code of add) {
          const problem = registryProblem(`${where}.add`, code);
          if (problem !== undefined) problems.push(problem);
          else if (!productSet.has(code)) problems.push(`${where}.add: "${code}" is not in the product set`);
        }
        const added = new Set(add);
        shipped = product.filter((code) => (getLanguage(code)?.tier ?? 3) <= componentTier || added.has(code));
      }
    }
    components[name] = { shipped: [...shipped, ...pseudo], indexed: indexed(shipped), product };
  }

  if (problems.length > 0) throw new I18nSpecError(problems);
  return { product, components };
}
