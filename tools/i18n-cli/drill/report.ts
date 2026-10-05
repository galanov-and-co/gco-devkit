/**
 * Step 8's report (phase-12-drill.md step 8, Design "Signals and proposal", "D14 sample and retry"): each language's
 * signals after the option-C retry with the row behind each, the language-ID rate in passages beside its native
 * baseline (decisions.md PD-125), the Tier 0–1 drift measurement, the threshold distribution, the both-row
 * comparison and the exclusion proposal. Nothing here calls a model.
 *
 * The proposal rule (the threshold, `check/qualify.ts`, as PD-125 amends its language-ID limb):
 * - a `cannot` verdict proposes the language;
 * - otherwise it takes at least 5 failing keys (the lock's count) and either at least 10% of keys disputed, or the
 *   language-ID limb on Tiers 2–3: a passage failure rate of at least 5% where the native baseline is under 5%, and
 *   a Wilson 95% lower bound above the baseline where the baseline is at or above it;
 * - a language with no native text in its own variety, or with no native baseline, is never proposed on language-ID
 *   alone: the limb is reported as a note.
 */
import type { LanguageRecord, Lock } from '../src/lock/format.js';
import type { LidRow } from './lid-rates.js';

/** The language-ID limb's rate. */
export const LID_LIMB = 0.05;
/** The dispute limb's rate. */
export const DISPUTE_LIMB = 0.1;
/** The failing keys the threshold needs beside a rate. */
export const FAILING_KEYS = 5;

export interface Baseline {
  /** 1 − the accepted labels' cover on native text; null where there is no native text. */
  readonly baseline: number | null;
  /** The native text was in the language's own variety (PD-125 item 3). */
  readonly ownVariety: boolean;
}

export interface Judgement {
  readonly proposed: boolean;
  /** Each limb over the threshold, naming the row behind it. */
  readonly reasons: readonly string[];
  /** A language-ID limb over the threshold that cannot propose the language alone. */
  readonly notes: readonly string[];
}

const pct = (x: number): string => `${(100 * x).toFixed(1)}%`;
const cell = (c: { row: string; provider: string; model: string }): string => `${c.row} (${c.provider} ${c.model})`;

/** Whether `record` is over the threshold, with the language-ID limb read in passages against the baseline. */
export function judge(record: LanguageRecord, tier: number, lid: LidRow | undefined, base: Baseline | undefined): Judgement {
  const { verdict, disputed, keys, failing } = record;
  if (verdict?.value === 'cannot') return { proposed: true, reasons: [`a "cannot" verdict from ${cell(verdict)}`], notes: [] };
  if (failing < FAILING_KEYS || keys === 0) return { proposed: false, reasons: [], notes: [] };
  const reasons: string[] = [];
  const notes: string[] = [];
  if (disputed !== undefined && disputed.count / keys >= DISPUTE_LIMB) reasons.push(`${disputed.count} of ${keys} keys disputed on ${cell(disputed)}`);
  if (tier >= 2 && lid !== undefined && lid.counted && lid.rate !== null && lid.lower !== null) {
    // No baseline reads as none, not as 0: the limb is then judged at its 5% floor and can only be a note.
    const b = base?.baseline ?? null;
    const over = b === null || b < LID_LIMB ? lid.rate >= LID_LIMB : lid.lower > b;
    if (over) {
      const row = record.lid === undefined ? '' : ` on ${cell(record.lid)}`;
      const text = `${lid.failed} of ${lid.passages} passages fail language-ID${row} (${pct(lid.rate)}, Wilson lower ${pct(lid.lower)}; native baseline ${b === null ? 'none' : pct(b)})`;
      if (base?.ownVariety === false) notes.push(`${text}: no native text in its own variety, so not proposed on language-ID alone`);
      else if (b === null) notes.push(`${text}: no native baseline, so not proposed on language-ID alone`);
      else reasons.push(text);
    }
  }
  return { proposed: reasons.length > 0, reasons, notes };
}

export interface SignalRow {
  readonly tag: string;
  readonly tier: number;
  readonly keys: number;
  readonly failing: number;
  readonly disputed: number;
  readonly disputeRate: number;
  readonly disputedRow: string | null;
  readonly verdict: string | null;
  readonly verdictRow: string | null;
  readonly lid: LidRow | null;
  readonly lidRow: string | null;
  readonly baseline: number | null;
  readonly ownVariety: boolean;
  /** The lock's key-level threshold, as `check` reads it today. */
  readonly keyLevel: string | null;
  readonly judgement: Judgement;
}

