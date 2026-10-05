/**
 * gco-i18n translate --go-ahead <id> --max-calls <n> --max-output-tokens <n> [--only <tag,…>] [--category <row>]
 *   [--providers <claude,codex>]
 *   [--issues-dry-run] [--experimental-quality-checks <list> …] [--root <dir>] (in full: `TRANSLATE_USAGE`)
 *
 * The local runner (design §4.4): the model client on `@galanov-and-co/llm`, routed by the D14 ruling (route.ts:
 * `high-intelligence`, one retry on `max-intelligence`; `--category` runs every batch on that one row, with no
 * retry), GlotLID for Tiers 2–3, the go-ahead's caps (budget.ts), and the exclusion issue for each language the run
 * leaves over the qualification threshold (issue.ts; `--issues-dry-run` prints the request instead of sending it).
 * `--providers` limits the run to the providers named, as if only they were logged in (PD-129); with one, each row
 * is reviewed on that provider's cell of the partner row (route.ts).
 * `--experimental-quality-checks` turns on the quality checks the drill measures (translate/quality/); they change
 * no exit code.
 *
 * Exit 0 when every language is written and qualifies, 1 when the run stopped at a cap, refused, failed a key or left
 * a language over the threshold, 2 on a usage error.
 */
import path from 'node:path';
import { parseArgs } from 'node:util';

import { readLock } from '../lock/format.js';
import { formatReport } from '../problem.js';
import type { Problem } from '../problem.js';
import { LOCK_FILE } from '../product.js';
import { GO_AHEAD } from '../translate/budget.js';
import { PROVIDERS } from '../translate/client.js';
import type { ModelClient, Provider } from '../translate/client.js';
import { fileExclusion, ghTransport } from '../translate/issue.js';
import type { GitHub } from '../translate/issue.js';
import type { LanguageId } from '../translate/lid/index.js';
import { DEFAULT_ROW, partnerRow, RETRY_ROW, route } from '../translate/route.js';
import type { Cells, RowCell } from '../translate/route.js';
import { labelledNeeds, translate } from '../translate/run.js';
import type { LanguageResult, QualityOptions, RunResult } from '../translate/run.js';
// quality-check: error-reports
import { ERROR_REPORTS } from '../translate/quality/error-report.js';
// quality-check: plants
import { loadPool, PLANTS, PLANTS_PER_LANGUAGE } from '../translate/quality/plants.js';
// quality-check: plants
import type { PlantOptions, PoolItem } from '../translate/quality/plants.js';
// quality-check: both
import { qualityReport } from '../translate/quality/report.js';

// quality-check: both
const QUALITY_CHECKS: readonly string[] = [
  // quality-check: error-reports
  ERROR_REPORTS,
  // quality-check: plants
  PLANTS,
];

export const TRANSLATE_USAGE =
  'usage: gco-i18n translate --go-ahead <id> --max-calls <n> --max-output-tokens <n> [--only <tag,…>] [--category <row>] [--providers <claude,codex>] [--issues-dry-run]' +
  // quality-check: both
  ` [--experimental-quality-checks <${QUALITY_CHECKS.join(',')}>` +
  // quality-check: plants
  ' [--plants-per-language <n>]' +
  // quality-check: both
  ' [--quality-report <path>]]' +
  ' [--root <dir>]\n';

/** What the command reaches outside the product: injected, so tests make no model call and send no request. */
export interface TranslateDeps {
  readonly client: () => Promise<ModelClient>;
  /** `models(row)` of `@galanov-and-co/llm`. @throws on a row the table does not have. */
  readonly models: (row: string) => Promise<readonly RowCell[]>;
  /** The language identifier for `languages`, or why it cannot run. */
  readonly lid: (languages: readonly string[]) => Promise<LanguageId | Problem[]>;
  readonly github: () => GitHub;
  readonly now: () => Date;
  readonly out: (text: string) => void;
  readonly err: (text: string) => void;
  // quality-check: plants
  /** The plant pool; default `dist/quality/plants.json`. */
  readonly pool?: () => readonly PoolItem[];
  // quality-check: plants
  /** In [0, 1): the plants' keys and places; default `Math.random`. */
  readonly random?: () => number;
}

interface Parsed {
  readonly root: string;
  readonly goAhead: string;
  readonly maxCalls: number;
  readonly maxOutputTokens: number;
  readonly only?: string[];
  readonly category?: string;
  readonly providers?: Provider[];
  readonly dryRun: boolean;
  // quality-check: both
  readonly quality?: QualityFlags;
}

