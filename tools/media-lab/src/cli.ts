#!/usr/bin/env node
/**
 * The command line — plan step 3.10, plus the `show` half of 3.9.
 *
 * This is the **only** module that turns an error into an exit status, and the
 * only one that prints contract §1's named codes. Everything under it throws:
 * `MediaLabError` for one of §1's twelve exit-3 codes, `UsageError` for §1's
 * exit 2. Nothing below this file calls `process.exit`, and nothing in this
 * file does either — {@link main} *returns* a status and the entry point at the
 * bottom assigns `process.exitCode`, so a buffered stdout is never truncated by
 * an exit that races the flush.
 *
 * Four rules shape every command below, and each is a rule about money:
 *
 * 1. **Study resolution is the first line of every command** (contract §1 and
 *    phase-3-runner.md's note on this step): `--study DIR`, then
 *    `$MEDIA_LAB_STUDY`, then the current directory, and the resolved directory
 *    must carry `run.config.ts` or the command exits 3 with `E_NO_STUDY`. A
 *    command that resolved a *different* study than the operator meant would
 *    read the wrong manifests, or — for `run` — miss every cache entry and
 *    re-pay for the whole study.
 * 2. **The exit status of `run` is decided on the folded, last-wins outcome per
 *    `requestKey`** (§1), never on the attempt log. A cell that failed once and
 *    succeeded on retry is a success; a truncation *alone* is exit 0; any
 *    folded `refused`/`rate-limited`/`error` is exit 1, and that takes
 *    precedence over a ceiling truncation. This is the money path of the whole
 *    unit: a run that really failed reporting success means the operator
 *    re-runs and pays twice.
 * 3. **Exit 3 means *refused to start*.** A mid-run I/O fault is never exit 3
 *    (§1) — the runner records it as that cell's `error` outcome and it reaches
 *    the status through the ordinary fold, which is exit 1.
 * 4. **§1's exit-3 table is closed at twelve codes.** A condition without a row
 *    is a contract gap to **report**, never a thirteenth code to invent — three
 *    Phase 2 implementers each invented a different answer here and two of them
 *    misreported. {@link explainNamedCode} switches over `NamedErrorCode`
 *    exhaustively with a `never` check and **no `default:` branch**, so the day
 *    §1's table changes the compiler names this site instead of a `default`
 *    silently absorbing the new code.
 *
 * **Four readings this file once carried as interim are now contract text**
 * (§1, amended 2026-08-16), and each site cites §1 rather than the review that
 * raised it: an unreadable `grades import` source is a usage error and exits 2
 * (it is written into the exit-2 row itself); `show` on a key with no records
 * prints "no records" and exits 0, because "an absent key is an answer, not a
 * failure"; a fault that is neither a named refusal nor a usage error exits
 * 1, never 3, because "by the time an unexpected fault reaches the top the run
 * may already have been billed and exit 3 claims nothing started"; and **`-n N`
 * and `+N` together are a usage error, exit 2** — the gap this unit reported,
 * now ruled and implemented at {@link requireOneReplicateFlag}. The one choice
 * still outside §1 is the status the not-yet-implemented commands exit with,
 * documented at {@link notImplemented} and reported.
 */

import { existsSync, readFileSync, realpathSync } from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

import { CONFIG_FILE_NAME, runConfigPath } from './config.js';
import { loadFalKey } from './env.js';
import type { LoadFalKeyOptions } from './env.js';
import { ExitCode, MediaLabError, isMediaLabError } from './errors.js';
import type { ExitCodeValue, NamedErrorCode } from './errors.js';
import { createFalProvider } from './fal.js';
import { STDIN_SOURCE, gradesPath, importGrades, parseGrades } from './grades.js';
import { foldManifest, readManifest, summariseCost } from './output.js';
import type { ManifestRecord } from './output.js';
import { DEFAULT_MAX_CALLS, UsageError, run } from './run.js';
import type { RunOptions, RunSummary } from './run.js';
import type { Provider } from './types.js';

// ---------------------------------------------------------------------------
// The surface — contract §1, verbatim
// ---------------------------------------------------------------------------

/**
 * Contract §1's command surface, **no more and no less**. It is a constant
 * rather than prose scattered through the dispatcher so that "what the binary
 * accepts" has one definition a reviewer can diff against §1.
 */
export const HELP = `media-lab — compare image-generation endpoints across arms, subjects and replicates.

  media-lab run    [-n N] [+N] [--arm a,b] [--max-calls N] [--dry-run] [--retry-refused] [--study DIR]
  media-lab sheet  <runId> [--blind] [--study DIR]
  media-lab show   <requestKey> [--study DIR]
  media-lab grades import <file|-> [--study DIR]
  media-lab keep   "<why>" [--study DIR]
  media-lab drop   "<why>" [--study DIR]
  media-lab log    [--study DIR]

Study resolution (contract §1), in this order:
  1. --study DIR
  2. $MEDIA_LAB_STUDY
  3. the current directory
The resolved directory must contain ${CONFIG_FILE_NAME}, or the command exits 3 with E_NO_STUDY.

Exit statuses (contract §1):
  0  success — including a run truncated by --max-calls, whose remainder is printed
  1  partial failure — the folded outcome for some requestKey is refused, rate-limited or error
  2  usage error — unknown flag, missing argument, an unreadable \`grades import\` source
  3  refused to start — a precondition failed; a named code is always printed

E_NO_CREDENTIAL is checked on \`run\` — except under --dry-run, which sends nothing.

Defaults: --max-calls ${String(DEFAULT_MAX_CALLS)}; concurrency 4 (a constant, not a flag).`;

/**
 * §1's twelve named codes, in the table's order. Exported so a test can assert
 * the table is **closed** at twelve and that nothing else is ever printed as
 * one — the list is derived from nothing, because deriving it from a runtime
 * value is exactly how a thirteenth code gets in unnoticed.
 */
export const NAMED_CODES: readonly NamedErrorCode[] = [
  'E_NO_STUDY',
  'E_NO_CREDENTIAL',
  'E_NO_LFS',
  'E_ENDPOINT_UNKNOWN',
  'E_PARAM_COLLISION',
  'E_CAP_OVERRIDE_INVALID',
  'E_KEY_COLLISION',
  'E_CAP_UNKNOWN',
  'E_CAP_EXCEEDED',
  'E_CONFIG_INVALID',
  'E_INPUT_INVALID',
  'E_NOT_CANONICAL',
];

/**
 * One line of operator guidance per named code — **Phase 2's third obligation**.
 *
 * The switch is exhaustive over `NamedErrorCode` and carries **no `default:`**.
 * That is the whole point of the obligation: a `default` would silently absorb
 * a thirteenth code and the compiler would say nothing, which is precisely the
 * failure §1's closed table exists to prevent. The `never` assignment after the
 * switch is what makes an added code a **compile error at this site**.
 *
 * `E_NO_LFS` has a branch here and no check anywhere: it is `run`/`keep`/
 * `drop`'s git-lfs precondition and is **implemented in Phase 5**
 * (phase-3-runner.md's note on step 3.10), so Phase 5 adds a check rather than
 * a vocabulary.
 */
