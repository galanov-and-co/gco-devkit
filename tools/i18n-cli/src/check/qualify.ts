/**
 * The qualification threshold (design; decisions.md PD-15), shared by `check` and Phase 9's `translate`: at least 5
 * failing keys and (at least 5% language-ID failures or at least 10% disputed), or a `cannot` verdict.
 */
import type { LanguageRecord } from '../lock/format.js';

/** Whether the share of disputed keys alone is at the threshold's 10%. */
const disputedOver = ({ disputed, keys }: LanguageRecord): boolean => disputed !== undefined && keys > 0 && disputed.count / keys >= 0.1;

/**
 * A reading as a closed sentence: trimmed, it keeps a closing mark of its own (with a quote or bracket after it) and
 * takes a full stop when it has none. A "cannot" reading ends with the model's reason, which may be either.
 */
export function closed(reading: string): string {
  const text = reading.trim();
  return /[.!?…]["'”’»)\]]*$/u.test(text) ? text : `${text}.`;
}

/**
 * What takes `tag` back under the threshold. Disputed keys are translated again only by a run that asks
 * (`translate --retry-disputed`); nothing translates a language again after a "cannot" verdict or for keys failing
 * language-ID, so there the product omits it.
 */
export function remedy(tag: string, record: LanguageRecord): string {
  const omit = `omit ${tag} in .gco.spec.json.`;
  if (record.verdict?.value === 'cannot' || record.failing < 5 || !disputedOver(record)) return omit;
  return `translate its disputed keys again (gco-i18n translate --only ${tag} --retry-disputed), or ${omit}`;
}

/** Why the language is over the threshold, naming the row that produced the deciding signal; undefined when not. */
export function overThreshold(record: LanguageRecord): string | undefined {
  const { verdict, lid, disputed, keys, failing } = record;
  if (verdict?.value === 'cannot') {
    // The reason is a model's text: trimmed, and left out when nothing is left.
    const reason = verdict.reason?.trim() ?? '';
    return `a "cannot" verdict from ${verdict.row} (${verdict.provider} ${verdict.model})${reason === '' ? '' : `: ${reason}`}`;
  }
  if (failing < 5 || keys === 0) return undefined;
  const reasons: string[] = [];
  if (lid !== undefined && lid.failed / keys >= 0.05) {
    reasons.push(`${lid.failed} of ${keys} keys fail language-ID on ${lid.row} (${lid.provider} ${lid.model})`);
  }
  if (disputedOver(record)) {
    reasons.push(`${disputed?.count} of ${keys} keys disputed on ${disputed?.row} (${disputed?.provider} ${disputed?.model})`);
  }
  return reasons.length === 0 ? undefined : `${failing} failing keys: ${reasons.join('; ')}`;
}