/** Every drill language's signals and judgement, in the order `languages` gives (`languages.yaml`). */
export function signals(
  languages: readonly { readonly tag: string; readonly tier: number; readonly lock: Lock }[],
  lid: readonly LidRow[],
  baselines: Readonly<Record<string, Baseline>>,
  overThreshold: (r: LanguageRecord) => string | undefined,
): SignalRow[] {
  const lidBy = new Map(lid.map((r) => [r.tag, r]));
  return languages.map(({ tag, tier, lock }) => {
    const record = lock.languages[tag] ?? { keys: 0, failing: 0 };
    const row = lidBy.get(tag);
    const base = baselines[tag];
    return {
      tag,
      tier,
      keys: record.keys,
      failing: record.failing,
      disputed: record.disputed?.count ?? 0,
      disputeRate: record.keys === 0 ? 0 : (record.disputed?.count ?? 0) / record.keys,
      disputedRow: record.disputed === undefined ? null : cell(record.disputed),
      verdict: record.verdict?.value ?? null,
      verdictRow: record.verdict === undefined ? null : cell(record.verdict),
      lid: row ?? null,
      lidRow: record.lid === undefined ? null : cell(record.lid),
      baseline: base?.baseline ?? null,
      ownVariety: base?.ownVariety ?? true,
      keyLevel: overThreshold(record) ?? null,
      judgement: judge(record, tier, row, base),
    };
  });
}

/** How many languages each candidate threshold would propose, for the owner to set it (Design "Signals and proposal"). */
export function distribution(rows: readonly SignalRow[]): {
  readonly disputeRates: readonly number[];
  readonly lidRates: readonly number[];
  readonly at: readonly { readonly dispute: number; readonly lid: number; readonly proposed: number }[];
} {
  const at = [0.05, 0.1, 0.15, 0.2].flatMap((dispute) =>
    [0.05, 0.1, 0.15].map((lid) => ({
      dispute,
      lid,
      proposed: rows.filter((r) => r.verdict === 'cannot' || (r.failing >= FAILING_KEYS && (r.disputeRate >= dispute || (r.tier >= 2 && r.lid?.counted === true && (r.lid.rate ?? 0) >= lid)))).length,
    })),
  );
  return {
    disputeRates: rows.map((r) => r.disputeRate).sort((a, b) => a - b),
    lidRates: rows.flatMap((r) => (r.tier >= 2 && r.lid?.counted === true && r.lid.rate !== null ? [r.lid.rate] : [])).sort((a, b) => a - b),
    at,
  };
}

/** A runner event, as `drill/run.ts` logs it. */
export interface RunEvent {
  readonly t: string;
  readonly event: string;
  readonly language?: string;
  readonly [field: string]: unknown;
}

/**
 * Each language's wall time from a shard's events: from its first reserved call to the next language's first call,
 * or the shard's exit. A shard runs its languages one at a time, so the spans do not overlap.
 */
export function wallSeconds(events: readonly RunEvent[]): Record<string, number> {
  const firsts: { tag: string; at: number }[] = [];
  for (const e of events) if (e.event === 'reserve' && e.language !== undefined && !firsts.some((f) => f.tag === e.language)) firsts.push({ tag: e.language, at: Date.parse(e.t) });
  const exit = events.find((e) => e.event === 'exit');
  const end = exit === undefined ? Number.NaN : Date.parse(exit.t);
  return Object.fromEntries(firsts.map((f, i) => [f.tag, ((firsts[i + 1]?.at ?? end) - f.at) / 1000]));
}

/** A language's calls and output tokens on one row, from a lock's ledger log for one go-ahead. */
export function spendBy(lock: Lock, goAhead: string): Record<string, Record<string, { calls: number; outputTokens: number; inputTokens: number }>> {
  const log = (lock.ledger[goAhead]?.['log'] ?? []) as readonly { language: string; row: string; outputTokens: number; inputTokens?: number }[];
  const out: Record<string, Record<string, { calls: number; outputTokens: number; inputTokens: number }>> = {};
  for (const c of log) {
    const row = ((out[c.language] ??= {})[c.row] ??= { calls: 0, outputTokens: 0, inputTokens: 0 });
    row.calls += 1;
    row.outputTokens += c.outputTokens;
    row.inputTokens += c.inputTokens ?? 0;
  }
  return out;
}

