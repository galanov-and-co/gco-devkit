/**
 * GlotLID's labels on each language's native text, and the registry's accepted labels and `lid` from them
 * (phase-12-drill.md step 3, Design "Accepted GlotLID labels"), through the tool's own runtime and pooling.
 *
 * - The text: the sentences `native-text.ts` saved whose letters are mostly in the language's registry script (a
 *   Wikipedia carries citations and names in other scripts, which no translation into the language is written in),
 *   pooled into passages of at least 60 code points by `translate`'s `passages()`, over all of a language's sentences
 *   at once: the drill's own choice (phase-9-translate.md "Language-ID" sets only the minimum; `translate` pools each
 *   batch apart), which `lid-rates.ts` makes alike for the drill's rates.
 * - Itself: the registry's seed label, or the label of a member of the ISO 639-3 macrolanguage the registry code names
 *   (`macrolanguages.json`), in the registry script, unless that member is another registry language's seed (`ind_Latn`
 *   is Indonesian, not Malay; decisions.md PD-125), or a label the owner ruled is the language (PD-133).
 * - A drift language: a Tier 0–1 registry language other than itself, which models drift into.
 * - `lid: off` when under 80% of the passages are labelled as itself, or the most frequent label is a drift language's.
 * - Accepted labels: the most frequent labels, in order, until they cover at least 90% of the passages, less any drift
 *   language's label, which would let the drift language-ID exists to catch pass.
 *
 * `pnpm exec tsx drill/labels.ts <native-text.json> <out.json>` also writes `<out>.passages.json`: each language's
 * passages with their label and probability.
 */
import { getLanguage, LANGUAGES } from '@galanov-and-co/i18n/registry';
import { execFileSync } from 'node:child_process';
import { readFileSync, writeFileSync } from 'node:fs';


import { passages } from '../src/translate/lid/index.js';
import { modelPath } from '../src/translate/lid/model.js';
import { glotlid } from '../src/translate/lid/runtime.js';
import type { NativeText } from './native-text.js';

/** The share of a language's native text its accepted labels cover. */
export const ACCEPTED_COVER = 0.9;
/** Under this share labelled as itself, a language gets `lid: off`. */
export const ITSELF = 0.8;

export const MACROLANGUAGES = new URL('./macrolanguages.json', import.meta.url);

export interface LabelShare {
  readonly label: string;
  readonly passages: number;
  readonly share: number;
}

/**
 * Label counts as shares, most frequent first, and the labels that first reach `ACCEPTED_COVER`. Ties go by the label's
 * code-unit order, so one set of labels always gives one result.
 */
/**
 * Code-unit order. GlotLID labels are ASCII `xxx_Xxxx` (language, `_`, script; all 191 registry seeds have the form),
 * and between two strings of that form it is the order `localeCompare` gave.
 */
const byCodeUnit = (a: string, b: string): number => (a < b ? -1 : a > b ? 1 : 0);

export function shares(labels: readonly string[]): { shares: LabelShare[]; accepted: string[] } {
  const counts = new Map<string, number>();
  for (const label of labels) counts.set(label, (counts.get(label) ?? 0) + 1);
  const list = [...counts]
    .map(([label, n]) => ({ label, passages: n, share: n / labels.length }))
    .sort((a, b) => b.passages - a.passages || byCodeUnit(a.label, b.label));
  const accepted: string[] = [];
  let covered = 0;
  for (const { label, share } of list) {
    if (covered >= ACCEPTED_COVER) break;
    accepted.push(label);
    covered += share;
  }
  return { shares: list, accepted };
}

/** The Unicode scripts a registry script is written in. */
const SCRIPTS: Readonly<Record<string, readonly string[]>> = { Hans: ['Han'], Hant: ['Han'], Jpan: ['Han', 'Hira', 'Kana'], Kore: ['Hang', 'Han'] };

/** Whether at least half of `text`'s letters are in `script` (a registry script code). */
export function inScript(text: string, script: string): boolean {
  const letters = [...text].filter((ch) => /\p{L}/u.test(ch));
  if (letters.length === 0) return false;
  const own = new RegExp(`^(?:${(SCRIPTS[script] ?? [script]).map((s) => `\\p{Script=${s}}`).join('|')})$`, 'u');
  return letters.filter((ch) => own.test(ch)).length * 2 >= letters.length;
}

/**
 * Labels the owner ruled are the language itself though neither its seed nor a macrolanguage member (decisions.md
 * PD-133): `tet_Latn` beside Tetun Dili's seed, and `tzm_Tfng`, Central Atlas Tamazight, whose Tifinagh text is the
 * standard's.
 */
export const RULED_ITSELF: Readonly<Record<string, readonly string[]>> = { tet: ['tet_Latn'], zgh: ['tzm_Tfng'] };

/**
 * The labels that read as `code` itself: its seed, its macrolanguage's members in its script that seed no other
 * registry language, and `RULED_ITSELF`'s.
 */