// quality-check: both
/** The experimental quality-check flags. */
interface QualityFlags {
  readonly checks: ReadonlySet<string>;
  readonly report?: string;
  // quality-check: plants
  readonly perLanguage?: number;
}

// quality-check: both
/** The quality flags; undefined when absent, 'usage' on an unknown check or a report without the flag. */
function parseQuality(values: { checks?: string; report?: string }): QualityFlags | undefined | 'usage' {
  if (values.checks === undefined) return values.report === undefined ? undefined : 'usage';
  const checks = new Set(values.checks.split(',').filter((c) => c !== ''));
  if (checks.size === 0 || [...checks].some((c) => !QUALITY_CHECKS.includes(c))) return 'usage';
  return { checks, ...(values.report === undefined ? {} : { report: path.resolve(values.report) }) };
}

// quality-check: plants
/** `--plants-per-language`: a count, and only with the plants check on. */
function plantsPerLanguage(value: string | undefined, quality: QualityFlags | undefined): number | undefined | 'usage' {
  if (value === undefined) return undefined;
  const n = count(value);
  return n === undefined || quality?.checks.has(PLANTS) !== true ? 'usage' : n;
}

const count = (value: string | undefined): number | undefined => (value !== undefined && /^[1-9]\d*$/.test(value) ? Number(value) : undefined);

/** The flags, or undefined on a usage error. */
function parse(argv: readonly string[]): Parsed | undefined {
  const { values } = parseArgs({
    args: [...argv],
    options: {
      root: { type: 'string', default: '.' },
      'go-ahead': { type: 'string' },
      'max-calls': { type: 'string' },
      'max-output-tokens': { type: 'string' },
      only: { type: 'string' },
      category: { type: 'string' },
      providers: { type: 'string' },
      'issues-dry-run': { type: 'boolean', default: false },
      // quality-check: both
      'experimental-quality-checks': { type: 'string' },
      // quality-check: plants
      'plants-per-language': { type: 'string' },
      // quality-check: both
      'quality-report': { type: 'string' },
    },
  });
  const goAhead = values['go-ahead'];
  const maxCalls = count(values['max-calls']);
  const maxOutputTokens = count(values['max-output-tokens']);
  if (goAhead === undefined || !GO_AHEAD.test(goAhead) || maxCalls === undefined || maxOutputTokens === undefined) return undefined;
  const providers = values.providers?.split(',').filter((p) => p !== '');
  if (providers !== undefined && (providers.length === 0 || providers.some((p) => !PROVIDERS.includes(p as Provider)))) return undefined;
  // quality-check: both
  let quality = parseQuality({ checks: values['experimental-quality-checks'], report: values['quality-report'] });
  // quality-check: both
  if (quality === 'usage') return undefined;
  // quality-check: plants
  const perLanguage = plantsPerLanguage(values['plants-per-language'], quality);
  // quality-check: plants
  if (perLanguage === 'usage') return undefined;
  // quality-check: plants
  if (quality !== undefined && perLanguage !== undefined) quality = { ...quality, perLanguage };
  return {
    // quality-check: both
    ...(quality === undefined ? {} : { quality }),
    root: path.resolve(values.root),
    goAhead,
    maxCalls,
    maxOutputTokens,
    ...(values.only === undefined ? {} : { only: values.only.split(',').filter((t) => t !== '') }),
    ...(values.category === undefined ? {} : { category: values.category }),
    ...(providers === undefined ? {} : { providers: providers as Provider[] }),
    dryRun: values['issues-dry-run'],
  };
}

const cellText = (cells: Cells): string =>
  `${cells.translator.row}: ${cells.translator.provider} ${cells.translator.model} translates, ${cells.reviewer.provider} ${cells.reviewer.model} reviews`;