export function explainNamedCode(code: NamedErrorCode): string {
  switch (code) {
    case 'E_NO_STUDY':
      return `Every command resolves a study first: --study DIR, then $MEDIA_LAB_STUDY, then the current directory. The resolved directory must contain ${CONFIG_FILE_NAME}.`;
    case 'E_NO_CREDENTIAL':
      return 'Checked on `run`, except under --dry-run: the preview sends nothing, so the credential is provably unused (contract §1). Export FAL_KEY, or put it in one of contract §12\'s three paths — $MEDIA_LAB_ENV, ~/.config/media-lab/.env, or <toolDir>/.env.';
    case 'E_NO_LFS':
      return 'Checked on `run`, `keep` and `drop` — not the read-only commands. Install `git lfs`; the study\'s inputs and objects are LFS-tracked, and a clone without them is a directory of ~130-byte pointer files.';
    case 'E_ENDPOINT_UNKNOWN':
      return "An arm's `endpoint` matches no descriptor. The descriptor table is the closed list of endpoints this tool can call; adding one is a table row, not a config value.";
    case 'E_PARAM_COLLISION':
      return 'A `params` key is present on both the arm and the subject, or an `output_format` key is in either. The composition is a disjoint union by design, so there is no winner to pick — move the key to one side.';
    case 'E_CAP_OVERRIDE_INVALID':
      return 'A `referenceCapOverride` sits on an arm whose descriptor publishes a cap. An override supplies a number the vendor does not publish; it can never raise a published one.';
    case 'E_KEY_COLLISION':
      return 'Two distinct (armId, subjectId, replicate) triples hash to one requestKey — so two arms would share one cache entry and render the same image in two columns. Change what the arms actually send, not their labels.';
    case 'E_CAP_UNKNOWN':
      return "The endpoint's reference cap is unpublished and the request carries references. Probing cannot settle it, because truncation is silent — supply a `referenceCapOverride` your study has measured, or exclude the arm with --arm.";
    case 'E_CAP_EXCEEDED':
      return 'The request carries more references than the endpoint accepts. Refused before the call, so nothing was billed.';
    case 'E_CONFIG_INVALID':
      return `${CONFIG_FILE_NAME} loads but is not a structurally valid RunConfig — see contract §2 for the shape. A duplicated arm or subject id is reported here too, because after the cross-product the evidence has been erased.`;
    case 'E_INPUT_INVALID':
      return 'An input failed contract §5\'s check — absent, at or under the size floor, an LFS pointer, or bytes that do not match its extension. Run `git lfs pull`; a pointer file would silently produce a wrong key for every cell and generate a whole study from pointer text.';
    case 'E_NOT_CANONICAL':
      return 'A value reaching the requestKey could not be canonicalised (contract §5) — an `undefined`, a non-finite or out-of-band number, a sparse array, or nesting past 64 levels. The message names the value path.';
    default: {
      // **This branch swallows nothing** — it *is* the `never`-exhaustiveness
      // check. The binding below is the whole mechanism: a thirteenth
      // `NamedErrorCode` makes `code` no longer assignable to `never` and this
      // line stops compiling, naming this site. What the obligation forbids is
      // a `default` that returns a generic string, which would absorb the new
      // code silently; this one cannot be reached at runtime while the union
      // and the cases agree, and cannot compile once they do not. It exists
      // only because the repository's TypeScript configuration rejects
      // unreachable statements after the switch (`allowUnreachableCode: false`),
      // which is where the same binding would otherwise live.
      const unreachable: never = code;
      throw new Error(
        `no guidance for named code ${String(unreachable)}. Contract §1's table is closed at twelve ` +
          'codes: a condition without a row is a contract gap to report, never a code to invent.',
      );
    }
  }
}

// ---------------------------------------------------------------------------
// The CLI's seams
// ---------------------------------------------------------------------------

/** Where the CLI's prose goes, and where `-` reads its grades from. */
export interface CliIo {
  /** The command's answer — stdout. */
  out: (message: string) => void;
  /** Diagnostics, warnings and every refusal — stderr. */
  err: (message: string) => void;
  /** Contract §7's route 3: the clipboard, piped in as `grades import -`. */
  readStdin: () => string;
}

/**
 * Injection points, all of them for tests. They exist so **no test reads a
 * credential or touches a network**: the provider is a fake built through
 * contract §8's seam, and the config arrives as a module rather than through
 * `tsx`.
 */
export interface CliSeams {
  /** Forwarded to `loadFalKey`, so a test can point §12's order at a temp directory. */
  credentialOptions?: LoadFalKeyOptions;
  /** Builds the provider from the resolved credential. Defaults to `createFalProvider`. */
  createProvider?: (credentials: string) => Provider;
  /** Replaces the runner, so the exit-status mapping is testable without a run. */
  runImpl?: (options: RunOptions) => Promise<RunSummary>;
  /** Forwarded to `loadRunConfig` in place of the `tsx` importer. */
  importModule?: (url: string) => Promise<unknown>;
}

/** Everything one CLI invocation is parameterised by. */
export interface CliOptions {
  /** `process.argv.slice(2)`. */
  argv: readonly string[];
  /** Defaults to the console and a synchronous read of fd 0. */
  io?: Partial<CliIo>;
  /** Defaults to `process.env`. Read for `$MEDIA_LAB_STUDY` only. */
  env?: Record<string, string | undefined>;
  /** Defaults to `process.cwd()` — the third step of §1's study resolution. */
  cwd?: string;
  seams?: CliSeams;
}

function resolveIo(io: Partial<CliIo> | undefined): CliIo {
  return {
    out: (message: string): void => {
      console.log(message);
    },
    err: (message: string): void => {
      console.error(message);
    },
    readStdin: readStdinSync,
    ...io,
  };
}

/**
 * Reads all of stdin. Synchronous on purpose: the whole CLI is synchronous
 * except for the runner, and a pipe of a few kilobytes of JSONL does not need a
 * stream. `EAGAIN` is what a terminal with no redirect produces, and it becomes
 * a usage error rather than a stack trace.
 */
function readStdinSync(): string {
  try {
    return readFileSync(0, 'utf8');
  } catch (cause) {
    throw new UsageError(
      `could not read stdin (${cause instanceof Error ? cause.message : String(cause)}). ` +
        '`grades import -` reads the clipboard export from stdin — pipe it in, e.g. ' +
        '`pbpaste | media-lab grades import -`.',
    );
  }
}

// ---------------------------------------------------------------------------
// Contract §1 — study resolution
// ---------------------------------------------------------------------------

/** Which of §1's three steps produced the study directory. */
export type StudySource = '--study' | '$MEDIA_LAB_STUDY' | 'the current directory';

/** A resolved study, and the step that produced it — the source is printed on refusal. */
export interface StudyResolution {
  dir: string;
  source: StudySource;
}

/** What {@link resolveStudyDir} is handed. */
export interface ResolveStudyOptions {
  /** The `--study DIR` value, if the command carried one. */
  study?: string;
  /** Defaults to `process.env`; only `$MEDIA_LAB_STUDY` is read. */
  env?: Record<string, string | undefined>;
  /** Defaults to `process.cwd()`. */
  cwd?: string;
}

