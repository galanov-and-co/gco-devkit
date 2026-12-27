/**
 * gco-i18n translate --go-ahead <id> --max-calls <n> --max-output-tokens <n> [--only <tag,…>] [--retry-disputed]
 *   [--keys <key,…> [--note <text>]] [--category <row>] [--providers <claude,codex>]
 * gco-i18n translate --go-ahead <id> --max-calls <n> --max-output-tokens <n> --redo <tag,…> [--category <row>] …
 *   [--issues-dry-run] [--root <dir>] (in full: `TRANSLATE_USAGE`)
 *
 * The local runner: the model client on `@galanov-and-co/agent`, routed by row (route.ts: `high`, one retry on `max`;
 * `--category` runs every batch on that one row, with no retry), GlotLID for Tiers 2–3, the go-ahead's caps
 * (budget.ts), and the exclusion issue for each language the run leaves over the qualification threshold (issue.ts;
 * `--issues-dry-run` prints the request instead of sending it). `--providers` limits the run to the providers named,
 * as if only they were logged in; with one, each row is reviewed on that provider's cell of the partner row when its
 * model differs from the translator's, and otherwise on the translator's own cell in a new session (route.ts). With
 * one, a row with no partner row is a usage error. `--retry-disputed` plans the disputed keys of the languages the
 * run covers as new work (plan.ts), and `--keys` the keys it names, in every language of the run a model writes;
 * without them or `--redo` no run spends on a key already reviewed. `--note` says in one line what was wrong with the
 * named keys' values: the translator and the reviewer get it with each value being replaced (brief.ts), and nothing
 * stores it. Either flag given twice is a usage error. `--redo` plans every key a model writes in the languages it
 * names, and only those (with the languages transliterated from them), so the run judges each whole and its verdict
 * replaces the one on record (qualify.ts `verdictAfter`). It stands alone: with `--only`, `--keys` or
 * `--retry-disputed` it is a usage error, and so is a tag no model writes.
 *
 * The agent is an optional peer of the tool: where the project does not install it, a run whose flags are in order is
 * refused with the command that installs it (agent.ts `ready`), before the row is read or any file is written. Each
 * harness it runs on comes in a package of its own, an optional peer too: where the project does not install the one
 * of a logged-in provider the run is on, the run is refused with its command (agent.ts `harnessesReady`), before a
 * cell is routed or any file is written.
 *
 * `--max-calls 0` runs without a model: no go-ahead, agent, login or GlotLID is needed, the ledger is untouched, and a
 * text that needs a model is named with exit 1.
 *
 * Exit 0 when every language is written and qualifies, 1 when the run stopped at a cap, refused, failed a key or left
 * a language over the threshold, 2 on a usage error.
 */
import path from 'node:path';
import { parseArgs } from 'node:util';

import { wholeRun } from '../check/qualify.js';
import { translateWithGoAhead } from '../command.js';
import { readLock } from '../lock/format.js';
import { productLanguages, resolveSpec } from '../preflight/spec.js';
import { formatReport } from '../problem.js';
import type { Problem } from '../problem.js';
import { EN_FILE, LOCK_FILE, readProduct } from '../product.js';
import { harnessesReady, ready } from '../translate/agent.js';
import { GO_AHEAD } from '../translate/budget.js';
import type { Spend } from '../translate/budget.js';
import { PROVIDERS } from '../translate/client.js';
import type { ModelClient, Provider } from '../translate/client.js';
import { fileExclusion, ghTransport } from '../translate/issue.js';
import type { GitHub } from '../translate/issue.js';
import type { LanguageId } from '../translate/lid/index.js';
import { keyProblems, redoProblems } from '../translate/plan.js';
import { DEFAULT_ROW, partnerRow, RETRY_ROW, route, rowCells } from '../translate/route.js';
import type { Cells, Partner, RowCell } from '../translate/route.js';
import { labelledNeeds, planOptions, translate } from '../translate/run.js';
import type { LanguageResult, RunOptions, RunResult } from '../translate/run.js';
import { flags, HELP } from './args.js';

export const TRANSLATE_USAGE =
  'usage: gco-i18n translate --go-ahead <id> --max-calls <n> --max-output-tokens <n> [--only <tag,…>] [--retry-disputed] [--keys <key,…> [--note <text>]] [--redo <tag,…>] [--category <row>] [--providers <claude,codex>] [--issues-dry-run]' +
  ' [--root <dir>]\n' +
  '  --redo translates every key of the languages it names again and records the run\'s verdict; it takes no --only, --keys or --retry-disputed, which narrow a run to part of a language\n' +
  '  --max-calls 0 calls no model and needs no go-ahead: it writes the copies of "translate": false texts, the pseudo-locales and the transliterated languages, and exits 1 naming the texts that need a model\n';

