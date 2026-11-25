/**
 * The validators a translation passes before it is written, the same `check` runs, so
 * both refuse the same values: the compiler's placeholder, tag, ICU and plural checks, `maxLength`, the
 * registry script, identical-to-English and every `keep` term kept.
 */
import { compileTranslation } from '@galanov-and-co/i18n/build';
import type { CompiledSource, SourceCatalog } from '@galanov-and-co/i18n/build';

import { codePoints, hasLetters, identicalAllowed, scriptProblem, textOf } from '../check/validate.js';

export interface ValidationContext {
  readonly key: string;
  readonly tag: string;
  readonly english: SourceCatalog[string];
  readonly source: CompiledSource;
  readonly keep: readonly string[];
  /** A `manual` reference may equal English; a model value may not, unless the key sets `identicalAllowed`. */
  readonly manual?: boolean;
}

/** Every problem of `message` as `key`'s translation into `tag`; empty when it may be written. */
export function validate(message: string, context: ValidationContext): string[] {
  const { key, tag, english, source, keep } = context;
  if (message.trim() === '') return ['empty'];
  const compiled = compileTranslation({ [key]: message }, { locale: tag, source });
  const problems = compiled.problems.filter((p) => p.key === key).map((p) => p.problem);
  if (problems.length > 0) return problems;
  const text = textOf(compiled.catalog[key]);
  const limit = english['maxLength'];
  if (typeof limit === 'number' && codePoints(text) > limit) problems.push(`${codePoints(text)} code points, over maxLength ${limit}`);
  const script = scriptProblem(text, tag, keep);
  if (script !== undefined) problems.push(script);
  if (message === english.message && context.manual !== true && !identicalAllowed(english) && hasLetters(text)) problems.push('identical to the English');
  for (const term of keep) {
    if (english.message.includes(term) && !message.includes(term)) problems.push(`drops the keep term "${term}"`);
  }
  return problems;
}