/**
 * Contract §1's resolution: **`--study DIR`, then `$MEDIA_LAB_STUDY`, then the
 * current working directory**, and the resolved directory must contain
 * `run.config.ts` or this refuses with `E_NO_STUDY` — exit 3.
 *
 * It is the first line of **every** command, including the ones this phase does
 * not implement yet, because §1 scopes `E_NO_STUDY` to "every command".
 *
 * The order is checked rather than merged, and an *empty* `$MEDIA_LAB_STUDY` is
 * treated as unset: an exported-but-empty variable is a shell accident, and
 * resolving it to `''` would silently resolve to the process root rather than
 * falling through to the directory the operator is standing in.
 *
 * The refusal names the source, because "no run.config.ts here" is unhelpful
 * when the directory came from an environment variable the operator forgot was
 * exported — which is the same failure §12 refuses to paper over for the
 * credential.
 */
export function resolveStudyDir(options: ResolveStudyOptions = {}): StudyResolution {
  const env = options.env ?? process.env;
  const fromEnv = env['MEDIA_LAB_STUDY'];

  const candidate: StudyResolution =
    options.study !== undefined && options.study !== ''
      ? { dir: options.study, source: '--study' }
      : fromEnv !== undefined && fromEnv !== ''
        ? { dir: fromEnv, source: '$MEDIA_LAB_STUDY' }
        : { dir: options.cwd ?? process.cwd(), source: 'the current directory' };

  const dir = path.resolve(candidate.dir);
  if (!existsSync(runConfigPath(dir))) {
    throw new MediaLabError(
      'E_NO_STUDY',
      `no ${CONFIG_FILE_NAME} at ${dir} (resolved from ${candidate.source}). A study directory is the ` +
        `one holding ${CONFIG_FILE_NAME}; pass --study DIR, set $MEDIA_LAB_STUDY, or run from inside it.`,
    );
  }

  return { dir, source: candidate.source };
}

// ---------------------------------------------------------------------------
// Flag parsing
// ---------------------------------------------------------------------------

/** What one command accepts. Anything outside it is §1's exit 2. */
interface FlagSpec {
  /** Flags that carry no value. */
  booleans: readonly string[];
  /** Flags that take the next token as their value. */
  values: readonly string[];
  /** Whether `+N` is a legal token — `run` only. */
  allowAddReplicates?: boolean;
}

interface ParsedArgs {
  positionals: string[];
  flags: Set<string>;
  values: Map<string, string>;
  /** `+N`, or `null` when the command carried none. */
  addReplicates: number | null;
}

/**
 * Parses one command's tokens against its spec.
 *
 * Everything unrecognised is a usage error rather than a positional: §1 fixes
 * the surface exactly, and silently swallowing `--dry-runn` would send a run
 * the operator believed was free. A bare `-` is a **positional**, because it is
 * `grades import`'s stdin argument; a bare `--` ends flag parsing, so
 * `keep -- "-why the leading dash"` is possible at all; and `--flag=value` is
 * accepted as a spelling of `--flag value` rather than as a second flag.
 *
 * **A boolean flag given a value is a usage error, never a silent accept** —
 * contract §1, in its own words: "A boolean flag does **not** accept `=value`:
 * `--retry-refused=false` is a usage error and exits 2, rather than being read
 * as `--retry-refused` and silently inverting the default that stops a
 * permanently-refusing cell re-paying its ceiling on every run." It is a
 * *spend* rule, not a parsing preference: matching the name and discarding the
 * `=false` turns retries **on**, re-attempting every key §9 marked
 * `refusalExhausted`. The `=` spelling is supported for `--study`, so an
 * operator who learns it there will try it here, and the value is rejected
 * whatever it says — `=true` is refused exactly like `=false`, because §1 bars
 * the *form*, and a parser that read the value would have to agree with the
 * operator about what "false" means.
 *
 * **`-n N` and `+N` together are refused here too**, by
 * {@link requireOneReplicateFlag} — in the parser, alongside every other
 * flag-level usage error, and therefore **before the study is resolved**. That
 * ordering is the one this file already uses and is deliberate on both sides:
 * flag errors (an unknown flag, a missing value, a boolean given `=value`) are
 * decidable from the tokens alone and refuse immediately, while the
 * *positional* check deliberately runs **after** study resolution so that
 * `run extra` outside a study reports `E_NO_STUDY` like every other command.
 * A conflict between two flags is the first kind, not the second.
 */
function parseArgs(tokens: readonly string[], spec: FlagSpec): ParsedArgs {
  const parsed: ParsedArgs = {
    positionals: [],
    flags: new Set<string>(),
    values: new Map<string, string>(),
    addReplicates: null,
  };

  let endOfFlags = false;

  for (let index = 0; index < tokens.length; index += 1) {
    const token = tokens[index] ?? '';

    if (endOfFlags) {
      parsed.positionals.push(token);
      continue;
    }
    if (token === '--') {
      endOfFlags = true;
      continue;
    }

    const equals = token.indexOf('=');
    const attached = token.startsWith('-') && equals > 0;
    const name = attached ? token.slice(0, equals) : token;

    if (spec.booleans.includes(name)) {
      if (attached) {
        const consequence = consequenceOf(name);
        throw new UsageError(
          `${name} takes no value, but was given '${token.slice(equals + 1)}'. It is a switch: pass ` +
            `${name} to turn it on and omit it to leave it off. ${name}=false would otherwise read as ` +
            'the flag being present, which is the opposite of what it says.' +
            (consequence === '' ? '' : ` ${consequence}`),
        );
      }
      parsed.flags.add(name);
      continue;
    }

    if (spec.values.includes(name)) {
      const value = attached ? token.slice(equals + 1) : tokens[index + 1];
      if (value === undefined || (!attached && value.startsWith('-') && value !== '-')) {
        throw new UsageError(`${name} needs a value. See --help for the surface contract §1 fixes.`);
      }
      if (value === '') {
        // An empty value is a shell accident — `--study "$UNSET"`. Falling
        // through to the next resolution step would silently run against a
        // different study than the operator named, which for `run` is a whole
        // study's worth of cache misses.
        throw new UsageError(`${name} was given an empty value. See --help.`);
      }
      parsed.values.set(name, value);
      if (!attached) index += 1;
      continue;
    }

    if (spec.allowAddReplicates === true && token.startsWith('+')) {
      parsed.addReplicates = requirePositiveInteger(token.slice(1), '+N');
      continue;
    }

    if (token.startsWith('-') && token !== '-') {
      throw new UsageError(`unknown flag ${token}. See --help for the surface contract §1 fixes.`);
    }

    parsed.positionals.push(token);
  }

  if (spec.allowAddReplicates === true) requireOneReplicateFlag(parsed);

  return parsed;
}

/**
 * Contract §1, amended 2026-08-16: "**`-n N` and `+N` together are a usage
 * error, exit 2.** One is a target and the other a delta, so neither is a
 * special case of the other, and the difference between them is the whole cost
 * of a run — `run -n 8 +2` could mean *ensure eight* or *add two*. Letting one
 * silently win is precisely the class of ambiguity this document exists to
 * remove; refusing costs the operator one retyped command."
 *
 * This unit reported the gap and previously carried the combination as
 * *undefined* — accepting it, and letting whichever flag `run.ts` looked at
 * first decide the bill. §1 now settles it, so the acceptance is gone.
 *
 * The check runs at the end of {@link parseArgs} rather than per token, so
 * **either order refuses**: `run -n 8 +2` and `run +2 -n 8` are the same
 * mistake and get the same answer.
 *
 * **The message is the whole value of refusing.** A bare "cannot be combined"
 * leaves the operator to guess which flag expresses what they meant, and the
 * two guesses cost different amounts of money. So it names both flags, says
 * which is the target and which the delta, and then says which single flag to
 * retype for each of the two intents — §1's own reasoning, in the place the
 * operator actually reads.
 */
