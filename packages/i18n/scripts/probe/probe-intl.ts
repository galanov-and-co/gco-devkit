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

/**
 * Every set carries `host`: all the set printed, its judged output and the samples below, as one string. Two runs
 * of one engine build under two default locales print the same `host` exactly where the set does not follow the
 * default (decisions.md PD-141). The samples are compared between the two runs only, never with CLDR: a currency,
 * a percent, a compact and a unit number, a short date and time and a long time-zone name, a past relative day, a
 * disjunction and a unit list, ordinal categories. The Hermes columns come from Phase 3's raw output, which this
 * probe did not print and which has no `host`: the README's "Re-probing the engines" says what they hold.
 */
export interface RawLanguage {
  readonly plural: { readonly claimed: boolean; readonly categories: readonly string[]; readonly select: readonly string[]; readonly host?: string };
  readonly number: { readonly claimed: boolean; readonly out: string; readonly host?: string };
  readonly date: { readonly claimed: boolean; readonly out: string; readonly host?: string };
  readonly relativeTime: { readonly claimed: boolean; readonly out: string; readonly short: string; readonly narrow: string; readonly host?: string };
  readonly list: { readonly claimed: boolean; readonly out: readonly [string, string]; readonly host?: string };
  /**
   * `rootOrder` is the order of `en`, which has no tailoring, so it is root's. `und` is no reference: an engine
   * resolves it to its default locale, whose tailoring follows the host.
   */
  readonly collator: { readonly claimed: boolean; readonly strings: number; readonly order: string; readonly rootOrder: string; readonly host?: string };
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
  // One sample each: an engine without the option prints "(threw)", the same under every default.
  function sample(make: () => string): string {
    try {
      return make();
    } catch (e) {
      return '(threw)';
    }
  }
  var SEP = '\u0001';
  var d = new Date(Date.UTC(2026, 0, 15, 12));
  var out: Record<string, RawLanguage> = {};
  codes.forEach(function (c) {
    var input = inputs[c] as ProbeInput;
    var pr = new Intl.PluralRules(c);
    var lf = new Intl.ListFormat(c);
    var set = sortSet(input.collation);
    var categories = pr.resolvedOptions().pluralCategories.slice().sort();
    var select = input.pluralSamples.map(function (n) {
      return pr.select(n);
    });
    var number = new Intl.NumberFormat(c).format(1234567.891);
    var date = new Intl.DateTimeFormat(c, { dateStyle: 'long', timeZone: 'UTC', calendar: 'gregory' }).format(d);
    var relative = [
      new Intl.RelativeTimeFormat(c).format(3, 'day'),
      new Intl.RelativeTimeFormat(c, { style: 'short' }).format(3, 'day'),
      new Intl.RelativeTimeFormat(c, { style: 'narrow' }).format(3, 'day'),
    ];
    var list: [string, string] = [lf.format(['A', 'B']), lf.format(['A', 'B', 'C'])];
    var collation = order(c, set);
    out[c] = {
      plural: {
        claimed: claimed(Intl.PluralRules, c),
        categories: categories,
        select: select,
        host: [
          categories.join(' '),
          select.join(' '),
          sample(function () {
            var ordinal = new Intl.PluralRules(c, { type: 'ordinal' });
            return [1, 2, 3, 4, 11, 21].map(function (n) {
              return ordinal.select(n);
            }).join(' ');
          }),
        ].join(SEP),
      },
      number: {
        claimed: claimed(Intl.NumberFormat, c),
        out: number,
        host: [
          number,
          sample(function () {
            return new Intl.NumberFormat(c, { style: 'currency', currency: 'USD' }).format(1234.5);
          }),
          sample(function () {
            return new Intl.NumberFormat(c, { style: 'currency', currency: 'EUR' }).format(1234.5);
          }),
          sample(function () {
            return new Intl.NumberFormat(c, { style: 'percent' }).format(0.256);
          }),
          sample(function () {
            return new Intl.NumberFormat(c, { notation: 'compact' }).format(1234567);
          }),
          sample(function () {
            return new Intl.NumberFormat(c, { style: 'unit', unit: 'kilometer' }).format(12);
          }),
        ].join(SEP),
      },
      date: {
        claimed: claimed(Intl.DateTimeFormat, c),
        out: date,
        host: [
          date,
          sample(function () {
            return new Intl.DateTimeFormat(c, { dateStyle: 'short', timeStyle: 'short', timeZone: 'UTC', calendar: 'gregory' }).format(d);
          }),
          sample(function () {
            return new Intl.DateTimeFormat(c, { weekday: 'long', timeZone: 'UTC', timeZoneName: 'long', calendar: 'gregory' }).format(d);
          }),
        ].join(SEP),
      },
      relativeTime: {
        claimed: claimed(Intl.RelativeTimeFormat, c),
        out: relative[0] as string,
        short: relative[1] as string,
        narrow: relative[2] as string,
        host: relative
          .concat([
            sample(function () {
              return new Intl.RelativeTimeFormat(c, { numeric: 'auto' }).format(-1, 'day');
            }),
          ])
          .join(SEP),
      },
      list: {
        claimed: claimed(Intl.ListFormat, c),
        out: list,
        host: list
          .concat([
            sample(function () {
              return new Intl.ListFormat(c, { type: 'disjunction' }).format(['A', 'B', 'C']);
            }),
            sample(function () {
              return new Intl.ListFormat(c, { type: 'unit', style: 'narrow' }).format(['A', 'B', 'C']);
            }),
          ])
          .join(SEP),
      },
      collator: { claimed: claimed(Intl.Collator, c), strings: set.length, order: collation, rootOrder: order('en', set), host: collation },
    };
  });
  return {
    registryCodes: codes.length,
    defaultLocale: new Intl.DateTimeFormat().resolvedOptions().locale,
    languages: out,
  };
}
