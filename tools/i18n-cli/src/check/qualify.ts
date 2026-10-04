/**
 * The qualification threshold (design; decisions.md PD-15), shared by `check` and Phase 9's `translate`: at least 5
 * failing keys and (at least 5% language-ID failures or at least 10% disputed), or a `cannot` verdict.
 */
import type { LanguageRecord } from '../lock/format.js';

/** Why the language is over the threshold, naming the row that produced the deciding signal; undefined when not. */
export function overThreshold(record: LanguageRecord): string | undefined {
  const { verdict, lid, disputed, keys, failing } = record;
  if (verdict?.value === 'cannot') {
    return `a "cannot" verdict from ${verdict.row} (${verdict.provider} ${verdict.model})${verdict.reason === undefined ? '' : `: ${verdict.reason}`}`;
  }
  if (failing < 5 || keys === 0) return undefined;
  const reasons: string[] = [];
  if (lid !== undefined && lid.failed / keys >= 0.05) {
    reasons.push(`${lid.failed} of ${keys} keys fail language-ID on ${lid.row} (${lid.provider} ${lid.model})`);
  }
  if (disputed !== undefined && disputed.count / keys >= 0.1) {
    reasons.push(`${disputed.count} of ${keys} keys disputed on ${disputed.row} (${disputed.provider} ${disputed.model})`);
  }
  return reasons.length === 0 ? undefined : `${failing} failing keys: ${reasons.join('; ')}`;
}