function requireOneReplicateFlag(parsed: ParsedArgs): void {
  if (parsed.addReplicates === null || !parsed.values.has('-n')) return;

  const target = parsed.values.get('-n') ?? '';
  const delta = String(parsed.addReplicates);

  throw new UsageError(
    `-n ${target} and +${delta} cannot be given together (contract §1). They are not two spellings of ` +
      `one number: -n ${target} is a target — ensure ${target} replicates exist in total, counting from ` +
      `0 — while +${delta} is a delta, adding ${delta} more beyond the run's existing frontier. ` +
      `Neither is a special case ` +
      `of the other, and the difference between them is the whole cost of a run: 'run -n ${target} ` +
      `+${delta}' could mean ensure ${target} or add ${delta}, and no reading may be picked for you. ` +
      `Retype it with exactly one of them: use -n N to bring the study up to N replicates in total, or ` +
      '+N to add N more on top of whatever is already there.',
  );
}

/**
 * What silently accepting `<flag>=value` would have *cost*, per flag — contract
 * §1's own reason for the refusal, carried in the message rather than only in a
 * comment.
 *
 * The reason belongs next to the number because the number alone does not
 * survive a rewrite: this is the one defect in this phase that actually
 * shipped, and it shipped as a parser that matched the flag name and dropped
 * the `=false`. §1 names the consequence for `--retry-refused` explicitly —
 * being "read as `--retry-refused` and silently inverting the default that
 * stops a permanently-refusing cell re-paying its ceiling on every run" — so an
 * operator who hits this is told what the accepted spelling would have spent,
 * and a later editor cannot trim the sentence without failing a test.
 *
 * A flag with no entry gets the empty string rather than an invented
 * consequence: §1 states the money reason for `--retry-refused` and a
 * correctness one for `--dry-run`, and there is nothing to say for a flag whose
 * inversion costs neither.
 */
function consequenceOf(flag: string): string {
  switch (flag) {
    case '--retry-refused':
      return (
        'Read as the flag being present, --retry-refused=false would invert the default that stops a ' +
        'permanently-refusing cell re-paying its full refusal ceiling on every run, forever ' +
        '(contract §1, §9) — real spend, on every later run, for a cell that will refuse again.'
      );
    case '--dry-run':
      return (
        'Read as the flag being present, --dry-run=false would turn a run the operator meant to send ' +
        'into a preview that sends nothing (contract §1) — no spend, but no images either, and a run ' +
        'they believe happened.'
      );
    default:
      return '';
  }
}

/**
 * A decimal count. The `/^\d+$/` gate comes first because `Number()` alone
 * accepts `0x10`, `1e3`, `.5` and leading whitespace — so `+0x10` would silently
 * become sixteen paid replicates rather than a rejected typo.
 */
function requirePositiveInteger(value: string, label: string): number {
  if (!/^\d+$/u.test(value) || Number(value) < 1) {
    throw new UsageError(`${label} needs a positive decimal integer, not '${value}'.`);
  }
  return Number(value);
}

/**
 * `--max-calls` accepts **0** as well as any positive integer. Zero is a
 * meaningful ceiling — resolve the whole cross-product, start nothing, print
 * the remainder — and refusing it would be inventing a floor §1 does not fix.
 */
function requireCeiling(value: string): number {
  const parsed = Number(value);
  if (!/^\d+$/u.test(value) || !Number.isInteger(parsed) || parsed < 0) {
    throw new UsageError(`--max-calls needs a non-negative integer, not '${value}'.`);
  }
  return parsed;
}

function requirePositionals(
  parsed: ParsedArgs,
  expected: { count: number; label: string },
): string[] {
  if (parsed.positionals.length < expected.count) {
    throw new UsageError(`missing argument: ${expected.label}. See --help.`);
  }
  if (parsed.positionals.length > expected.count) {
    throw new UsageError(
      `unexpected argument '${parsed.positionals[expected.count] ?? ''}'. See --help.`,
    );
  }
  return parsed.positionals;
}

// ---------------------------------------------------------------------------
// `main`
// ---------------------------------------------------------------------------

/**
 * Whether this invocation is asking for the help text.
 *
 * Scoped to the command position rather than scanned across the whole of
 * `argv`, so `--help` stays reachable where it is meant and stops shadowing the
 * arguments it is not: a scan would make `keep --help` unreachable (it would
 * print help instead of the Phase-5 notice), would swallow a file *named*
 * `--help` after `grades import`, and would print help for `run --arm --help`
 * where §1 wants exit 2 for a flag given no value.
 */
function wantsHelp(argv: readonly string[]): boolean {
  const head = argv[0] === 'grades' ? argv.slice(0, 3) : argv.slice(0, 2);
  return head.includes('--help');
}

/** One CLI invocation. Returns a status; it never calls `process.exit`. */
export async function main(options: CliOptions): Promise<ExitCodeValue> {
  const io = resolveIo(options.io);

  if (wantsHelp(options.argv)) {
    io.out(HELP);
    return ExitCode.Success;
  }

  if (options.argv.length === 0) {
    io.err(HELP);
    io.err('');
    io.err('missing command.');
    return ExitCode.Usage;
  }

  try {
    return await dispatch(options, io);
  } catch (cause) {
    return report(cause, io);
  }
}

/**
 * Contract §1's command table. `sheet` is Phase 4; `keep`, `drop` and `log` are
 * Phase 5 — they dispatch, resolve a study like every other command, and then
 * say so. There is no `default:` fallthrough into "maybe it was a flag": an
 * unrecognised first token is a usage error.
 */
async function dispatch(options: CliOptions, io: CliIo): Promise<ExitCodeValue> {
  const [command, ...rest] = options.argv;

  switch (command) {
    case 'run':
      return await commandRun(options, io, rest);
    case 'show':
      return commandShow(options, io, rest);
    case 'grades':
      return commandGrades(options, io, rest);
    case 'sheet':
      return notImplemented({ command: 'sheet', phase: 4, spec: SHEET_SPEC }, options, io, rest);
    case 'keep':
      return notImplemented({ command: 'keep', phase: 5, spec: WHY_SPEC }, options, io, rest);
    case 'drop':
      return notImplemented({ command: 'drop', phase: 5, spec: WHY_SPEC }, options, io, rest);
    case 'log':
      return notImplemented({ command: 'log', phase: 5, spec: STUDY_ONLY_SPEC }, options, io, rest);
    default:
      throw new UsageError(
        `unknown command '${String(command)}'. Contract §1 fixes the surface at run, sheet, show, ` +
          'grades import, keep, drop and log. See --help.',
      );
  }
}

