/**
 * The qualification threshold (design; decisions.md PD-15), shared by `check` and Phase 9's `translate`: at least 5
 * failing keys and (at least 5% language-ID failures or at least 10% disputed), or a `cannot` verdict.
 */
import { translateWithGoAhead } from '../command.js';
import type { LanguageRecord } from '../lock/format.js';

/** Whether the share of disputed keys alone is at the threshold's 10%. */
const disputedOver = ({ disputed, keys }: LanguageRecord): boolean => disputed !== undefined && keys > 0 && disputed.count / keys >= 0.1;

/** Whether the share of keys failing language-ID alone is at the threshold's 5%. */
const lidOver = ({ lid, keys }: LanguageRecord): boolean => lid !== undefined && keys > 0 && lid.failed / keys >= 0.05;

/**
 * A reading as a closed sentence. It keeps a sentence end of its own (`.`, `!`, `?`, `…`, `。`, `！`, `？`, with any
 * quote or bracket after it); otherwise the trailing marks that end no sentence (`:`, `;`, `,`, a dash) are dropped
 * and it takes a full stop. A "cannot" reading ends with the model's reason, which may end either way.
 */
export function closed(reading: string): string {
  const text = reading.trim();
  if (/[.!?…。！？]["'”’»)\]]*$/u.test(text)) return text;
  return `${text.replace(/[\s:;,\-–—]+$/u, '')}.`;
}

/** The other way out of a "cannot" verdict, for the language(s) `tags` and their pronoun (`it`, `each`). */
export const wholeRun = (tags: string, pronoun: string): string =>
  `reword the English ${pronoun} could not translate and run ${translateWithGoAhead(`--redo ${tags}`)}`;

/**
 * What takes `tag` back under the threshold. A routine run leaves disputed keys: `translate --retry-disputed` plans
 * them again, and skips a language whose verdict is "cannot". Keys failing language-ID are not translated again for
 * that failure: a run translates one when it names it (`translate --keys`) or the key is work for another reason,
 * such as an edit to its English. A failure goes only when a passage holding the new value is labelled as the
 * language, the new value has no literal text to read, or language-ID does not label the language; for that share the
 * product omits the language. With both shares over, a retry that passes every disputed key can leave the language-ID
 * share over, and the fix says so. A "cannot" verdict goes only with a run that translates every key of the language
 * (`translate --redo <tag>`): a run of part of it never raises the verdict.
 */
export function remedy(tag: string, record: LanguageRecord): string {
  const omit = `omit ${tag} in .gco.spec.json.`;
  if (record.verdict?.value === 'cannot') return `omit ${tag} in .gco.spec.json, or ${wholeRun(tag, 'it')}.`;
  if (record.failing < 5 || !disputedOver(record)) return omit;
  const retry = `translate its disputed keys again (${translateWithGoAhead(`--only ${tag} --retry-disputed`)})`;
  return lidOver(record) ? `${retry}; the keys that fail language-ID only are not translated again by it and can keep it over, and then ${omit}` : `${retry}, or ${omit}`;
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
  if (lid !== undefined && lidOver(record)) {
    reasons.push(`${lid.failed} of ${keys} keys fail language-ID on ${lid.row} (${lid.provider} ${lid.model})`);
  }
  if (disputedOver(record)) {
    reasons.push(`${disputed?.count} of ${keys} keys disputed on ${disputed?.row} (${disputed?.provider} ${disputed?.model})`);
  }
  return reasons.length === 0 ? undefined : `${failing} failing keys: ${reasons.join('; ')}`;
}
