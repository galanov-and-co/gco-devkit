/**
 * What the correctness suite's runners log and assert beyond the case-by-case comparison: the skipped and loaded
 * sets, and S4's Tier 1 gap languages by name. No Node import, so workerd's runner can use it.
 */
import { TIER1_GAPS, TIER1_NUMBER_GAPS } from '../format-data/cases.ts';
import type { SkippedSet } from './plan.ts';
import type { CaseResult, CorrectnessPlan } from './suite.ts';

const MESSAGE_SETS = ['plural', 'number', 'date'] as const;

/** The skipped sets as results.md lists them: `set: code code …` per set. */
export function describeSkipped(skipped: readonly SkippedSet[]): string {
  return MESSAGE_SETS.map((set) => {
    const rows = skipped.filter((s) => s.set === set);
    return `${set} (${rows.length}): ${rows.map((s) => `${s.code}${s.way === 'proxy gap' ? '→proxy' : ''}`).join(' ')}`;
  }).join('\n');
}

/** The sets loaded through FormatJS, as results.md lists them: `set (n): code code …`, and the he list's path. */
export function describeLoaded(plan: CorrectnessPlan): string {
  const rows = (set: 'number' | 'date') =>
    plan.languages.filter((l) => typeof l[set] === 'object').map((l) => l.code);
  const he = plan.languages.find((l) => l.code === 'he');
  return [
    ...(['number', 'date'] as const).map((set) => `${set} loaded (${rows(set).length}): ${rows(set).join(' ')}`),
    `he list: ${he?.formatData?.list === undefined ? 'native' : 'FormatJS'} ${JSON.stringify(he?.list?.expected)}`,
  ].join('\n');
}

/**
 * S4's Tier 1 gaps where this runtime loads them (workerd and browser pages): each of the 22's date and the 15's
 * number formatted through FormatJS and matching FormatJS's output. Returns what is missing or wrong, by name.
 */
export function tier1Misses(results: readonly CaseResult[]): string[] {
  const passed = (code: string, set: 'number' | 'date') =>
    results.some((r) => r.name.startsWith(`${code} ${set} (`) && r.name.endsWith(', FormatJS)') && r.actual === r.expected);
  return [
    ...TIER1_GAPS.filter((code) => !passed(code, 'date')).map((code) => `${code}.date`),
    ...TIER1_NUMBER_GAPS.filter((code) => !passed(code, 'number')).map((code) => `${code}.number`),
  ];
}