const STUDY_ONLY_SPEC: FlagSpec = { booleans: [], values: ['--study'] };
const SHEET_SPEC: FlagSpec = { booleans: ['--blind'], values: ['--study'] };
const WHY_SPEC: FlagSpec = STUDY_ONLY_SPEC;
const RUN_SPEC: FlagSpec = {
  booleans: ['--dry-run', '--retry-refused'],
  values: ['-n', '--arm', '--max-calls', '--study'],
  allowAddReplicates: true,
};

function study(options: CliOptions, parsed: ParsedArgs): StudyResolution {
  const flag = parsed.values.get('--study');
  return resolveStudyDir({
    ...(flag === undefined ? {} : { study: flag }),
    ...(options.env === undefined ? {} : { env: options.env }),
    ...(options.cwd === undefined ? {} : { cwd: options.cwd }),
  });
}

// ---------------------------------------------------------------------------
// `run`
// ---------------------------------------------------------------------------

/**
 * `run [-n N] [+N] [--arm a,b] [--max-calls N] [--dry-run] [--retry-refused]`.
 *
 * Two preconditions, in §1's order: the study, then the credential.
 * `E_NO_CREDENTIAL` is checked **on `run` and on no other command**, and §1's
 * row is now scoped: "`run`, **except under `--dry-run`** — the preview sends
 * nothing, so the credential is provably unused, and refusing there makes the
 * one spend-free command the one a new operator cannot run."
 *
 * **Only the credential is carved out, and the ordering stays honest.** A dry
 * run still resolves its study and can still exit 3 with `E_NO_STUDY`; it still
 * loads the config and can still exit 3 with any of §2's named load-time codes;
 * and it still validates the whole cross-product and can still exit 3 with
 * `E_KEY_COLLISION`, `E_CAP_UNKNOWN`, `E_CAP_EXCEEDED` or `E_NOT_CANONICAL`.
 * Everything §1 requires of a dry run fires; the one check skipped is the one
 * whose subject the dry run provably never touches.
 *
 * The provider is not constructed either — there is no credential to construct
 * it from. `run.ts` returns before dispatch under `--dry-run` and never reads
 * `options.provider`, so the seam is filled with {@link previewProvider}, whose
 * two methods throw. That is deliberate: a future `run.ts` that reached for the
 * network on a preview would fail loudly here rather than sending an
 * unauthenticated request the operator was told cost nothing.
 */
async function commandRun(
  options: CliOptions,
  io: CliIo,
  tokens: readonly string[],
): Promise<ExitCodeValue> {
  const parsed = parseArgs(tokens, RUN_SPEC);

  // The study is resolved **before** the positional check, so "the first line
  // of every command" is true of `run` too: `run extra` outside a study reports
  // `E_NO_STUDY` like every other command rather than a usage error, and the
  // three read-only commands below do the same.
  const resolved = study(options, parsed);
  requirePositionals(parsed, { count: 0, label: 'none' });
  io.err(`study: ${resolved.dir} (from ${resolved.source})`);

  const seams = options.seams ?? {};
  const dryRun = parsed.flags.has('--dry-run');
  // Contract §1's carve-out: under `--dry-run` the credential is neither read
  // nor needed, so `loadFalKey` is not called at all — not called and its throw
  // swallowed, which would leave the resolution order's own diagnostics running
  // over a preview that has no use for them.
  const provider = dryRun
    ? previewProvider()
    : (seams.createProvider ?? defaultProvider)(loadFalKey(seams.credentialOptions ?? {}));

  const replicates = parsed.values.get('-n');
  const maxCalls = parsed.values.get('--max-calls');
  const runner = seams.runImpl ?? run;

  const summary = await runner({
    studyDir: resolved.dir,
    provider,
    ...(replicates === undefined ? {} : { replicates: requirePositiveInteger(replicates, '-n') }),
    ...(parsed.addReplicates === null ? {} : { addReplicates: parsed.addReplicates }),
    ...(parsed.values.has('--arm') ? { arms: parseArmIds(parsed.values.get('--arm') ?? '') } : {}),
    ...(maxCalls === undefined ? {} : { maxCalls: requireCeiling(maxCalls) }),
    dryRun,
    retryRefused: parsed.flags.has('--retry-refused'),
    ...(seams.importModule === undefined ? {} : { importModule: seams.importModule }),
    logger: {
      log: io.out,
      warn: io.err,
      error: io.err,
    },
  });

  // Contract §1's status is computed **before** anything is printed. The cost
  // line below reads the manifest back, and `readManifest` throws on a real
  // fault (an `EACCES`, or a manifest that is an LFS pointer); letting that
  // escape would replace the run's real folded status with a generic exit 1 and
  // tell the operator a run whose objects are all on disk had failed.
  const status = decideRunExitStatus(summary);
  printRunSummary(summary, resolved.dir, io);
  return status;
}

/** The real provider, reached only from here — the barrel never re-exports `fal.ts`. */
function defaultProvider(credentials: string): Provider {
  return createFalProvider({ credentials });
}

/**
 * The `Provider` a `--dry-run` is handed: one that cannot send anything.
 *
 * Contract §1's carve-out rests on "the preview sends nothing", and this is
 * that claim made mechanical rather than asserted in prose. No credential was
 * read, so there is nothing to authenticate with; if the runner ever reached
 * for either method on a preview, this throws instead of quietly issuing an
 * unauthenticated request. The message names the contract, because the fault
 * would be in the caller and not in this seam.
 */
function previewProvider(): Provider {
  const refuse = (what: string): never => {
    throw new Error(
      `--dry-run tried to ${what}. Contract §1 and §3: a preview sends nothing, allocates no runId and ` +
        'writes no manifest — no credential was read, so there is nothing to send it with.',
    );
  };

  return {
    upload: (): Promise<string> => refuse('upload a reference'),
    submit: (): never => refuse('submit a generation request'),
  };
}

/**
 * `--arm a,b`. An empty list is a usage error rather than "every arm": the
 * operator asked for a restriction, and silently running the whole study would
 * be the expensive interpretation of a typo.
 */
function parseArmIds(raw: string): string[] {
  const ids = raw
    .split(',')
    .map((id) => id.trim())
    .filter((id) => id !== '');
  if (ids.length === 0) {
    throw new UsageError("--arm needs at least one arm id, e.g. --arm 'gpt-image-2,flux-flash'.");
  }
  return ids;
}