/** What the command reaches outside the product: injected, so tests make no model call and send no request. */
export interface TranslateDeps {
  /**
   * The refusal, in one line, when the project does not install `@galanov-and-co/agent`; undefined when it does. Given
   * providers, the same for the harness package of each: `@galanov-and-co/agent-claude`, `@galanov-and-co/agent-codex`;
   * `alone` says whether the run's row lets one provider run alone, so the refusal may name `--providers` with one.
   */
  readonly ready: (providers?: readonly Provider[], alone?: boolean) => Promise<string | undefined>;
  /** The model client of a run on `providers`, on every logged-in provider when none is named: it builds no other's harness. */
  readonly client: (providers?: readonly Provider[]) => Promise<ModelClient>;
  /** The row's `claude` and `codex` cells in the agent's order (route.ts `rowCells`). @throws on a row the agent does not have, or one with no such cell. */
  readonly models: (row: string) => Promise<readonly RowCell[]>;
  /** The language identifier for `languages`, or why it cannot run. */
  readonly lid: (languages: readonly string[]) => Promise<LanguageId | Problem[]>;
  readonly github: () => GitHub;
  readonly now: () => Date;
  readonly out: (text: string) => void;
  readonly err: (text: string) => void;
}

interface Parsed {
  readonly root: string;
  /** The go-ahead's caps; absent, the run calls no model (`--max-calls 0`). */
  readonly spend?: Spend;
  readonly only?: string[];
  readonly retryDisputed: boolean;
  /** `--keys`, as given: an empty list is refused with its own message. */
  readonly keys?: string[];
  readonly note?: string;
  /** `--redo`, as given: an empty list is refused with its own message. */
  readonly redo?: string[];
  /** Which of `--keys`, `--note` and `--redo` came more than once: each is one list or one line. */
  readonly repeated: string[];
  readonly category?: string;
  readonly providers?: Provider[];
  readonly dryRun: boolean;
}

/** The entries of a comma-separated list, each without the spaces around it; an empty entry names nothing. */
const entriesOf = (list: string): string[] =>
  list
    .split(',')
    .map((entry) => entry.trim())
    .filter((entry) => entry !== '');

const count = (value: string | undefined): number | undefined => (value !== undefined && /^[1-9]\d*$/.test(value) ? Number(value) : undefined);

/** The go-ahead and its caps, undefined for a run without a model (`--max-calls 0`), or `'invalid'`. */
function spendOf(values: Readonly<Record<'go-ahead' | 'max-calls' | 'max-output-tokens', string | undefined>>): Spend | undefined | 'invalid' {
  const goAhead = values['go-ahead'];
  const maxOutputTokens = count(values['max-output-tokens']);
  const badId = goAhead !== undefined && !GO_AHEAD.test(goAhead);
  const badTokens = values['max-output-tokens'] !== undefined && maxOutputTokens === undefined;
  if (badId || badTokens) return 'invalid';
  // Nothing is spent, so the run needs no go-ahead, and writes no ledger record for one it is given.
  if (values['max-calls'] === '0') return undefined;
  const maxCalls = count(values['max-calls']);
  return goAhead === undefined || maxCalls === undefined || maxOutputTokens === undefined ? 'invalid' : { goAhead, maxCalls, maxOutputTokens };
}

/** The flags, `'help'` when `--help` is among them, or undefined on a usage error. */
function parse(argv: readonly string[]): Parsed | 'help' | undefined {
  const { values } = flags(TRANSLATE_USAGE, () =>
    parseArgs({
      args: [...argv],
      options: {
        root: { type: 'string', default: '.' },
        'go-ahead': { type: 'string' },
        'max-calls': { type: 'string' },
        'max-output-tokens': { type: 'string' },
        only: { type: 'string' },
        'retry-disputed': { type: 'boolean', default: false },
        redo: { type: 'string', multiple: true },
        keys: { type: 'string', multiple: true },
        note: { type: 'string', multiple: true },
        category: { type: 'string' },
        providers: { type: 'string' },
        'issues-dry-run': { type: 'boolean', default: false },
        help: HELP,
      },
    }),
  );
  if (values.help) return 'help';
  const spend = spendOf({ 'go-ahead': values['go-ahead'], 'max-calls': values['max-calls'], 'max-output-tokens': values['max-output-tokens'] });
  if (spend === 'invalid') return undefined;
  const providers = values.providers === undefined ? undefined : [...new Set(values.providers.split(',').filter((p) => p !== ''))];
  if (providers !== undefined && (providers.length === 0 || providers.some((p) => !PROVIDERS.includes(p as Provider)))) return undefined;
  return {
    root: path.resolve(values.root),
    ...(spend === undefined ? {} : { spend }),
    ...(values.only === undefined ? {} : { only: values.only.split(',').filter((t) => t !== '') }),
    ...(values.keys === undefined ? {} : { keys: entriesOf(values.keys.join(',')) }),
    ...(values.note === undefined ? {} : { note: (values.note[0]!).trim() }),
    ...(values.redo === undefined ? {} : { redo: entriesOf(values.redo.join(',')) }),
    repeated: (['keys', 'note', 'redo'] as const).filter((name) => (values[name]?.length ?? 0) > 1).map((name) => `--${name}`),
    ...(values.category === undefined ? {} : { category: values.category }),
    ...(providers === undefined ? {} : { providers: providers as Provider[] }),
    retryDisputed: values['retry-disputed'],
    dryRun: values['issues-dry-run'],
  };
}

