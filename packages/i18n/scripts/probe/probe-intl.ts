/**
 * The in-engine half of the capability probe.
 *
 * `probeIntl` runs unchanged in every engine (Node, workerd, the browsers,
 * Hermes): the harness sends it as source text (`probeIntl.toString()`), so it
 * closes over nothing, uses ES5 syntax inside, and returns raw output only.
 * Judging happens afterwards in Node (`judge.ts`), so every engine is judged by
 * the same code. The output is deterministic, so two runs on one engine build
 * are byte-identical.
 *
 * Ported from the Phase 3 S4 probe (`spike/probe/probe-intl.mjs` at cdb54211),
 * with the display-names set dropped: the registry records six sets.
 */

/** What the harness hands the probe per registry code. */
export interface ProbeInput {
  readonly collation: {
    readonly letters: readonly string[];
    readonly exemplars: readonly string[];
    readonly followers: readonly string[];
  };
  readonly pluralSamples: readonly number[];
}

export interface RawLanguage {
  readonly plural: { readonly claimed: boolean; readonly categories: readonly string[]; readonly select: readonly string[] };
  readonly number: { readonly claimed: boolean; readonly out: string };
  readonly date: { readonly claimed: boolean; readonly out: string };
  readonly relativeTime: { readonly claimed: boolean; readonly out: string; readonly short: string; readonly narrow: string };
  readonly list: { readonly claimed: boolean; readonly out: readonly [string, string] };
  /**
   * `rootOrder` is the order of `en`, which has no tailoring, so it is root's. `und` is no reference: an engine
   * resolves it to its default locale, whose tailoring follows the host.
   */
  readonly collator: { readonly claimed: boolean; readonly strings: number; readonly order: string; readonly rootOrder: string };
}

export interface RawProbe {
  readonly registryCodes: number;
  /** The engine's default locale during the run: what it formats a language it does not claim with. */
  readonly defaultLocale: string;
  readonly languages: Readonly<Record<string, RawLanguage>>;
}

export function probeIntl(codes: readonly string[], inputs: Readonly<Record<string, ProbeInput>>): RawProbe {
  function claimed(C: { supportedLocalesOf(locales: string[], options?: { localeMatcher: 'lookup' }): string[] }, c: string): boolean {
    try {
      return C.supportedLocalesOf([c], { localeMatcher: 'lookup' }).length > 0;
    } catch (e) {
      return false;
    }
  }
  function hash(s: string): string {
    var h = 5381;
    for (var i = 0; i < s.length; i++) h = ((h * 33) ^ s.charCodeAt(i)) >>> 0;
    return h.toString(16);
  }
  function order(c: string, chars: string[]): string {
    var coll = new Intl.Collator(c);
    return hash(chars.slice().sort(coll.compare).join('\u0001'));
  }
  // The collation sort set: every letter alone (the exemplars plus the cross-script letters), and the exemplars
  // followed by exemplars, so a contraction or a letter tailored as a new primary shows.
  function sortSet(input: ProbeInput['collation']): string[] {
    var out = input.letters.slice();
    var seen: Record<string, boolean> = {};
    out.forEach(function (x) {
      seen[x] = true;
    });
    input.exemplars.forEach(function (a) {
      input.followers.forEach(function (b) {
        var ab = a + b;
        if (!seen[ab]) {
          seen[ab] = true;
          out.push(ab);
        }
      });
    });
    return out;
  }
  var d = new Date(Date.UTC(2026, 0, 15, 12));
  var out: Record<string, RawLanguage> = {};
  codes.forEach(function (c) {
    var input = inputs[c] as ProbeInput;
    var pr = new Intl.PluralRules(c);
    var lf = new Intl.ListFormat(c);
    var set = sortSet(input.collation);
    out[c] = {
      plural: {
        claimed: claimed(Intl.PluralRules, c),
        categories: pr.resolvedOptions().pluralCategories.slice().sort(),
        select: input.pluralSamples.map(function (n) {
          return pr.select(n);
        }),
      },
      number: { claimed: claimed(Intl.NumberFormat, c), out: new Intl.NumberFormat(c).format(1234567.891) },
      date: {
        claimed: claimed(Intl.DateTimeFormat, c),
        out: new Intl.DateTimeFormat(c, { dateStyle: 'long', timeZone: 'UTC', calendar: 'gregory' }).format(d),
      },
      relativeTime: {
        claimed: claimed(Intl.RelativeTimeFormat, c),
        out: new Intl.RelativeTimeFormat(c).format(3, 'day'),
        short: new Intl.RelativeTimeFormat(c, { style: 'short' }).format(3, 'day'),
        narrow: new Intl.RelativeTimeFormat(c, { style: 'narrow' }).format(3, 'day'),
      },
      list: { claimed: claimed(Intl.ListFormat, c), out: [lf.format(['A', 'B']), lf.format(['A', 'B', 'C'])] },
      collator: { claimed: claimed(Intl.Collator, c), strings: set.length, order: order(c, set), rootOrder: order('en', set) },
    };
  });
  return {
    registryCodes: codes.length,
    defaultLocale: new Intl.DateTimeFormat().resolvedOptions().locale,
    languages: out,
  };
}