/** The run summary: per language, what was written and what was not, and the disputes as PR comment text. */
function summary(result: RunResult): string {
  const lines = [`i18n translate: ${result.calls} calls, ${result.outputTokens} output tokens, ${result.written.length} files written`];
  const listed = (label: string, outcomes: LanguageResult['disputed']): string[] => outcomes.map((o) => `  ${label} ${o.key}: ${o.reason}`);
  for (const [tag, language] of Object.entries(result.languages)) {
    const parts = [
      `${language.translated} written`,
      ...(language.disputed.length > 0 ? [`${language.disputed.length} disputed`] : []),
      ...(language.failed.length > 0 ? [`${language.failed.length} not written`] : []),
      ...(language.lid.length > 0 ? [`${language.lid.length} failing language-ID`] : []),
      ...(language.retried.length > 0 ? [`${language.retried.length} retried on ${RETRY_ROW}`] : []),
      ...(language.verdict === undefined ? [] : [`verdict ${language.verdict.value}`]),
    ];
    lines.push(`${tag}: ${parts.join(', ')}`);
    if (language.singleProvider === true) lines.push(`  single-provider: reviewed on the translator's provider, the only one logged in or named by --providers (PD-18, PD-129)`);
    lines.push(...listed('disputed', language.disputed), ...listed('not written', language.failed), ...listed('language-ID', language.lid));
    lines.push(...listed('manual', language.manual), ...listed('doubt', language.doubts ?? []));
    if (language.over !== undefined) lines.push(`  over the qualification threshold: ${language.over}`);
    // quality-check: error-reports
    lines.push(...errorReportLines(language));
    // quality-check: plants
    lines.push(...plantLines(language));
  }
  return `${lines.join('\n')}\n`;
}

// quality-check: error-reports
function errorReportLines(language: LanguageResult): string[] {
  const reports = language.errorReports;
  if (reports === undefined) return [];
  const { score, malformed } = reports;
  const scored =
    score === undefined
      ? 'no score yet'
      : score.score === null
        ? `no scored words (${score.points} points)`
        : `score ${score.score.toFixed(1)} per 100 words (${score.points} points over ${score.words} words)`;
  return [`  error reports (experimental): ${scored}${malformed > 0 ? `; ${malformed} malformed spans or span lists dropped` : ''}`];
}

// quality-check: plants
function plantLines(language: LanguageResult): string[] {
  const plants = language.plants;
  if (plants === undefined) return [];
  const counts = (o: { caught: number; missed: number; caughtByCorrection: number }): string => `caught ${o.caught}, missed ${o.missed}, caught by correction ${o.caughtByCorrection}`;
  return [`  plants (experimental): ${plants.run === undefined ? 'none this run' : `this run ${counts(plants.run)}`}${plants.total === undefined ? '' : `; in total ${counts(plants.total)}`}`];
}

// quality-check: plants
/** A warning per language whose plants this run missed any; the exit code is unchanged. */
function plantWarnings(result: RunResult): string[] {
  return Object.entries(result.languages).flatMap(([tag, language]) => {
    const run = language.plants?.run;
    return run === undefined || run.missed === 0
      ? []
      : [`gco-i18n: warning: ${tag}: the review missed ${run.missed} of ${run.caught + run.missed} planted errors (caught ${run.caught}, missed ${run.missed}, caught by correction ${run.caughtByCorrection})\n`];
  });
}

// quality-check: both
/** The run's quality options from the flags. */
function qualityOptions(quality: QualityFlags, goAhead: string): QualityOptions {
  return {
    // quality-check: error-reports
    ...(quality.checks.has(ERROR_REPORTS) ? { errorReports: true } : {}),
    ...(quality.report === undefined ? {} : { report: qualityReport(quality.report, goAhead) }),
  };
}

// quality-check: plants
/** The plants' options from the flags and the deps. */
function plantOptions(quality: QualityFlags, deps: TranslateDeps): PlantOptions {
  return { pool: deps.pool?.() ?? loadPool(), perLanguage: quality.perLanguage ?? PLANTS_PER_LANGUAGE, random: deps.random ?? Math.random };
}

/** Opens or comments on each over-threshold language's exclusion issue; returns the lines to print. */
async function exclusions(deps: TranslateDeps, parsed: Parsed, result: RunResult): Promise<string[]> {
  const over = Object.entries(result.languages).filter(([, language]) => language.over !== undefined);
  if (over.length === 0) return [];
  const github = deps.github();
  const lines: string[] = [];
  for (const [tag, language] of over) {
    const record = readLock(path.join(parsed.root, LOCK_FILE)).languages[tag] ?? { keys: 0, failing: 0 };
    const evidence = {
      product: path.basename(parsed.root),
      tag,
      over: language.over as string,
      record,
      failing: [...language.lid, ...language.disputed],
      date: deps.now().toISOString().slice(0, 10),
    };
    try {
      const action = await fileExclusion(github, evidence, { dryRun: parsed.dryRun });
      if (!action.sent) lines.push(`exclusion issue (dry run): ${action.action} ${action.path}\n${JSON.stringify(action.payload, null, 2)}`);
      else {
        const what = action.action === 'create' ? 'opened' : `commented on #${String(action.number)}`;
        lines.push(`exclusion issue: ${what}${action.url === undefined ? '' : ` ${action.url}`}; ${action.boarded ?? ''} is on the GCO Portfolio project`);
      }
    } catch (error) {
      deps.err(`gco-i18n: ${tag}: exclusion issue: ${(error as Error).message}\n`);
    }
  }
  return lines;
}