/**
 * Contract §1's status rule, **decided on the fold**.
 *
 * - Any folded `refused`/`rate-limited`/`error` is exit 1, and that **takes
 *   precedence over a ceiling truncation**.
 * - A truncation alone is exit 0, with the remainder printed by the runner.
 * - A cell that failed once and succeeded on retry does not count: `failed` is
 *   already the folded count, and §6's first fold exception keeps an `ok` from
 *   being superseded by a later failure.
 *
 * `unrecordedFailures` is tested here as well, and the disjunct is **deliberate
 * defence in depth rather than the place the invariant lives**. `run.ts` now
 * computes `RunSummary.failed` as the folded count *plus* `unrecordedFailures`,
 * so the second disjunct is already implied by the first; the requirement
 * itself belongs upstream, at the seam the contract calls the money path. It is
 * kept because the consequence of a future `run.ts` regression here is the
 * worst one this unit can produce: those cells were **billed** and could not be
 * written to the manifest at all, so they appear in no fold, and reporting
 * success for them would tell the operator a run was clean when it was not —
 * the next run re-issues and re-pays with the failure still invisible.
 *
 * **`skippedRefusalExhausted` is the third disjunct, and for the same reason as
 * the second.** Contract §6 now rules that "a key skipped for
 * `refusalExhausted` still gets a record" — `outcome: "refused"`,
 * `attempts: 0`, `refusalExhausted: true`, `costUsd: null` — for the same
 * reason a cache hit does: without it "a study every cell of which is
 * permanently refusing writes an empty manifest, renders an empty sheet, and
 * **exits 0**". Those keys therefore fold as `refused` and are *already* inside
 * `summary.failed`, so the disjunct is implied rather than load-bearing — it is
 * kept because the state it guards is the one §6 amended the contract to
 * prevent, and a writer regression there would restore exactly that silent
 * exit 0. `skipped > 0` with `failed === 0` is unreachable under §6, so the
 * disjunct can never disagree with the fold.
 *
 * It is a **status** disjunct only. The printed line never adds the skip count
 * to the failure count: they are one set of keys seen from two sides, and the
 * count is what an operator decides a re-run on.
 */
export function decideRunExitStatus(summary: RunSummary): ExitCodeValue {
  if (
    summary.failed > 0 ||
    summary.unrecordedFailures > 0 ||
    summary.skippedRefusalExhausted > 0
  ) {
    return ExitCode.PartialFailure;
  }
  return ExitCode.Success;
}

/**
 * What the run did, in one block — including what it cost.
 *
 * The cost is read back through `readManifest`/`summariseCost` rather than
 * carried on the summary, because §6's **two different nulls** are a property
 * of the records: a `cached` row contributes 0 and is free, while an `ok` row
 * with a null cost is a real charge whose amount the vendor did not report.
 * Printing those as one number would understate a bill.
 */
function printRunSummary(summary: RunSummary, studyDir: string, io: CliIo): void {
  if (summary.dryRun) {
    io.out('dry run: nothing was sent, no runId was allocated and no manifest was written.');
    return;
  }

  const runId = summary.runId;
  // The unrecorded count is a **subset** of `failed`, not a second number to
  // add to it: `run.ts` folds it in. It is named inline so a reader is never
  // tempted to sum the two lines.
  const unrecorded =
    summary.unrecordedFailures > 0
      ? ` (${String(summary.unrecordedFailures)} of them with no manifest record)`
      : '';
  io.out(
    `run ${runId ?? '(none)'}: ${String(summary.generated)} generated, ${String(summary.cached)} cached, ` +
      `${String(summary.failed)} failed${unrecorded}, ${String(summary.remaining)} not started.`,
  );

  // Contract §6: a key skipped as `refusalExhausted` now **records a row**
  // (`outcome: "refused"`), so it is already inside `failed` above and inside
  // §1's fold — which is what makes a study of permanently-refusing cells exit
  // 1 rather than 0. It is named here as a *subset*, never as a fifth number
  // beside the four: printing it as an additional count would report one set of
  // keys twice and make the line's own arithmetic wrong.
  if (summary.skippedRefusalExhausted > 0) {
    io.out(
      `      ${String(summary.skippedRefusalExhausted)} of those failures were keys skipped as ` +
        'refusalExhausted — recorded, counted once in `failed`, and never called. Pass --retry-refused ' +
        'to attempt them again.',
    );
  }

  if (runId !== null) {
    try {
      const cost = summariseCost(readManifest(studyDir, runId, { warn: io.err }));
      // Contract §6 defines all four states and keeps them apart, and so does
      // this line: "Unknown cost counts only rows that were billed and whose
      // price is unknown — an `ok` or an `accepted: true` failure with
      // `costUsd: null`. A `cached` row contributes 0 and is never unknown; an
      // `accepted: false` refusal cost nothing and is likewise not unknown."
      // **None is collapsed into another**: each has a different remedy, and
      // merging any two either invents spend that never happened or hides
      // spend that did. A rate-limit storm alone can produce dozens of
      // unbilled rows, which folded into `unknownCostCount` would read as
      // dozens of unknown charges on a run fal charged nothing for.
      io.out(
        `cost: $${cost.totalUsd.toFixed(4)} billed and reported; ` +
          `${String(cost.unknownCostCount)} row(s) billed with the amount unreported (real spend of ` +
          `unknown size); ${String(cost.unbilledCount)} row(s) provably not charged; ` +
          `${String(cost.cachedCount)} cache hit(s), free.`,
      );
      // **No over-reporting caveat is printed, and adding one back would be
      // false.** An earlier annotation warned that the total priced every
      // attempt including unbilled ones; contract §6 now rules "`costUsd` is
      // `null` on any non-`ok` attempt unless `billableUnits` is present",
      // which fixes that at the writer rather than in a footnote. A warning
      // about a defect that no longer exists teaches an operator to distrust a
      // number that is now correct, which is its own way of losing money.
    } catch (cause) {
      // A cosmetic read must never decide §1's status, and the status is
      // already computed by the time this runs.
      io.err(
        `the run's cost could not be totalled: ${cause instanceof Error ? cause.message : String(cause)}. ` +
          'The run itself is unaffected — its objects and manifest records are on disk, and the exit ' +
          'status above was decided on the fold, not on this read.',
      );
    }
  }

  if (summary.unrecordedFailures > 0) {
    io.err(
      `${String(summary.unrecordedFailures)} of those failures could not be recorded in the manifest at ` +
        'all. If a call was made for them it was billed and there is no record of it.',
    );
  }
}

// ---------------------------------------------------------------------------
// `show` — step 3.9
// ---------------------------------------------------------------------------

/**
 * `show <requestKey>`, defined on the **cross-run** fold (contract §6):
 * `readManifest(studyDir)` with no `runId`, then `foldManifest`.
 *
 * The cross-run form is what makes `show` a recovery tool — filenames are
 * hashes, so this is how a rejected image is traced back to what produced it
 * (decisions.md §3). §6's two fold exceptions are what keep the answer honest:
 * an `ok` is not replaced by a later failing attempt, and a `cached` row never
 * supersedes a real attempt, so the cost and attempt count printed below are
 * the ones the study actually paid.
 *
 * **A key with no records prints "no records" and exits 0** — contract §1,
 * which now settles this directly: "`show` on a key with no records prints 'no
 * records' and exits **0** — an absent key is an answer, not a failure." A
 * successful query with an empty result is not a failed precondition, and exit
 * 3 is reserved for refusing to start.
 */
function commandShow(options: CliOptions, io: CliIo, tokens: readonly string[]): ExitCodeValue {
  const parsed = parseArgs(tokens, STUDY_ONLY_SPEC);
  const resolved = study(options, parsed);
  const [requestKey = ''] = requirePositionals(parsed, { count: 1, label: '<requestKey>' });

  const folded = foldManifest(readManifest(resolved.dir, undefined, { warn: io.err }));
  const record = folded.get(requestKey);

  if (record === undefined) {
    io.out(
      `no records for requestKey ${requestKey} in ${resolved.dir}. Every run's manifest was read; ` +
        'the key may belong to another study, or to a run whose manifest was never written (a --dry-run writes none).',
    );
    return ExitCode.Success;
  }

  for (const line of describeRecord(record, resolved.dir)) io.out(line);
  return ExitCode.Success;
}