/** The code points `--note` may hold: one line of remark, sent with every named key in both prompts. */
export const NOTE_LIMIT = 500;

/** A line break in `--note`: CR, LF and Unicode's NEL, LINE SEPARATOR and PARAGRAPH SEPARATOR. */
const LINE_BREAK = /[\r\n\u0085\u2028\u2029]/;

/** Why `--keys` and `--note` cannot run as given, with the fix; undefined when they can. */
function keysRefusal(parsed: Parsed): string | undefined {
  const { keys, note, repeated } = parsed;
  if (repeated.includes('--keys')) return '--keys is given more than once: name every key in one --keys, separated by commas';
  if (repeated.includes('--note')) return '--note is given more than once: give one line for the keys --keys names';
  if (keys === undefined) return note === undefined ? undefined : '--note is a remark on the keys --keys names: give --keys with it';
  if (keys.length === 0) return `--keys names no key: give it keys of ${EN_FILE}, separated by commas`;
  if (note === undefined) return undefined;
  if (note === '' || LINE_BREAK.test(note)) return '--note is one line saying what was wrong with the named keys: give it text, with no line break';
  const length = [...note].length;
  return length > NOTE_LIMIT ? `--note is ${length} characters, and it holds ${NOTE_LIMIT} at most: say what was wrong in one short line` : undefined;
}

/**
 * Why `--redo` cannot run as given; undefined when it can. It names its own languages, so `--only` would name them
 * twice; `--keys` and `--retry-disputed` narrow a run to part of a language, which is what it undoes.
 */
function redoRefusal(parsed: Parsed): string | undefined {
  const { redo } = parsed;
  if (redo === undefined) return undefined;
  if (parsed.repeated.includes('--redo')) return '--redo is given more than once: name every language in one --redo, separated by commas';
  if (redo.length === 0) return '--redo names no language: give it the languages to translate again, separated by commas';
  if (parsed.only !== undefined) return '--redo names the languages it translates again: give them to --redo alone, without --only';
  if (parsed.keys !== undefined) return '--redo translates every key of its languages again, and --keys names some: give one of them';
  return parsed.retryDisputed ? '--redo translates every key of its languages again, the disputed ones too: give one of them' : undefined;
}

const cellText = (cells: Cells): string =>
  `${cells.translator.row}: ${cells.translator.provider} ${cells.translator.model} translates, ${cells.reviewer.provider} ${cells.reviewer.model} reviews`;