/** Runs the command; resolves with the exit code. */
export async function translateCommand(argv: readonly string[], deps: TranslateDeps): Promise<number> {
  const parsed = parse(argv);
  if (parsed === undefined) {
    deps.err(TRANSLATE_USAGE);
    return 2;
  }
  const row = parsed.category ?? DEFAULT_ROW;
  let rowCells: readonly RowCell[];
  try {
    rowCells = await deps.models(row);
  } catch (error) {
    deps.err(`gco-i18n: --category ${row}: ${(error as Error).message}\n${TRANSLATE_USAGE}`);
    return 2;
  }
  const client = await deps.client();
  const loggedIn = (await client.loggedIn()).filter((p) => parsed.providers?.includes(p) ?? true);
  const partner = async (of: string): Promise<readonly RowCell[] | undefined> => (parsed.providers === undefined ? undefined : deps.models(partnerRow(of)));
  const cells = route(row, rowCells, loggedIn, await partner(row));
  if (cells === undefined) {
    deps.err('gco-i18n: no provider CLI is logged in (claude auth status, codex login status); nothing was changed\n');
    return 1;
  }
  const retry = parsed.category === undefined ? route(RETRY_ROW, await deps.models(RETRY_ROW), loggedIn, await partner(RETRY_ROW)) : undefined;
  const needs = labelledNeeds(parsed.root, parsed.only);
  const lid = needs.length === 0 ? undefined : await deps.lid(needs);
  if (Array.isArray(lid)) {
    deps.err(formatReport(lid, 'nothing was changed'));
    return 1;
  }
  deps.out(`${cellText(cells)}${retry === undefined ? '' : `; retry ${cellText(retry)}`}\n`);
  // quality-check: both
  let quality = parsed.quality === undefined ? undefined : qualityOptions(parsed.quality, parsed.goAhead);
  // quality-check: plants
  if (quality !== undefined && parsed.quality?.checks.has(PLANTS) === true) quality = { ...quality, plants: plantOptions(parsed.quality, deps) };
  let result: RunResult;
  try {
    result = await translate(parsed.root, {
      client,
      cells,
      ...(retry === undefined ? {} : { retry }),
      spend: { goAhead: parsed.goAhead, maxCalls: parsed.maxCalls, maxOutputTokens: parsed.maxOutputTokens },
      ...(parsed.only === undefined ? {} : { only: parsed.only }),
      ...(lid === undefined ? {} : { lid }),
      // quality-check: both
      ...(quality === undefined ? {} : { quality }),
    });
  } finally {
    if (lid !== undefined) await lid.close();
  }
  if (result.problems.length > 0) {
    deps.err(formatReport(result.problems, 'nothing was changed'));
    return 1;
  }
  deps.out(summary(result));
  // quality-check: plants
  for (const warning of plantWarnings(result)) deps.err(warning);
  for (const line of await exclusions(deps, parsed, result)) deps.out(`${line}\n`);
  if (result.aborted !== undefined) deps.err(`gco-i18n: stopped: ${result.aborted}\n`);
  const failing = Object.values(result.languages).some((l) => l.failed.length > 0 || l.over !== undefined);
  return result.aborted !== undefined || failing ? 1 : 0;
}

/** The dependencies of a real run: `@galanov-and-co/llm`, GlotLID, `gh`, the clock and the terminal. */
export function realDeps(): TranslateDeps {
  return {
    client: async () => (await import('../translate/client.js')).llmClient(),
    models: async (row) => (await import('@galanov-and-co/llm')).models(row as Parameters<typeof import('@galanov-and-co/llm').models>[0]),
    lid: async (languages) => {
      const { lidEnvironment, lidProblems } = await import('../translate/lid/model.js');
      const environment = lidEnvironment();
      const problems = lidProblems(environment, languages);
      if (problems.length > 0) return problems;
      return (await import('../translate/lid/runtime.js')).glotlid(environment.model);
    },
    github: ghTransport,
    now: () => new Date(),
    out: (text) => void process.stdout.write(text),
    err: (text) => void process.stderr.write(text),
  };
}