/**
 * Whether this record is one of contract §6's **two synthetic rows** — a
 * `cached` hit, or a key skipped because §9 marked it `refusalExhausted`.
 *
 * §6 gives them one shared shape: "A `cached` row and a `refusalExhausted` skip
 * row each carry `accepted: false`, `ms: 0` and `error: null` — no request was
 * made, so no wall-clock is attributable and nothing was billed." The skip row
 * is additionally `outcome: "refused"`, `attempts: 0`, `refusalExhausted: true`,
 * `costUsd: null`, and §6 is explicit that it "is not a `cached` row and must
 * not fold as one".
 *
 * It is detected on `attempts === 0` rather than on the outcome alone, because
 * `refused` is also the ordinary outcome of a real, attempted refusal — which
 * carries a message in `error` and may well have been billed.
 */
function isSyntheticRow(record: ManifestRecord): boolean {
  return record.outcome === 'cached' || (record.outcome === 'refused' && record.attempts === 0);
}

/**
 * §6's four cost states, kept apart at the point of printing — the same
 * discipline {@link printRunSummary} applies to the run total.
 *
 * A null `costUsd` means four different things and one rendering for all four
 * would be a lie in three of them: a cache hit is free, an unattempted skip was
 * never billed, an unaccepted attempt cost nothing, and an accepted row with no
 * price is **real spend of unknown size**. "(not reported)" reads as that last
 * one, so it is now reserved for it.
 */
function describeCost(record: ManifestRecord): string {
  if (record.costUsd !== null) return String(record.costUsd);
  if (record.outcome === 'cached') return '$0.0000 (cache hit — free, and never counted as unknown; §6)';
  if (record.accepted === true) {
    return '(billed, amount unreported — real spend of unknown size; §6)';
  }
  return '(nothing billed — the request was never accepted into the queue; §6)';
}

/** One record as printed prose, including the object's path — a DoD line. */
function describeRecord(record: ManifestRecord, studyDir: string): string[] {
  const file = typeof record.file === 'string' ? record.file : '';
  const absolute = file === '' ? '(no file field)' : path.join(studyDir, file);
  const present = file !== '' && existsSync(absolute);
  const synthetic = isSyntheticRow(record);

  const lines = [
    `requestKey:       ${String(record.requestKey)}`,
    `outcome:          ${String(record.outcome)}`,
    `run:              ${String(record.runId)}`,
    `arm / subject:    ${String(record.armId)} / ${String(record.subjectId)}`,
    `replicate:        ${String(record.replicate)}`,
    `endpoint:         ${String(record.endpoint)}`,
    `seed:             ${record.seed === null ? 'n/a (descriptor carries no seed)' : String(record.seed)}`,
    `attempts:         ${String(record.attempts)}`,
    `accepted:         ${String(record.accepted)}`,
    `billableUnits:    ${record.billableUnits === null ? '(not reported)' : String(record.billableUnits)}`,
    `costUsd:          ${describeCost(record)}`,
    // §6: "`error` is `null` on every `ok` and every `cached` row, without
    // exception", which is what makes `error !== null` a usable failure
    // predicate. So a null here is printed as the *absence of a fault*, never
    // as a missing or unreported field — the wording an earlier draft used for
    // an unreported cost, which would have made the predicate read as
    // "unknown" at exactly the rows where it is known.
    `error:            ${record.error === null ? '(none — this row records no fault; §6)' : String(record.error)}`,
    `ms:               ${String(record.ms)}${synthetic ? ' (no request was made, so no wall-clock is attributable; §6)' : ''}`,
    `refusalExhausted: ${String(record.refusalExhausted)}`,
    `at:               ${String(record.at)}`,
    `tool / gitSha:    ${String(record.tool)} / ${String(record.gitSha)}`,
    `file:             ${file}`,
    `object:           ${absolute}${present ? '' : ' (absent — deleting an object means it is regenerated and re-paid for)'}`,
    `referenceHashes:  ${JSON.stringify(record.referenceHashes)}`,
    `params:           ${JSON.stringify(record.params)}`,
    `prompt:           ${String(record.prompt)}`,
  ];

  // The skip row is a shape `show` never rendered before §6 added it, and read
  // without a note it is a flat contradiction: an outcome of `refused` beside
  // zero attempts, zero milliseconds and no error at all. The line says what
  // that row *is* and what to do about it, so the operator does not read it as
  // a corrupt record for a cell that was never called.
  if (record.outcome === 'refused' && record.attempts === 0) {
    lines.push(
      'note:             this key was skipped before any call because §9 had marked it refusalExhausted. ' +
        'Nothing was sent and nothing was billed; §6 records the row anyway so a study of permanently ' +
        'refusing cells cannot render an empty sheet and exit 0. Pass --retry-refused to attempt it again.',
    );
  }

  return lines;
}

// ---------------------------------------------------------------------------
// `grades import` — step 3.9
// ---------------------------------------------------------------------------

/**
 * `grades import <file|->`, merging last-wins per `requestKey` into the
 * **study-level** `out/grades.jsonl` (contract §4, §7). Reading the input —
 * stdin for `-`, the file otherwise — is this module's job, which is what makes
 * contract §7's routes 2 and 3 one merge rather than two.
 *
 * **The skipped-line count is reported per source, never as one total.**
 * `GradesImportResult.unreadable` sums the lines skipped in the import *and* in
 * the store, so a grader pasting two lines can be told "3 line(s) skipped" with
 * no way to see that two of them are pre-existing damage to a file holding
 * 1.5–2 hours of work. The import's own share is recomputed here with
 * `parseGrades` over the same text, and the remainder is attributed to the
 * store — the two are different problems with different remedies.
 */
function commandGrades(options: CliOptions, io: CliIo, tokens: readonly string[]): ExitCodeValue {
  const [sub, ...rest] = tokens;
  if (sub !== 'import') {
    throw new UsageError(
      `unknown grades subcommand '${String(sub ?? '')}'. Contract §1 fixes one: ` +
        '`media-lab grades import <file|->`.',
    );
  }

  const parsed = parseArgs(rest, STUDY_ONLY_SPEC);
  const resolved = study(options, parsed);
  const [source = ''] = requirePositionals(parsed, { count: 1, label: '<file|->' });

  const text = source === '-' ? io.readStdin() : readExport(source);
  const result = importGrades({
    studyDir: resolved.dir,
    text,
    ...(source === '-' ? {} : { source }),
  });

  for (const warning of result.warnings) io.err(warning);

  const label = source === '-' ? STDIN_SOURCE : source;
  const fromInput = parseGrades(text).warnings.length;
  const fromStore = Math.max(0, result.unreadable - fromInput);
  io.out(
    `grades: merged ${String(result.merged)} key(s) into ${gradesPath(resolved.dir)}; ` +
      `study holds ${String(result.readable)} readable key(s); ` +
      `${String(fromInput)} line(s) unreadable in ${label} and ${String(fromStore)} already unreadable in the store.`,
  );
  return ExitCode.Success;
}