export interface BothRowSide {
  readonly disputed: number;
  readonly corrected: number;
  readonly lidFailedPassages: number | null;
  readonly lidPassages: number | null;
  readonly verdict: string | null;
  readonly calls: number;
  readonly outputTokens: number;
  readonly seconds: number | null;
}

/**
 * One side of the both-row comparison over `units`: the review results the lock holds for them, the language's
 * verdict, its passage language-ID and its spend and wall time. The default side's spend and time cover the full
 * drill's whole sample, so the comparison reads them per English byte (`bytes`).
 */
export function side(
  lock: Lock,
  tag: string,
  units: readonly string[],
  extra: { readonly lid?: LidRow; readonly spend?: { calls: number; outputTokens: number }; readonly seconds?: number },
): BothRowSide {
  const entries = lock.entries[tag] ?? {};
  const results = units.map((k) => entries[k]?.review?.result);
  return {
    disputed: results.filter((r) => r === 'disputed').length,
    corrected: results.filter((r) => r === 'corrected').length,
    lidFailedPassages: extra.lid?.failed ?? null,
    lidPassages: extra.lid?.passages ?? null,
    verdict: lock.languages[tag]?.verdict?.value ?? null,
    calls: extra.spend?.calls ?? 0,
    outputTokens: extra.spend?.outputTokens ?? 0,
    seconds: extra.seconds ?? null,
  };
}

/** The native baselines from step 3's labels file (`step-3-pd125/labels.json`); `others` have no own-variety text. */
export function baselinesOf(labels: { readonly rows: readonly { readonly code: string; readonly decision?: { readonly acceptedCover?: number; readonly lid?: string } }[] }, others: readonly string[]): Record<string, Baseline> {
  return Object.fromEntries(
    labels.rows.map((r) => [r.code, { baseline: r.decision?.lid === 'on' && typeof r.decision.acceptedCover === 'number' ? 1 - r.decision.acceptedCover : null, ownVariety: !others.includes(r.code) }]),
  );
}

const f3 = (x: number | null | undefined): string => (x === null || x === undefined ? '–' : pct(x));