/** The run summary: per language, what was written and what was not, and the disputes as PR comment text. */
function summary(result: RunResult): string {
  const lines = [`i18n translate: ${result.calls} calls, ${result.outputTokens} output tokens, ${result.written.length} files written`];
  const unretried = result.unretried ?? [];
  if (unretried.length > 0) {
    const pronoun = unretried.length === 1 ? 'it' : 'each';
    lines.push(`not retried, verdict "cannot": ${unretried.join(', ')}. Omit ${pronoun} in .gco.spec.json, or ${wholeRun(unretried.join(','), pronoun)}.`);
  }
  const kept = Object.entries(result.kept ?? {}).map(([tag, keys]) => `${tag} ${keys.join(', ')}`);
  if (kept.length > 0) lines.push(`not translated again, "manual": ${kept.join('; ')}. A manual value is a person's: edit it in its catalog.`);
  if (result.unforced !== undefined) {
    const covered = result.unforced.length === 0 ? 'it covers none the product ships' : result.unforced.join(', ');
    lines.push(`not translated again, no language of this run is written by a model: ${covered}. Name a language a model writes in --only; a derived language follows its source.`);
  }
  const listed = (label: string, outcomes: LanguageResult['disputed']): string[] => outcomes.map((o) => `  ${label} ${o.key}: ${o.reason}`);
  for (const [tag, language] of Object.entries(result.languages)) {
    const parts = [
      `${language.translated} written`,
      ...(language.unchanged === undefined ? [] : [`${language.unchanged.length} unchanged`]),
      ...(language.disputed.length > 0 ? [`${language.disputed.length} disputed`] : []),
      ...(language.failed.length > 0 ? [`${language.failed.length} not written`] : []),
      ...(language.lid.length > 0 ? [`${language.lid.length} failing language-ID`] : []),
      ...(language.retried.length > 0 ? [`${language.retried.length} retried on ${RETRY_ROW}`] : []),
      ...(language.folded === undefined ? [] : [`${language.folded} look-alike letters written as the language's own`]),
      ...(language.verdict === undefined ? [] : [`verdict ${language.verdict.value}`]),
    ];
    lines.push(`${tag}: ${parts.join(', ')}`);
    // A transformed language's unchanged keys are counted on the line above and not named: an edit to every key's context would name them all.
    if (language.unchanged !== undefined && language.transformed !== true) lines.push(`  unchanged, the value is the one the catalog held: ${language.unchanged.join(', ')}`);
    if (language.unrecorded !== undefined) {
      const { value, reason, kept } = language.unrecorded;
      const judged = `verdict ${value}${reason === undefined ? '' : ` (${reason})`}`;
      lines.push(`  ${judged} on the named keys alone: not recorded, the language ${kept === undefined ? 'has no verdict on record' : `keeps ${kept}`}`);
    }
    if (language.recorded !== undefined && language.verdict !== undefined) {
      const { value, reason } = language.verdict;
      const judged = `verdict ${value}${reason === undefined ? '' : ` (${reason})`}`;
      lines.push(`  ${judged} on part of the language: not recorded, the language keeps ${language.recorded.value} (${translateWithGoAhead(`--redo ${tag}`)} judges every key)`);
    }
    if (language.singleProvider === true) lines.push(`  single-provider: reviewed on the translator's provider, the only one logged in or named by --providers`);
    lines.push(...listed('disputed', language.disputed), ...listed('not written', language.failed), ...listed('language-ID', language.lid));
    lines.push(...listed('manual', language.manual), ...listed('doubt', language.doubts ?? []));
    if (language.over !== undefined) lines.push(`  over the qualification threshold: ${language.over}`);
  }
  return `${lines.join('\n')}\n`;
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
      over: language.over!,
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

/** What a run without a model left for one, with the command that writes it; `flags`: the run narrowed or widened its work. */
function modelRefusal(needsModel: NonNullable<RunResult['needsModel']>, flags: boolean): string {
  const languages = Object.entries(needsModel).map(([tag, keys]) => `  ${tag}: ${keys.join(', ')}\n`);
  return `gco-i18n: these texts need a model, and --max-calls 0 calls none; everything else is written:\n${languages.join('')}  fix: run ${translateWithGoAhead()}${flags ? ', with the other flags of this run' : ''}.\n`;
}

/** Runs without a model (`--max-calls 0`): needs no agent, login or language identifier, and files no issue. */
async function withoutModel(root: string, work: Pick<RunOptions, 'only' | 'retryDisputed' | 'keys' | 'note' | 'redo'>, deps: TranslateDeps): Promise<number> {
  const result = await translate(root, work);
  if (result.problems.length > 0) {
    deps.err(formatReport(result.problems, 'nothing was changed'));
    return 1;
  }
  deps.out(summary(result));
  if (result.needsModel === undefined) return 0;
  deps.err(modelRefusal(result.needsModel, work.retryDisputed === true || [work.only, work.keys, work.redo].some((flag) => flag !== undefined)));
  return 1;
}

/** Runs the command; resolves with the exit code. */
export async function translateCommand(argv: readonly string[], deps: TranslateDeps): Promise<number> {
  const parsed = parse(argv);
  if (parsed === 'help') {
    deps.out(TRANSLATE_USAGE);
    return 0;
  }
  if (parsed === undefined) {
    deps.err(TRANSLATE_USAGE);
    return 2;
  }
  const refusal = redoRefusal(parsed) ?? keysRefusal(parsed);
  if (refusal !== undefined) {
    deps.err(`gco-i18n: ${refusal}\n${TRANSLATE_USAGE}`);
    return 2;
  }
  // An English or a spec that cannot be read names no key or language: the preflight reports it when the run starts.
  const product = parsed.keys === undefined && parsed.redo === undefined ? undefined : readProduct(parsed.root);
  const en = parsed.keys === undefined ? undefined : product?.en;
  const sets = parsed.redo === undefined || product === undefined ? undefined : resolveSpec(product, 'development').sets;
  const unnameable = [
    ...(typeof en === 'object' ? keyProblems(en, parsed.keys) : []),
    ...(sets === undefined ? [] : redoProblems(productLanguages(sets), parsed.redo ?? [])),
  ];
  if (unnameable.length > 0) {
    deps.err(`${formatReport(unnameable, 'nothing was changed')}${TRANSLATE_USAGE}`);
    return 2;
  }
  const row = parsed.category ?? DEFAULT_ROW;
  if (parsed.providers?.length === 1 && partnerRow(row) === undefined) {
    // One provider runs only on a row that has a partner row.
    deps.err(`gco-i18n: --providers with one provider runs on ${DEFAULT_ROW} or ${RETRY_ROW} only, not --category ${row}\n${TRANSLATE_USAGE}`);
    return 2;
  }
  const { only, retryDisputed, keys, note, redo } = parsed;
  const work = { ...(only === undefined ? {} : { only }), retryDisputed, ...(keys === undefined ? {} : { keys }), ...(note === undefined ? {} : { note }), ...(redo === undefined ? {} : { redo }) };
  if (parsed.spend === undefined) return withoutModel(parsed.root, work, deps);
  // After the last usage error that needs no row, and before the row, which is read from the agent.
  const absent = await deps.ready();
  if (absent !== undefined) {
    deps.err(`${absent}\n`);
    return 1;
  }
  let ownCells: readonly RowCell[];
  try {
    ownCells = await deps.models(row);
  } catch (error) {
    deps.err(`gco-i18n: --category ${row}: ${(error as Error).message}\n${TRANSLATE_USAGE}`);
    return 2;
  }
  const client = await deps.client(parsed.providers);
  const loggedIn = (await client.loggedIn()).filter((p) => parsed.providers?.includes(p) ?? true);
  const harnessAbsent = loggedIn.length === 0 ? undefined : await deps.ready(loggedIn, partnerRow(row) !== undefined);
  if (harnessAbsent !== undefined) {
    deps.err(`${harnessAbsent}\n`);
    return 1;
  }
  const partner = async (of: string): Promise<Partner | undefined> => {
    const name = partnerRow(of);
    return parsed.providers === undefined || name === undefined ? undefined : { row: name, cells: await deps.models(name) };
  };
  const cells = route(row, ownCells, { loggedIn, partner: await partner(row) });
  if (cells === undefined) {
    const which = parsed.providers === undefined ? 'no provider CLI' : `no provider in --providers ${parsed.providers.join(',')}`;
    deps.err(`gco-i18n: ${which} is logged in (claude auth status, codex login status); nothing was changed\n`);
    return 1;
  }
  const retry = parsed.category === undefined ? route(RETRY_ROW, await deps.models(RETRY_ROW), { loggedIn, partner: await partner(RETRY_ROW) }) : undefined;
  const needs = labelledNeeds(parsed.root, planOptions(work));
  const lid = needs.length === 0 ? undefined : await deps.lid(needs);
  if (Array.isArray(lid)) {
    deps.err(formatReport(lid, 'nothing was changed'));
    return 1;
  }
  deps.out(`${cellText(cells)}${retry === undefined ? '' : `; retry ${cellText(retry)}`}\n`);
  let result: RunResult;
  try {
    result = await translate(parsed.root, {
      client,
      cells,
      ...(retry === undefined ? {} : { retry }),
      spend: parsed.spend,
      ...work,
      ...(lid === undefined ? {} : { lid }),
    });
  } finally {
    if (lid !== undefined) await lid.close();
  }
  if (result.problems.length > 0) {
    deps.err(formatReport(result.problems, 'nothing was changed'));
    return 1;
  }
  deps.out(summary(result));
  for (const line of await exclusions(deps, parsed, result)) deps.out(`${line}\n`);
  if (result.aborted !== undefined) deps.err(`gco-i18n: stopped: ${result.aborted}\n`);
  const failing = Object.values(result.languages).some((l) => l.failed.length > 0 || l.over !== undefined);
  return result.aborted !== undefined || failing ? 1 : 0;
}

/** The dependencies of a real run: `@galanov-and-co/agent`, GlotLID, `gh`, the clock and the terminal. */
export function realDeps(): TranslateDeps {
  return {
    ready: (providers, alone) => (providers === undefined ? ready() : harnessesReady(providers, { alone })),
    client: async (providers) => (await import('../translate/client.js')).agentClient(providers === undefined ? {} : { providers }),
    models: (row) => rowCells(row),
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