/**
 * Reads the export named on the command line.
 *
 * **An unreadable source is a usage error and exits 2** — contract §1, which
 * now carries it in the exit-2 row itself: "usage error — unknown flag, missing
 * argument, an unreadable `grades import` source". It is not exit 3: §1 scopes
 * `E_INPUT_INVALID` to §5's checks on `run`/`keep`/`drop` and explicitly *not*
 * the read-only commands, and the table is closed at twelve, so there was never
 * a code to reach for. `ENOENT` here therefore becomes exit 2 with a message
 * naming the path — never a raw stack trace.
 *
 * **The conversion is scoped to this read alone**, not to the whole import.
 * `grades.ts` rethrows `ENOTDIR` from the *store* — a study whose `out` is a
 * regular file is broken, not fresh — and wrapping the merge would report that
 * as "no such file: <the export>", naming a file that is perfectly fine and
 * sending the operator to the wrong place entirely.
 *
 * `ENOTDIR` on *this* path is still a usage error: it means a component of the
 * argument the operator typed is not a directory, which is a mistyped path.
 * `EACCES` and `EISDIR` are not converted — the file is there and unreadable,
 * which is not a usage error.
 */
function readExport(file: string): string {
  try {
    return readFileSync(file, 'utf8');
  } catch (cause) {
    const code =
      typeof cause === 'object' && cause !== null && 'code' in cause
        ? String((cause as { code: unknown }).code)
        : '';
    if (code !== 'ENOENT' && code !== 'ENOTDIR') throw cause;

    throw new UsageError(
      `no such file: ${file}. \`grades import\` takes a path to a JSONL export, or \`-\` to read the ` +
        'clipboard from stdin.',
    );
  }
}

// ---------------------------------------------------------------------------
// The commands later phases implement
// ---------------------------------------------------------------------------

interface NotImplemented {
  command: string;
  phase: 4 | 5;
  spec: FlagSpec;
}

/**
 * `sheet` (Phase 4) and `keep`/`drop`/`log` (Phase 5). They are dispatched and
 * their study is resolved — §1 scopes `E_NO_STUDY` to *every* command — and
 * then they say plainly that the binary does not carry them yet.
 *
 * **The status is 2, and the choice is reported.** It is deliberately not
 * exit 3 and carries no named code: exit 3 means a *precondition* failed, and
 * §1's table is closed at twelve codes with no row for "not built yet" — a
 * thirteenth would be inventing contract. It is not 0 or 1 either: 0 would
 * report success for a command that did nothing, which is the one thing a
 * status must never do, and 1 is defined on a run's folded outcome. That leaves
 * 2, §1's "this invocation cannot be served" status, which also keeps the
 * binary inside the four statuses §1 defines rather than inventing a fifth.
 */
function notImplemented(
  target: NotImplemented,
  options: CliOptions,
  io: CliIo,
  tokens: readonly string[],
): ExitCodeValue {
  const parsed = parseArgs(tokens, target.spec);
  study(options, parsed);

  io.err(
    `'${target.command}' is part of contract §1's surface but is not implemented in Phase 3 — it lands ` +
      `in Phase ${String(target.phase)}. Nothing was read or written. This is not one of §1's twelve ` +
      'named codes and not exit 3: exit 3 means a precondition failed, and this is the binary not yet ' +
      'carrying the command.',
  );
  return ExitCode.Usage;
}

// ---------------------------------------------------------------------------
// Turning an error into a status
// ---------------------------------------------------------------------------

/**
 * The single place an error becomes a status.
 *
 * - A `MediaLabError` carries §1's named code and its own exit status, and the
 *   code is **always printed** — §1: "Exit 3 always prints a named code."
 * - A `UsageError` is §1's exit 2. It carries no code, because §1's table
 *   belongs to exit 3.
 * - Anything else is a fault, and it is **exit 1, never exit 3** — contract §1,
 *   which now states it directly: "A fault that is neither a named refusal nor
 *   a usage error exits **1**, never 3, because by the time an unexpected fault
 *   reaches the top the run may already have been billed and exit 3 claims
 *   nothing started." Reporting an unexpected throw as success would be the one
 *   lie that costs money; reporting it as 3 would be the one that hides a bill.
 *
 * That last branch is the one `grades.ts`'s three plain-`Error` paths land in,
 * and the mapping is deliberate rather than a fallthrough: an LFS-pointer grade
 * store (refused *before* any write, because appending would orphan the LFS
 * object holding every verdict in the study), a store that exists and cannot be
 * read (`EACCES`/`EISDIR`/`EIO`), and a short write. **None is exit 3** — §1's
 * table is closed at twelve codes and none covers this file, and a read-only
 * command that got this far did not "refuse to start". None is exit 0 either:
 * every one of them means a grader's verdicts are at risk, which is exactly the
 * silent-data-loss case a zero status would hide. So all three are exit 1. Each
 * arrives carrying an actionable message from `grades.ts` — the message is
 * printed, never a stack trace. Reported as a finding.
 */
function report(cause: unknown, io: CliIo): ExitCodeValue {
  if (isMediaLabError(cause)) {
    io.err(`${cause.code}: ${cause.message}`);
    io.err(explainNamedCode(cause.code));
    return cause.exitCode;
  }

  if (cause instanceof UsageError) {
    io.err(cause.message);
    return ExitCode.Usage;
  }

  io.err(
    `unexpected failure: ${cause instanceof Error ? cause.message : String(cause)}. ` +
      'This is reported as exit 1, not exit 3: exit 3 means the command refused to start, and anything ' +
      'that got this far may already have been billed. Check the run’s manifest before re-running.',
  );
  return ExitCode.PartialFailure;
}

// ---------------------------------------------------------------------------
// The entry point
// ---------------------------------------------------------------------------

/**
 * Whether this module is the process entry — `package.json`'s
 * `bin: {"media-lab": "./dist/cli.js"}`, invoked either by absolute path from
 * the study directory (contract §1) or through the `node_modules/.bin` symlink
 * a package manager materialises for a `bin` entry. Importing the module from a
 * test matches neither and runs nothing.
 *
 * **The comparison is between realpaths.** Node's ESM loader resolves the main
 * module's symlinks before it sets `import.meta.url`, while `path.resolve` does
 * not touch them — so comparing the two directly made the whole entry block
 * dead through the `.bin` symlink, which is the *declared* invocation. The
 * observed failure was the worst possible one: zero output and exit 0, a binary
 * silently reporting success for a command it never ran.
 *
 * Exported so that property is testable rather than asserted in prose.
 */
export function isProcessEntry(entry: string | undefined = process.argv[1]): boolean {
  if (entry === undefined) return false;
  try {
    return pathToFileURL(realpathSync(entry)).href === import.meta.url;
  } catch {
    // A missing or unreadable `argv[1]` is simply not this file.
    return false;
  }
}

/**
 * `process.exitCode` is assigned rather than `process.exit()` called: `exit()`
 * tears the process down without flushing a pipe, so `media-lab show … | less`
 * would lose the answer it just printed.
 */
if (isProcessEntry()) {
  main({ argv: process.argv.slice(2) })
    .then((code) => {
      process.exitCode = code;
    })
    .catch((cause: unknown) => {
      console.error(`media-lab failed unexpectedly: ${String(cause)}`);
      process.exitCode = ExitCode.PartialFailure;
    });
}