/** The report's markdown: the proposal, the signals, the drift, the distribution and the both-row comparison. */
export function markdown(report: {
  readonly rows: readonly SignalRow[];
  readonly drift: readonly (LidRow & { readonly tier: number })[];
  readonly dist: ReturnType<typeof distribution>;
  readonly both: readonly { readonly tag: string; readonly bytes: { readonly drill: number; readonly both: number }; readonly drill: BothRowSide; readonly max: BothRowSide }[];
}): string {
  const out: string[] = [];
  const proposed = report.rows.filter((r) => r.judgement.proposed);
  out.push(`### Proposal: ${proposed.length} of ${report.rows.length} targets`, '', '| Language | Tier | Why |', '|---|---|---|');
  for (const r of proposed) out.push(`| ${r.tag} | ${r.tier} | ${r.judgement.reasons.join('; ')} |`);
  const noted = report.rows.filter((r) => r.judgement.notes.length > 0);
  if (noted.length > 0) {
    out.push('', 'Not proposed on language-ID alone (PD-125 item 3):', '');
    for (const r of noted) out.push(`- ${r.tag}: ${r.judgement.notes.join('; ')}`);
  }
  out.push('', '### Signals after the option-C retry', '', '| Language | Tier | Keys | Failing | Disputed | Disputed row | Language-ID passages | Rate (Wilson lower) | Baseline | Verdict | Verdict row | Key-level threshold |', '|---|---|---|---|---|---|---|---|---|---|---|---|');
  for (const r of report.rows) {
    const lid = r.lid === null ? '–' : `${r.lid.failed} of ${r.lid.passages}`;
    const rate = r.lid === null ? '–' : `${f3(r.lid.rate)} (${f3(r.lid.lower)})`;
    out.push(`| ${r.tag} | ${r.tier} | ${r.keys} | ${r.failing} | ${r.disputed} (${f3(r.disputeRate)}) | ${r.disputedRow ?? '–'} | ${lid} | ${rate} | ${f3(r.baseline)}${r.ownVariety ? '' : ' (not own variety)'} | ${r.verdict ?? '–'} | ${r.verdictRow ?? '–'} | ${r.keyLevel === null ? 'under' : 'over'} |`);
  }
  out.push('', '### Tier 0–1 drift (measured, not counted)', '', '| Language | Tier | Passages | Outside the accepted labels | Labels read |', '|---|---|---|---|---|');
  for (const d of report.drift) out.push(`| ${d.tag} | ${d.tier} | ${d.passages} | ${d.failed} (${f3(d.rate)}) | ${[...new Set(d.labels.map((l) => l.label))].join(', ') || '–'} |`);
  out.push('', '### Threshold distribution', '', '| Disputed at least | Language-ID at least | Proposed |', '|---|---|---|');
  for (const a of report.dist.at) out.push(`| ${pct(a.dispute)} | ${pct(a.lid)} | ${a.proposed} |`);
  if (report.both.length > 0) {
    out.push('', '### Both rows over the 40 units', '', '| Language | Disputed (default, max) | Corrected (default, max) | Language-ID passages failed (default, max) | Verdict (default, max) | Output per English byte (default, max) | Seconds per kB (default, max) |', '|---|---|---|---|---|---|---|');
    const perByte = (s: BothRowSide, b: number): string => (b === 0 ? '–' : (s.outputTokens / b).toFixed(2));
    const perKb = (s: BothRowSide, b: number): string => (s.seconds === null || b === 0 || !Number.isFinite(s.seconds) ? '–' : ((1000 * s.seconds) / b).toFixed(1));
    const lid = (s: BothRowSide): string => (s.lidPassages === null ? '–' : `${s.lidFailedPassages} of ${s.lidPassages}`);
    for (const b of report.both) {
      out.push(`| ${b.tag} | ${b.drill.disputed}, ${b.max.disputed} | ${b.drill.corrected}, ${b.max.corrected} | ${lid(b.drill)}, ${lid(b.max)} | ${b.drill.verdict ?? '–'}, ${b.max.verdict ?? '–'} | ${perByte(b.drill, b.bytes.drill)}, ${perByte(b.max, b.bytes.both)} | ${perKb(b.drill, b.bytes.drill)}, ${perKb(b.max, b.bytes.both)} |`);
    }
  }
  return `${out.join('\n')}\n`;
}