export function itselfLabels(code: string, members: Readonly<Record<string, { readonly members: readonly string[] }>>): Set<string> {
  const language = getLanguage(code);
  if (language === undefined) return new Set();
  const script = language.glotlid.split('_')[1]!;
  const others = new Set(LANGUAGES.filter((l) => l.code !== code).map((l) => l.glotlid));
  return new Set([
    language.glotlid,
    ...(members[code]?.members ?? []).map((m) => `${m}_${script}`).filter((label) => !others.has(label)),
    ...(RULED_ITSELF[code] ?? []),
  ]);
}

/** The drift languages' labels as seen from `code`: every Tier 0–1 seed label not among its own. */
export const driftLabels = (itself: ReadonlySet<string>): Set<string> => new Set(LANGUAGES.filter((l) => l.tier <= 1).map((l) => l.glotlid).filter((l) => !itself.has(l)));

export interface Decision {
  readonly itselfShare: number;
  readonly top: string;
  /** The plan's set: the most frequent labels until they cover 90%. */
  readonly covering: readonly string[];
  /** Drift languages' labels taken out of `covering`. */
  readonly removed: readonly string[];
  readonly accepted: readonly string[];
  readonly acceptedCover: number;
  readonly lid: 'on' | 'off';
  readonly why?: string;
}

/** The accepted labels and `lid` from `labels`, one per passage. */
export function decide(labels: readonly string[], itself: ReadonlySet<string>, drift: ReadonlySet<string>): Decision {
  const { shares: list, accepted: covering } = shares(labels);
  const itselfShare = labels.filter((l) => itself.has(l)).length / labels.length;
  const top = list[0]!.label;
  const removed = covering.filter((l) => drift.has(l));
  const accepted = covering.filter((l) => !drift.has(l));
  const acceptedCover = labels.filter((l) => accepted.includes(l)).length / labels.length;
  const why =
    itselfShare < ITSELF
      ? `labelled as itself in ${(100 * itselfShare).toFixed(1)}% of passages, under ${100 * ITSELF}%`
      : drift.has(top)
        ? `labelled mostly as ${top}, a drift language`
        : undefined;
  return { itselfShare, top, covering, removed, accepted, acceptedCover, lid: why === undefined ? 'on' : 'off', ...(why === undefined ? {} : { why }) };
}

if (import.meta.url === `file://${process.argv[1]}`) {
  const [input, out] = process.argv.slice(2);
  if (input === undefined || out === undefined) throw new Error('usage: tsx drill/labels.ts <native-text.json> <out.json>');
  const { languages } = JSON.parse(readFileSync(input, 'utf8')) as { languages: NativeText[] };
  const members = (JSON.parse(readFileSync(MACROLANGUAGES, 'utf8')) as { languages: Record<string, { members: string[] }> }).languages;
  const lid = await glotlid(modelPath());
  const startedAt = new Date().toISOString();
  const commit = execFileSync('git', ['rev-parse', 'HEAD'], { encoding: 'utf8' }).trim();
  const dirty = execFileSync('git', ['status', '--porcelain', '--', '.', '../../packages/i18n'], { encoding: 'utf8' }).trim() !== '';
  const rows = [];
  const perPassage: Record<string, { label: string; p: number; text: string }[]> = {};
  try {
    for (const text of languages) {
      const language = getLanguage(text.code);
      if (language === undefined) throw new Error(`${text.code} is not a registry language`);
      const kept = text.sentences.filter((s) => inScript(s, language.script));
      const pooled = passages(kept.map((s, i) => ({ key: String(i), text: s })));
      const answers = await lid.label(pooled.map((p) => p.text), text.code);
      const labels = answers.map((l) => l.label);
      perPassage[text.code] = answers.map((a, i) => ({ label: a.label, p: a.p, text: (pooled[i] as { text: string }).text }));
      const itself = itselfLabels(text.code, members);
      const base = { code: text.code, tier: language.tier, seed: language.glotlid, registryLid: language.lid, edition: text.source ?? null, variant: text.variant ?? null, sentences: text.sentences.length, inScript: kept.length, passages: pooled.length, itself: [...itself] };
      if (pooled.length === 0) {
        rows.push({ ...base, decision: null, why: 'no native text' });
        process.stderr.write(`${text.code} no native text\n`);
        continue;
      }
      const decision = decide(labels, itself, driftLabels(itself));
      rows.push({ ...base, decision, shares: shares(labels).shares });
      process.stderr.write(`${text.code} ${pooled.length} passages, itself ${decision.itselfShare.toFixed(3)}, accepted ${decision.accepted.join(' ')}${decision.removed.length > 0 ? ` (less ${decision.removed.join(' ')})` : ''}, lid ${decision.lid}\n`);
    }
  } finally {
    await lid.close();
  }
  writeFileSync(out, `${JSON.stringify({ startedAt, finishedAt: new Date().toISOString(), node: process.version, commit, dirty, model: modelPath(), rows }, null, 1)}\n`);
  writeFileSync(out.replace(/\.json$/, '.passages.json'), `${JSON.stringify(perPassage, null, 1)}\n`);
}
