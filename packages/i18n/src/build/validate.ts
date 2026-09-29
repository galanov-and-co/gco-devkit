/**
 * Checks on one compiled message, shared by the compiler and the tool: what the
 * runtime cannot format, and what a translation must keep from English.
 */
import { hasOtherOnlyPlurals } from '../registry/format-locale.js';
import type { ArgumentKind, MessageShape } from '../shared/format.js';

/** The TypeScript types a value of each kind may take; an argument's type is the intersection over its kinds. */
const KIND_TYPES: Readonly<Record<ArgumentKind, readonly string[]>> = {
  argument: ['string', 'number'],
  select: ['string'],
  plural: ['number'],
  selectordinal: ['number'],
  number: ['number'],
  date: ['Date', 'number'],
  time: ['Date', 'number'],
};

/** The types an argument used under `kinds` accepts; empty when no value satisfies every kind. */
export function argumentTypes(kinds: ReadonlySet<ArgumentKind>): string[] {
  return ['Date', 'string', 'number'].filter((type) => [...kinds].every((kind) => KIND_TYPES[kind].includes(type)));
}

/** Problems with a message on its own: names shared by an argument and a tag, and kinds no value satisfies. */
export function shapeProblems(shape: MessageShape): string[] {
  const problems: string[] = [];
  for (const [name, kinds] of shape.args) {
    if (shape.tags.has(name)) problems.push(`argument {${name}} and tag <${name}> share a name; rename one`);
    if (argumentTypes(kinds).length === 0) {
      problems.push(`argument {${name}} is used as ${[...kinds].join(' and ')}, which no value satisfies`);
    }
  }
  return problems;
}

const sameSet = <V>(a: ReadonlySet<V>, b: ReadonlySet<V>): boolean => a.size === b.size && [...a].every((v) => b.has(v));

/** Problems with a translation's shape against English's: the same arguments of the same kinds, the same tags. */
export function translationProblems(shape: MessageShape, english: MessageShape): string[] {
  const problems: string[] = [];
  const names = new Set([...shape.args.keys(), ...english.args.keys()]);
  for (const name of names) {
    const kinds = shape.args.get(name);
    const expected = english.args.get(name);
    if (kinds === undefined) problems.push(`argument {${name}} of English is missing`);
    else if (expected === undefined) problems.push(`argument {${name}} is not in English`);
    else if (!sameSet(kinds, expected)) {
      problems.push(`argument {${name}} is ${[...kinds].join(', ')}; English has ${[...expected].join(', ')}`);
    }
  }
  if (!sameSet(shape.tags, english.tags)) {
    problems.push(`tags <${[...shape.tags].join('>, <')}> differ from English's <${[...english.tags].join('>, <')}>`);
  }
  return problems;
}

/**
 * The plural categories `locale` selects for `type`: `other` alone for a language the registry marks
 * `plurals: other`; otherwise this runtime's `Intl.PluralRules`, or `undefined` where it has no rules for the
 * language, which leaves the check to the engines.
 */
function pluralCategories(locale: string, type: Intl.PluralRuleType): readonly string[] | undefined {
  if (hasOtherOnlyPlurals(locale)) return ['other'];
  if (Intl.PluralRules.supportedLocalesOf([locale]).length === 0) return undefined;
  return new Intl.PluralRules(locale, { type }).resolvedOptions().pluralCategories;
}

/**
 * Problems with each plural's and selectordinal's variants: a category the language never selects, and, for a
 * `plurals: other` language, any variant but `other` (an exact `=N` included).
 */
export function pluralProblems(shape: MessageShape, locale: string): string[] {
  const problems: string[] = [];
  const otherOnly = hasOtherOnlyPlurals(locale);
  for (const branch of shape.branches) {
    if (branch.kind === 'select') continue;
    const categories = pluralCategories(locale, branch.kind === 'plural' ? 'cardinal' : 'ordinal');
    for (const key of branch.keys) {
      if (otherOnly && key !== 'other') {
        problems.push(`${branch.kind} {${branch.name}} has "${key}"; ${locale} is plurals: other and takes only "other"`);
      } else if (!key.startsWith('=') && categories !== undefined && !categories.includes(key)) {
        problems.push(`${branch.kind} {${branch.name}} has "${key}", which ${locale} never selects (${categories.join(', ')})`);
      }
    }
  }
  return problems;
}