if (import.meta.url === `file://${process.argv[1]}`) {
  const { readFileSync, writeFileSync } = await import('node:fs');
  const path = await import('node:path');
  const { parseArgs } = await import('node:util');
  const { getLanguage } = await import('@galanov-and-co/i18n/registry');
  const { overThreshold } = await import('../src/check/qualify.js');
  const { readLock } = await import('../src/lock/format.js');
  const { drillLanguages, readProduct } = await import('./evidence.js');
  const { NOT_OWN_VARIETY } = await import('./native-text.js');
  const { values } = parseArgs({
    options: {
      drill: { type: 'string' },
      'drill-go-ahead': { type: 'string' },
      lid: { type: 'string' },
      labels: { type: 'string' },
      'not-own-variety': { type: 'string', default: NOT_OWN_VARIETY.join(',') },
      both: { type: 'string' },
      'both-go-ahead': { type: 'string' },
      'both-lid': { type: 'string' },
      'both-units': { type: 'string' },
      out: { type: 'string' },
    },
  });
  const list = (v: string | undefined): string[] => (v ?? '').split(',').filter((x) => x !== '');
  const json = (f: string): unknown => JSON.parse(readFileSync(f, 'utf8'));
  if (values.drill === undefined || values.lid === undefined || values.labels === undefined || values.out === undefined) throw new Error('--drill, --lid, --labels and --out are required');
  const roots = list(values.drill);
  const products = roots.map((r) => ({ root: r, product: readProduct(r) }));
  const langs = drillLanguages(products.map((p) => p.product));
  const lidRows = (json(values.lid) as { rows: LidRow[] }).rows;
  const rows = signals(
    langs.map((l) => ({ tag: l.tag, tier: l.tier, lock: l.product.lock })),
    lidRows.filter((r) => r.counted),
    baselinesOf(json(values.labels) as never, list(values['not-own-variety'])),
    overThreshold,
  );
  const drift = lidRows.filter((r) => (getLanguage(r.tag)?.tier ?? 9) <= 1).map((r) => ({ ...r, tier: getLanguage(r.tag)?.tier as number }));
  const events = (root: string): RunEvent[] => {
    const file = `${root}.events.json`;
    try {
      return json(file) as RunEvent[];
    } catch {
      return [];
    }
  };
  const both: { tag: string; bytes: { drill: number; both: number }; drill: BothRowSide; max: BothRowSide }[] = [];
  if (values.both !== undefined && values['both-units'] !== undefined && values['drill-go-ahead'] !== undefined && values['both-go-ahead'] !== undefined) {
    const units = (json(values['both-units']) as { bothRow: { units: string[] } }).bothRow.units;
    const bothLid = new Map(values['both-lid'] === undefined ? [] : (json(values['both-lid']) as { rows: LidRow[] }).rows.map((r) => [r.tag, r]));
    const drillLid = new Map(lidRows.map((r) => [r.tag, r]));
    const bothRoots = list(values.both).map((r) => ({ root: r, lock: readLock(path.join(r, 'i18n/translate.lock')), seconds: wallSeconds(events(r)) }));
    const drillSeconds = Object.assign({}, ...roots.map((r) => wallSeconds(events(r)))) as Record<string, number>;
    for (const l of langs) {
      const b = bothRoots.find((r) => r.lock.languages[l.tag] !== undefined);
      if (b === undefined) continue;
      const enBytes = (en: Record<string, { message: string }>, keys: readonly string[]): number => keys.reduce((n, k) => n + Buffer.byteLength(en[k]?.message ?? '', 'utf8'), 0);
      const drillEn = l.product.en as unknown as Record<string, { message: string }>;
      const drillSpend = spendBy(l.product.lock, values['drill-go-ahead'])[l.tag] ?? {};
      const total = Object.values(drillSpend).reduce((s, x) => ({ calls: s.calls + x.calls, outputTokens: s.outputTokens + x.outputTokens }), { calls: 0, outputTokens: 0 });
      const plantBytes = l.product.report.filter((r) => r['type'] === 'call' && r['kind'] === 'translate' && r['language'] === l.tag).reduce((n, r) => n + (typeof r['englishBytes'] === 'number' ? r['englishBytes'] : 0), 0);
      both.push({
        tag: l.tag,
        bytes: { drill: plantBytes > 0 ? plantBytes : enBytes(drillEn, Object.keys(drillEn)), both: enBytes(drillEn, units) },
        drill: side(l.product.lock, l.tag, units, { ...(drillLid.get(l.tag) === undefined ? {} : { lid: drillLid.get(l.tag) as LidRow }), spend: total, ...(drillSeconds[l.tag] === undefined ? {} : { seconds: drillSeconds[l.tag] as number }) }),
        max: side(b.lock, l.tag, units, {
          ...(bothLid.get(l.tag) === undefined ? {} : { lid: bothLid.get(l.tag) as LidRow }),
          spend: Object.values(spendBy(b.lock, values['both-go-ahead'])[l.tag] ?? {}).reduce((s, x) => ({ calls: s.calls + x.calls, outputTokens: s.outputTokens + x.outputTokens }), { calls: 0, outputTokens: 0 }),
          ...(b.seconds[l.tag] === undefined ? {} : { seconds: b.seconds[l.tag] as number }),
        }),
      });
    }
  }
  const dist = distribution(rows);
  const report = { at: new Date().toISOString(), node: process.version, roots, rows, drift, dist, both };
  writeFileSync(`${values.out}.json`, `${JSON.stringify(report, null, 1)}\n`);
  writeFileSync(`${values.out}.md`, markdown(report));
  const proposed = rows.filter((r) => r.judgement.proposed);
  process.stdout.write(`${proposed.length} of ${rows.length} proposed (${((100 * proposed.length) / rows.length).toFixed(1)}%): ${proposed.map((r) => `${r.tag}${r.tier === 0 ? ' (Tier 0)' : ''}`).join(', ')}\n`);
  passesOut(rows, `${values.out}.passes.json`, writeFileSync);
}

/** Writes each language's pass under step 8's threshold, the bar run's `--passes`. */
function passesOut(rows: readonly SignalRow[], file: string, write: (f: string, s: string) => void): void {
  write(file, `${JSON.stringify(Object.fromEntries(rows.map((r) => [r.tag, !r.judgement.proposed])), null, 1)}\n`);
}
