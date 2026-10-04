/**
 * Batching (decisions.md PD-17): one call per language when its estimated output fits the budget; otherwise split
 * along feature namespaces (the key up to its first dot), never splitting a feature unless it alone is over the
 * budget, when it is split by key order. Each call carries its features' whole English as context (brief.ts).
 */
import { getLanguage } from '@galanov-and-co/i18n/registry';

import type { Unit } from './plan.js';

/** The default output budget of one call, in tokens. */
export const OUTPUT_BUDGET = 8000;

/**
 * Output tokens per UTF-8 byte of English, thinking included, by script: results.md "Model spend", step 3.1's sample
 * of 3,718 bytes (fr 2,022 and gn 2,310 tokens for Latin, ru 1,878, ar 2,202, ja 1,865). A script nothing has
 * measured is priced at three times Latin, the plan's assumption for `hi` (phase-12-drill.md "Pricing").
 */
const RATIOS: Readonly<Record<string, number>> = { Latn: 0.62, Cyrl: 0.51, Arab: 0.6, Jpan: 0.51 };
const UNMEASURED = 1.86;

export const outputRatio = (tag: string): number => RATIOS[getLanguage(tag)?.script ?? 'Latn'] ?? UNMEASURED;

/** A unit's estimated output tokens in a language of `ratio`. */
export const estimate = (english: string, ratio: number): number => Math.ceil(Buffer.byteLength(english, 'utf8') * ratio);

export const featureOf = (key: string): string => key.split('.')[0] as string;

export interface Batch {
  /** The model units the call translates. */
  readonly units: readonly Unit[];
  /** The features the units belong to, whose other English keys the brief gives as context. */
  readonly features: readonly string[];
}

export interface BatchOptions {
  readonly ratio: number;
  readonly budget?: number;
}

const cost = (units: readonly Unit[], ratio: number): number => units.reduce((sum, u) => sum + estimate(u.english.message, ratio), 0);

/** Units into calls within the budget, features kept whole where they fit. */
export function batches(units: readonly Unit[], options: BatchOptions): Batch[] {
  const budget = options.budget ?? OUTPUT_BUDGET;
  const groups = new Map<string, Unit[]>();
  for (const unit of units) {
    const feature = featureOf(unit.key);
    groups.set(feature, [...(groups.get(feature) ?? []), unit]);
  }
  const out: Batch[] = [];
  let current: Unit[] = [];
  const flush = (): void => {
    if (current.length > 0) out.push({ units: current, features: [...new Set(current.map((u) => featureOf(u.key)))] });
    current = [];
  };
  for (const [feature, group] of groups) {
    const size = cost(group, options.ratio);
    if (size > budget) {
      flush();
      let chunk: Unit[] = [];
      for (const unit of group) {
        if (chunk.length > 0 && cost([...chunk, unit], options.ratio) > budget) {
          out.push({ units: chunk, features: [feature] });
          chunk = [];
        }
        chunk.push(unit);
      }
      out.push({ units: chunk, features: [feature] });
    } else {
      if (cost(current, options.ratio) + size > budget) flush();
      current.push(...group);
    }
  }
  flush();
  return out;
}
