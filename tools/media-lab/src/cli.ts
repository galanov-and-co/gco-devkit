#!/usr/bin/env node
/**
 * The command line — plan step 3.10, plus the `show` half of 3.9, `sheet`
 * (Phase 4) and `keep`/`drop`/`log` and the `git lfs` assert (Phase 5).
 *
 * This is the **only** module that turns an error into an exit status, and the
 * only one that prints contract §1's named codes. Everything under it throws:
 * `MediaLabError` for one of §1's thirteen exit-3 codes, `UsageError` for §1's
 * exit 2. Nothing below this file calls `process.exit`, and nothing in this
 * file does either — {@link main} *returns* a status and the entry point at the
 * bottom assigns `process.exitCode`, so a buffered stdout is never truncated by
 * an exit that races the flush.
 *
 * Four rules shape every command below, and each is a rule about money:
 *
 * 1. **Argv first, then study resolution** (contract §1). Every usage error is
 *    decided from argv alone, *before* the study is resolved: an unknown flag, a
 *    boolean given `=value`, an illegal flag combination, a malformed flag value
 *    and a missing or unexpected positional all exit 2 even in a directory with
 *    no `run.config.ts` — `E_NO_STUDY` describes the environment and cannot be
 *    the answer to a command that was malformed before the environment was
 *    consulted. Study resolution follows and is unchanged: `--study DIR`, then
 *    `$MEDIA_LAB_STUDY`, then the current directory, and the resolved directory
 *    must carry `run.config.ts` or a **well-formed** command exits 3 with
 *    `E_NO_STUDY`. Both halves are money rules: a command that resolved a
 *    *different* study than the operator meant would read the wrong manifests,
 *    or — for `run` — miss every cache entry and re-pay for the whole study.
 *
 *    This rule read "study resolution is the first line of every command",
 *    attributed to §1, until §1 was amended on 2026-08-16 to say the opposite.
 *    It is named here rather than quietly corrected because the four rules below
 *    are what a reader meets before any code, and a false one at the top
 *    outranks every accurate comment beneath it.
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
 * 4. **§1's exit-3 table is closed at thirteen codes.** A condition without a
 *    row is a contract gap to **report**, never a fourteenth code to invent —
 *    three Phase 2 implementers each invented a different answer here and two of
 *    them misreported. {@link explainNamedCode} switches over `NamedErrorCode`
 *    exhaustively with a `never` check and **no `default:` branch**, so the day
 *    §1's table changes the compiler names this site instead of a `default`
 *    silently absorbing the new code.
 *
 *    The count is thirteen rather than twelve because the mechanism worked, not
 *    because it failed. `E_NO_REPO` was added to §1 on 2026-08-16 after Phase 5
 *    found §11 mandating a refusal with no row for it and **reported the gap**,
 *    shipping the interim as a plain error mapped to exit 1. Every "twelve" in
 *    this file, in `errors.ts` and in the suites was corrected in the same
 *    change: a stale count is a claim about a closed table, and a false one
 *    teaches the next reader that the table may be quietly out of date.
 *
 * 5. **A value flag given twice is a usage error, exit 2** (§1, ruled
 *    2026-08-16), enforced in {@link parseArgs} so it holds for every command
 *    and every value flag ever added. One of those flags is a **spend
 *    ceiling**: `--max-calls 2 --max-calls 9` silently last-winning authorises
 *    nine calls, which is the failure the ceiling exists to prevent, arriving
 *    through the parser.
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
 * now ruled and implemented at {@link requireOneReplicateFlag}.
 *
 * **Every command on §1's surface is now implemented**, so the interim
 * "not built yet" status this file used to document and report is gone with the
 * commands that needed it.
 */

import { existsSync, readFileSync, realpathSync } from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

import { CONFIG_FILE_NAME, loadRunConfig, runConfigPath } from './config.js';
import type { RunConfig } from './config.js';
import { loadFalKey } from './env.js';
import type { LoadFalKeyOptions } from './env.js';
import { ExitCode, MediaLabError, isMediaLabError } from './errors.js';
import type { ExitCodeValue, NamedErrorCode } from './errors.js';
import { createFalProvider } from './fal.js';
import { assertGitLfs, drop, keep, log, sanitiseWhy } from './git.js';
import type { GitHelperOptions } from './git.js';
import { STDIN_SOURCE, gradesPath, importGrades, parseGrades } from './grades.js';
import { foldManifest, readManifest, summariseCost } from './output.js';
import type { ManifestRecord } from './output.js';
import { DEFAULT_MAX_CALLS, UsageError, run } from './run.js';
import { MixedFormatBlindError, UnknownRunError, emitSheet } from './sheet.js';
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
  media-lab sheet  <runId> [--blind [--allow-mixed-format]] [--study DIR]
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
  2  usage error — unknown flag, missing argument, an unreadable \`grades import\` source,
     or a value flag given twice (\`--max-calls 2 --max-calls 9\` is refused, never last-wins:
     the ceiling is a spend limit, and silently authorising nine calls is what it exists to stop)
  3  refused to start — a precondition failed; a named code is always printed

E_NO_CREDENTIAL is checked on \`run\` — except under --dry-run, which sends nothing.
E_NO_LFS is checked on \`run\`, \`keep\` and \`drop\` — not on sheet, show, grades import or log,
and not under --dry-run, which writes no object and stages nothing.
E_NO_REPO is checked on \`keep\`, \`drop\` and \`log\`: they are shells over git, so the study
must be inside a repository.

Defaults: --max-calls ${String(DEFAULT_MAX_CALLS)}; concurrency 4 (a constant, not a flag).`;

/**
 * §1's thirteen named codes, in the table's order. Exported so a test can assert
 * the table is **closed** at thirteen and that nothing else is ever printed as
 * one — the list is derived from nothing, because deriving it from a runtime
 * value is exactly how a fourteenth code gets in unnoticed.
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
  'E_NO_REPO',
];

/**
 * One line of operator guidance per named code — **Phase 2's third obligation**.
 *
 * The switch is exhaustive over `NamedErrorCode` and carries **no `default:`**.
 * That is the whole point of the obligation: a `default` would silently absorb
 * a fourteenth code and the compiler would say nothing, which is precisely the
 * failure §1's closed table exists to prevent. The `never` assignment after the
 * switch is what makes an added code a **compile error at this site**.
 *
 * The mechanism has now fired for real, which is why the count reads thirteen.
 * `E_NO_REPO` was ruled into §1 on 2026-08-16 after Phase 5 reported §11's
 * refusal as a gap; adding it to `NamedErrorCode` broke this switch at compile
 * time and named this exact site, which is the behaviour the missing `default:`
 * buys.
 */
export function explainNamedCode(code: NamedErrorCode): string {
  switch (code) {
    case 'E_NO_STUDY':
      return `Every command resolves a study first: --study DIR, then $MEDIA_LAB_STUDY, then the current directory. The resolved directory must contain ${CONFIG_FILE_NAME}.`;
    case 'E_NO_CREDENTIAL':
      return 'Checked on `run`, except under --dry-run: the preview sends nothing, so the credential is provably unused (contract §1). Export FAL_KEY, or put it in one of contract §12\'s three paths — $MEDIA_LAB_ENV, ~/.config/media-lab/.env, or <toolDir>/.env.';
    case 'E_NO_LFS':
      return 'Checked on `run`, `keep` and `drop` — not the read-only commands, and not under --dry-run, which writes no object and stages nothing (contract §1). Install `git lfs`; the study\'s inputs and objects are LFS-tracked, and a clone without them is a directory of ~130-byte pointer files.';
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
    case 'E_NO_REPO':
      return 'Checked on `keep`, `drop` and `log` (contract §11): they are shells over git — the commit is the step (decisions.md §2) — so the study must sit inside a git repository. Run `git init` where the study lives, or point --study at a study inside one. Nothing was staged, committed or restored.';
    default: {
      // **This branch swallows nothing** — it *is* the `never`-exhaustiveness
      // check. The binding below is the whole mechanism: a fourteenth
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
        `no guidance for named code ${String(unreachable)}. Contract §1's table is closed at thirteen ` +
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
  /**
   * Contract §1's `E_NO_LFS` precondition. Defaults to `git.ts`'s
   * {@link assertGitLfs}.
   *
   * **It is a seam because the machine's own state cannot decide the test.**
   * `git-lfs` is installed here (3.7.1, verified 2026-08-16 —
   * phase-5-git-helpers.md's "verified: `git lfs version` fails on this machine"
   * is stale), so a suite that drove the absent case through the real binary
   * would assert nothing at all on this machine and something else again on CI.
   * A test that cannot fail wearing the name of one that can is the exact defect
   * class this plan has hit repeatedly, so the absence is injected and the
   * assertion is on **which commands call this**, not on what the machine has.
   */
  assertLfs?: () => void;
  /**
   * Replaces the three git helpers, so the wiring — argv order, which commands
   * assert LFS, what is handed to each — is testable without a repository.
   * `git.unit.test.ts` builds real repositories for the helpers' own behaviour.
   */
  gitHelpers?: Partial<GitHelpers>;
}

/** The three §11 helpers, as `cli.ts` calls them. */
export interface GitHelpers {
  keep: (options: GitHelperOptions) => void;
  drop: (options: GitHelperOptions) => void;
  log: (options: Omit<GitHelperOptions, 'why'>) => void;
}

/** Everything one CLI invocation is parameterised by. */
export interface CliOptions {
  /** `process.argv.slice(2)`. */
  argv: readonly string[];
  /** Defaults to the console and a synchronous read of fd 0. */
  io?: Partial<CliIo>;
  /**
   * Defaults to `process.env`. Read for §1's `$MEDIA_LAB_STUDY` **and** for
   * §12's two credential inputs, `$FAL_KEY` and `$MEDIA_LAB_ENV` — it is
   * forwarded to `loadFalKey` as its `env`, so an in-process caller can supply
   * or suppress a credential through this seam rather than mutating
   * process-global state. `seams.credentialOptions.env`, where a test sets one,
   * still wins over this.
   */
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
  /**
   * `-n N`, validated and converted here rather than at the call site.
   *
   * **This field exists because `+N` had one and `-n` did not.** `+abc` was
   * refused by the parser while `-n abc` reached a validator below study
   * resolution, so the same typo in the two flags contract §1 spends a
   * paragraph distinguishing was answered with exit 2 and exit 3 in the same
   * directory. Every value flag whose value has a *shape* is now parsed in one
   * place, so being argv-only is structural rather than something three call
   * sites have to remember.
   */
  replicates: number | null;
  /** `--max-calls N`. `0` is meaningful, so `null` is the only absence. */
  maxCalls: number | null;
  /** `--arm a,b`, split and validated. */
  arms: string[] | null;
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
 * **Every usage error this file can decide is decided here**, which is contract
 * §1's rule: "Every usage error is decided from argv alone, before the study is
 * resolved. An unknown flag, a missing positional, and an illegal flag
 * combination are all properties of the command line, so all three exit 2 even
 * in a directory with no `run.config.ts`." That covers four kinds, and all four
 * are refused by this parser or immediately after it, ahead of `study()`:
 *
 * - an **unknown flag**, or a flag given no value — in the token loop below;
 * - a **boolean given `=value`** — in the token loop below;
 * - an **illegal flag combination** (`-n N` with `+N`) — {@link requireOneReplicateFlag};
 * - a **malformed flag value** (`-n abc`, `--max-calls abc`, `--arm ,,,`) —
 *   {@link validateValueFlags};
 * - a **value flag given twice** (`--max-calls 2 --max-calls 9`, `-n 4 -n 8`,
 *   `run +2 +3`, `keep "why" --study a --study b`) — {@link refuseRepeatedFlag},
 *   called from the token loop below and from the `+N` branch.
 *
 * The **positional** check is the same class and is called by each command
 * immediately after this parser returns, before it resolves a study. An earlier
 * design ran it after study resolution so that `run extra` outside a study
 * reported `E_NO_STUDY`; §1 was amended to reject exactly that, because
 * `E_NO_STUDY` describes the environment and cannot be the answer to a command
 * that was malformed before the environment was consulted.
 */
function parseArgs(tokens: readonly string[], spec: FlagSpec): ParsedArgs {
  const parsed: ParsedArgs = {
    positionals: [],
    flags: new Set<string>(),
    values: new Map<string, string>(),
    addReplicates: null,
    replicates: null,
    maxCalls: null,
    arms: null,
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
      if (parsed.values.has(name)) {
        refuseRepeatedFlag(name, parsed.values.get(name) ?? '', value);
      }
      parsed.values.set(name, value);
      if (!attached) index += 1;
      continue;
    }

    if (spec.allowAddReplicates === true && token.startsWith('+')) {
      const addition = requirePositiveInteger(token.slice(1), '+N');
      if (parsed.addReplicates !== null) {
        refuseRepeatedFlag('+N', `+${String(parsed.addReplicates)}`, `+${String(addition)}`);
      }
      parsed.addReplicates = addition;
      continue;
    }

    if (token.startsWith('-') && token !== '-') {
      throw new UsageError(`unknown flag ${token}. See --help for the surface contract §1 fixes.`);
    }

    parsed.positionals.push(token);
  }

  if (spec.allowAddReplicates === true) requireOneReplicateFlag(parsed);
  validateValueFlags(parsed);

  return parsed;
}

/**
 * Validates and converts every value flag whose value has a **shape**, in the
 * parser — so a malformed value is refused from argv alone, before the study is
 * resolved, exactly like an unknown flag or a boolean given `=value`.
 *
 * Contract §1: "Every usage error is decided from argv alone, before the study
 * is resolved. An unknown flag, a missing positional, and an illegal flag
 * combination are all properties of the command line." A flag whose *value* is
 * malformed is the same property of the same command line — `-n abc` is not a
 * number in any directory.
 *
 * **The reason it is here and not at the call site** is the asymmetry that
 * produced the defect: `+N` was validated in this parser and `-n`,
 * `--max-calls` and `--arm` were validated where the runner was invoked, below
 * study resolution. `run +abc` therefore exited 2 and `run -n abc` exited 3, in
 * one directory, for one class of mistake, in the two flags §1 spends a
 * paragraph telling apart. Three call sites cannot be relied on to remember a
 * rule; one parser enforces it for every command that ever adds a value flag.
 *
 * Guarded on presence, not on the command: a flag absent from a command's
 * {@link FlagSpec} has already been refused as unknown by the time this runs,
 * so there is no need to ask which command is parsing.
 */
function validateValueFlags(parsed: ParsedArgs): void {
  const replicates = parsed.values.get('-n');
  if (replicates !== undefined) parsed.replicates = requirePositiveInteger(replicates, '-n');

  const maxCalls = parsed.values.get('--max-calls');
  if (maxCalls !== undefined) parsed.maxCalls = requireCeiling(maxCalls);

  const arms = parsed.values.get('--arm');
  if (arms !== undefined) parsed.arms = parseArmIds(arms);
}

/**
 * Contract §1, ruled 2026-08-16: "**A value flag given twice is a usage error,
 * exit 2** — `run +2 +3`, `run --max-calls 2 --max-calls 9`, `-n 4 -n 8`. Silent
 * last-wins is the same ambiguity as the pair below, and one of these flags is a
 * **spend ceiling**: `--max-calls 2 --max-calls 9` quietly authorising nine calls
 * is the failure the ceiling exists to prevent, arriving through the parser."
 *
 * **It lives in the parser, not at a call site**, for the reason
 * {@link validateValueFlags} already records: a rule three call sites have to
 * remember is a rule that holds until the fourth flag is added. Here it covers
 * every value flag of every command — `--study`, `--arm`, `-n`, `--max-calls`
 * — and every value flag a later phase adds, without that phase knowing the rule
 * exists.
 *
 * `+N` is refused through the same function rather than a parallel one, because
 * §1 names `run +2 +3` in the same breath as its siblings. §1 also notes what
 * the rule repairs: `+N` was *already* validated per token (`+abc +2` refused)
 * while `-n` and `--max-calls` validated only the surviving value, so one of the
 * two flags §1 spends a paragraph telling apart was strictly stricter than the
 * other.
 *
 * **The message names both values and the spend.** "Given twice" alone leaves
 * the operator to guess which one the tool took, and for `--max-calls` the two
 * guesses are two different bills — which is the whole reason §1 refuses rather
 * than picking one.
 */
function refuseRepeatedFlag(name: string, first: string, second: string): never {
  const ceiling =
    name === '--max-calls'
      ? ' This one is the spend ceiling: last-wins here would have quietly authorised ' +
        `${second} calls where you also wrote ${first}, which is precisely the failure the ceiling ` +
        'exists to prevent, arriving through the parser rather than through the runner.'
      : '';

  throw new UsageError(
    `${name} was given twice — '${first}' and then '${second}' — and contract §1 makes that a usage ` +
      'error rather than letting the last one silently win. Two values mean two different commands, ' +
      'and nothing here may pick one for you.' +
      ceiling +
      ` Retype it with exactly one ${name}.`,
  );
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
 * Contract §1's command table, now complete. There is no `default:`
 * fallthrough into "maybe it was a flag": an unrecognised first token is a
 * usage error.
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
      return await commandSheet(options, io, rest);
    case 'keep':
      return commandVerdict({ verdict: 'keep', options, io, tokens: rest });
    case 'drop':
      return commandVerdict({ verdict: 'drop', options, io, tokens: rest });
    case 'log':
      return commandLog(options, io, rest);
    default:
      throw new UsageError(
        `unknown command '${String(command)}'. Contract §1 fixes the surface at run, sheet, show, ` +
          'grades import, keep, drop and log. See --help.',
      );
  }
}

const STUDY_ONLY_SPEC: FlagSpec = { booleans: [], values: ['--study'] };
const SHEET_SPEC: FlagSpec = { booleans: ['--blind', '--allow-mixed-format'], values: ['--study'] };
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

/**
 * What `loadFalKey` is handed: the seam's overrides, plus **this invocation's
 * `env`** — so contract §12's two inputs (`$FAL_KEY` and `$MEDIA_LAB_ENV`) come
 * from the same object §1's `$MEDIA_LAB_STUDY` already comes from.
 *
 * An explicit `credentialOptions.env` still wins: a test that wants to point
 * §12 at an environment other than the invocation's can say so, and nothing
 * else in this function silently overrides a seam.
 */
function credentialOptions(options: CliOptions): LoadFalKeyOptions {
  const seams = options.seams?.credentialOptions ?? {};
  return {
    ...(options.env === undefined ? {} : { env: options.env }),
    ...seams,
  };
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

  // **Contract §1: "Every usage error is decided from argv alone, before the
  // study is resolved."** `run extra` is malformed whatever directory it is
  // typed in, so it exits 2 there too — `E_NO_STUDY` describes the environment
  // and cannot be the answer to a command that was wrong before the environment
  // was consulted. An earlier ordering resolved the study first, which made
  // `sheet --allow-mixed-format` and `sheet` (no `<runId>`) exit differently in
  // the same directory for the same underlying reason.
  //
  // **The argv-only set is complete above this line, and it is closed**:
  // `parseArgs`' unknown-flag and `=value` refusals,
  // {@link requireOneReplicateFlag}, {@link validateValueFlags}, and this
  // `requirePositionals` call. Nothing below can raise a `UsageError`.
  //
  // The enumeration is the audit trail, not a reassurance. An earlier version of
  // this comment said "nothing below it moves: the credential, the config load
  // and the LFS assert all stay behind study resolution, because none of them is
  // decidable from argv" — true of those three, and **silent about `-n`,
  // `--max-calls` and `--arm`**, whose values were still being validated at the
  // `runner({...})` call site below. An auditor hunting exactly that defect
  // would have read it, found it accurate, and moved on. A comment that lists
  // only what is safe is how this stayed invisible, so this one names the
  // closed set instead.
  //
  // **Two things were ahead of those three validations, not one — measured, not
  // read off the source.** With a study present and the credential genuinely
  // absent (`FAL_KEY` unset *and* an empty `HOME`, so §12's
  // `~/.config/media-lab/.env` cannot be a hit), the pre-fix build answered
  // `run -n abc` with `E_NO_CREDENTIAL` and exit 3 — `loadFalKey` sits above the
  // old call site, so it pre-empted them exactly as `study()` did. A measurement
  // that leaves a real `FAL_KEY` in the environment shows exit 2 and suggests
  // otherwise, because §12 short-circuits on an exported key and reads no file.
  //
  // The fix needs no change to the credential path and makes none: moving the
  // validations into the parser puts them ahead of `study()` **and** of
  // `loadFalKey` at once, because the parser runs before either.
  requirePositionals(parsed, { count: 0, label: 'none' });

  const resolved = study(options, parsed);
  io.err(`study: ${resolved.dir} (from ${resolved.source})`);

  const seams = options.seams ?? {};
  const dryRun = parsed.flags.has('--dry-run');

  // Contract §1's `E_NO_LFS`, scoped to `run`, `keep` and `drop` — and **not
  // `run --dry-run`**, whose row says so in as many words: a dry run "writes no
  // object and stages nothing, exactly as the `E_NO_CREDENTIAL` row is scoped".
  // The two carve-outs are therefore read off the same flag, three lines apart,
  // rather than one of them being inferred.
  //
  // For a real run it stays ahead of the credential and of every byte written:
  // `run` writes into `out/objects/`, which §4 makes an LFS pattern, and a run
  // completed without LFS leaves the study's paid objects committable only as
  // pointer files no clone resolves. Refusing here costs nothing; refusing
  // after the calls would cost the run.
  if (!dryRun) assertLfs(options);

  // Contract §1's carve-out: under `--dry-run` the credential is neither read
  // nor needed, so `loadFalKey` is not called at all — not called and its throw
  // swallowed, which would leave the resolution order's own diagnostics running
  // over a preview that has no use for them.
  const provider = dryRun
    ? previewProvider()
    : (seams.createProvider ?? defaultProvider)(loadFalKey(credentialOptions(options)));

  const runner = seams.runImpl ?? run;

  // Every value here was validated and converted by `parseArgs`, above study
  // resolution. Nothing on this call site can raise a usage error any more,
  // which is the property that makes §1's rule structural rather than a habit.
  const summary = await runner({
    studyDir: resolved.dir,
    provider,
    ...(parsed.replicates === null ? {} : { replicates: parsed.replicates }),
    ...(parsed.addReplicates === null ? {} : { addReplicates: parsed.addReplicates }),
    ...(parsed.arms === null ? {} : { arms: parsed.arms }),
    ...(parsed.maxCalls === null ? {} : { maxCalls: parsed.maxCalls }),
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
  // Argv-only, so ahead of study resolution (contract §1).
  const [requestKey = ''] = requirePositionals(parsed, { count: 1, label: '<requestKey>' });

  const resolved = study(options, parsed);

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
    // exception." So a null here is printed as the *absence of a fault*, never
    // as a missing or unreported field — the wording an earlier draft used for
    // an unreported cost, which would have made a known field read as unknown.
    // It is **not** printed as "this row is fine": §6 rules that "`outcome` is
    // the failure predicate, not `error`", and the `outcome:` line above is
    // where a reader gets that answer — the skip row prints `refused` with a
    // null error, and the note at the foot explains it.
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
// `sheet` — steps 4.5, 4.12 and 4.13
// ---------------------------------------------------------------------------

/**
 * `sheet <runId> [--blind]` — emits the review surface for one run.
 *
 * It is read-only over the study's paid artefacts: the manifest is folded, never
 * rewritten, and `out/grades.jsonl` is not opened at all. `manifest.json` (or
 * `manifest.blind.json` plus `blind-key.json`) is rewritten on every
 * invocation; `sheet.html`, `sheet.blind.html` and `viewer.js` are written
 * **only when absent**, so regenerating mid-session cannot clobber a
 * maintainer's local edits.
 *
 * **`--blind` refuses a run whose arms span more than one `outputExt`** unless
 * `--allow-mixed-format` is passed (contract §7). The extension rides in every
 * `<img src>`, so a mixed-format blind page groups its own columns; the tool
 * declines to produce a comparison it cannot make valid, and the flag is how a
 * study accepts the leak knowingly. **The flag without `--blind` is itself a
 * usage error**, decided from argv before anything is read. All of it reaches
 * §1's exit 2, which names each condition.
 *
 * **It exits 0 even when the run holds failed cells**, and that is a reported
 * reading rather than a rule §1 states. §1's exit-1 row is written about a
 * *run*'s folded outcome — "the count is printed" alongside `run`'s summary —
 * and §1 settles the analogous read-only case directly for `show`: "an absent
 * key is an answer, not a failure". A `sheet` that exited 1 because the run it
 * is rendering had a refusal would report the emitter as broken for doing its
 * job, and would do so on exactly the runs a grader most needs the sheet for.
 *
 * **The config is loaded for its arm and subject order only, and a config that
 * no longer loads is a warning rather than a refusal.** The Definition of Done
 * requires non-blind emissions to keep the config's arm order, and the manifest
 * cannot supply it — `run.ts` appends at completion time at concurrency 4, so
 * line order is completion order. But `sheet` reads a study whose config may
 * have been edited into an invalid state since the run, and the objects on disk
 * were still paid for: refusing to render them would make an editing mistake
 * cost the review of a run that already happened. So a failed load falls back
 * to lexicographic order and says so on stderr.
 */
async function commandSheet(
  options: CliOptions,
  io: CliIo,
  tokens: readonly string[],
): Promise<ExitCodeValue> {
  const parsed = parseArgs(tokens, SHEET_SPEC);

  // **Contract §1's synopsis nests the flag — `[--blind [--allow-mixed-format]]`
  // — and its exit-2 row names `--allow-mixed-format` without `--blind` as a
  // usage error.** A flag that reads as meaningful and does nothing is the
  // defect §1 makes `--retry-refused=false` an error to avoid: the operator who
  // passes it believes a guarantee is in force. Here they would believe they had
  // authorised a leak on a page that has no blinding to leak from — and the next
  // time they pass it, on a real blind emission, they would have no reason to
  // expect the refusal they get.
  //
  // Decided from argv alone, and therefore **before** the study is resolved, the
  // config is loaded, or anything is read or written: the combination is wrong
  // whatever is on disk.
  if (parsed.flags.has('--allow-mixed-format') && !parsed.flags.has('--blind')) {
    throw new UsageError(
      '--allow-mixed-format is only meaningful under --blind: it accepts contract §7\u2019s output-format ' +
        'leak in a blind sheet, and a sighted sheet names its arms in its own column heads, so there is ' +
        'nothing for it to admit. Drop the flag, or add --blind.',
    );
  }

  // Argv-only, and therefore beside the flag-combination check above rather
  // than after the study (contract §1). These two are the same class of
  // mistake, and splitting them across study resolution is precisely the
  // inconsistency §1's paragraph was added to end.
  const [runId = ''] = requirePositionals(parsed, { count: 1, label: '<runId>' });

  const resolved = study(options, parsed);
  const seams = options.seams ?? {};
  const config = await loadOrderingConfig(resolved.dir, io, seams.importModule);

  try {
    const result = emitSheet({
      studyDir: resolved.dir,
      runId,
      blind: parsed.flags.has('--blind'),
      allowMixedFormat: parsed.flags.has('--allow-mixed-format'),
      config,
      warn: io.err,
    });

    io.out(
      `sheet ${runId}${result.blind ? ' (blind)' : ''}: ${String(result.itemCount)} cell(s); ` +
        `wrote ${result.written.map((file) => path.basename(file)).join(', ')}` +
        (result.preserved.length === 0
          ? '.'
          : `; left ${result.preserved.map((file) => path.basename(file)).join(', ')} in place.`),
    );
    return ExitCode.Success;
  } catch (cause) {
    // **Contract §1's exit-2 row names both of these conditions directly** — "an
    // argument naming nothing (a `runId` with no run directory)" and "a `sheet
    // --blind` whose arms span more than one `outputExt` without
    // `--allow-mixed-format`". §7 is the pointer for *why* the second one
    // matters, not the authority for its exit status.
    if (cause instanceof UnknownRunError || cause instanceof MixedFormatBlindError) {
      throw new UsageError(cause.message);
    }
    throw cause;
  }
}

/**
 * The study's config, loaded for {@link commandSheet}'s ordering and for
 * nothing else — `null` when it cannot be loaded, with the reason on stderr.
 *
 * Every refusal is swallowed deliberately, including §1's named exit-3 codes:
 * `E_ENDPOINT_UNKNOWN`, `E_PARAM_COLLISION` and `E_CONFIG_INVALID` are all
 * reachable from a config edited after the run, and every one of them would
 * otherwise turn a read-only render of paid objects into a refusal to start.
 * `E_NO_STUDY` cannot arrive here at all — {@link resolveStudyDir} has already
 * established the file exists.
 */
async function loadOrderingConfig(
  studyDir: string,
  io: CliIo,
  importModule: CliSeams['importModule'],
): Promise<RunConfig | null> {
  try {
    const loaded = await loadRunConfig(
      studyDir,
      importModule === undefined ? {} : { importModule },
    );
    return loaded.config;
  } catch (cause) {
    io.err(
      `the study's ${CONFIG_FILE_NAME} could not be loaded, so the sheet's arm and subject order falls ` +
        `back to alphabetical: ${cause instanceof Error ? cause.message : String(cause)}. Every cell the ` +
        'run recorded is still rendered — `sheet` is read-only and the objects on disk were paid for.',
    );
    return null;
  }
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
  // Argv-only, so ahead of study resolution (contract §1). **The positional
  // requirement moves; the read does not.** §1 makes an unreadable source a
  // usage error, but *reading* is not an argv-only decision — hoisting
  // `readExport` would report a missing file before `E_NO_STUDY` in a directory
  // that is not a study at all, and hoisting `io.readStdin()` would change when
  // fd 0 is consumed. Both stay below.
  const [source = ''] = requirePositionals(parsed, { count: 1, label: '<file|->' });

  const resolved = study(options, parsed);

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
 * `E_INPUT_INVALID` to **`run` only** — §11 puts it beyond doubt, "`keep` and
 * `drop` do not run §5's input checks. `E_INPUT_INVALID` is `run`'s alone" — and
 * the table is closed at thirteen, so there was never a code to reach for.
 * `ENOENT` here therefore becomes exit 2 with a message naming the path — never
 * a raw stack trace.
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
// `keep`, `drop` and `log` — Phase 5, contract §11
// ---------------------------------------------------------------------------

/** The three helpers as this file calls them, seams applied. */
function gitHelpers(options: CliOptions): GitHelpers {
  return { keep, drop, log, ...options.seams?.gitHelpers };
}

/** `git.ts`'s io shape, from the CLI's. */
function helperIo(io: CliIo): GitHelperOptions['io'] {
  return { out: io.out, err: io.err };
}

/**
 * `keep "<why>"` and `drop "<why>"` — contract §11's two committing helpers.
 *
 * **The whole order is the point of this function, and every step of it is a
 * rule about a live product repository.** `keep` writes a commit and `drop`
 * additionally discards working-tree state, both inside `nightale`, so nothing
 * here may reach git on a command that was already wrong.
 *
 * 1. **`parseArgs`** — unknown flags, `=value` on a boolean, a value flag given
 *    twice. Argv alone.
 * 2. **The positional count** — `keep` with no `<why>`, or with two. Argv alone,
 *    and therefore **before** `study()`: §1 is explicit that "`E_NO_STUDY`
 *    describes the environment and cannot be the answer to a command that was
 *    malformed before the environment was consulted".
 * 3. **{@link sanitiseWhy}** — §11's commitlint sanitisation, *also* from argv
 *    alone. It is called here rather than left to the helper because it is a
 *    property of the command line and nothing else: a `<why>` commitlint would
 *    abort on is wrong in every directory, and answering it with `E_NO_STUDY`
 *    would misdescribe it exactly as a late positional check would. The helper
 *    sanitises again — it is a pure function of the string, and §11's real
 *    guarantee is *"a sanitisation failure exits 2 before anything is staged"*,
 *    which the helper owns for its own callers and this call reinforces for the
 *    CLI's. The duplication is deliberate and cheap; the ordering is not
 *    retrofittable.
 * 4. **`study()`** — §1's `E_NO_STUDY`, which every command resolves.
 * 5. **The `git lfs` assert** — §1's `E_NO_LFS`, scoped to `run`, `keep` and
 *    `drop`. It sits **after** study resolution and **before** the helper, in
 *    the slot `commandRun` gives `E_NO_CREDENTIAL`. **That ordering is this
 *    implementation's reading, not a line of §1**: §1 fixes only that usage
 *    errors are decided from argv before the study is resolved, and says nothing
 *    about the order of the named preconditions that follow. The reading is that
 *    both are environment capabilities rather than properties of the command, so
 *    both come after the study the command is about. Placing it before `study()`
 *    would answer `keep "why"` typed in the wrong directory with "install git
 *    lfs", which is advice about the machine for a mistake about the study.
 *    Placing it after the helper would be no assert at all — `keep` would have
 *    committed LFS pointer files first.
 * 6. **The helper**, which refuses with `E_NO_REPO` before it stages anything.
 */
function commandVerdict(command: {
  verdict: 'keep' | 'drop';
  options: CliOptions;
  io: CliIo;
  tokens: readonly string[];
}): ExitCodeValue {
  const { verdict, options, io } = command;
  const parsed = parseArgs(command.tokens, WHY_SPEC);
  const [why = ''] = requirePositionals(parsed, { count: 1, label: '"<why>"' });
  // Argv-only, and therefore above `study()` — see step 3 above.
  sanitiseWhy(why);

  const resolved = study(options, parsed);
  io.err(`study: ${resolved.dir} (from ${resolved.source})`);

  assertLfs(options);

  const helpers = gitHelpers(options);
  const helper = verdict === 'keep' ? helpers.keep : helpers.drop;
  helper({ studyDir: resolved.dir, why, io: helperIo(io) });

  return ExitCode.Success;
}

/**
 * `log` — contract §11's join of commits to their runs.
 *
 * **No LFS assert.** §1 scopes `E_NO_LFS` to `run`, `keep` and `drop` and says
 * "**not** the read-only commands"; phase-5-git-helpers.md gives the reason —
 * "a blanket assert makes the offline half of the tool unusable until LFS is
 * installed", and `log` reads git history and manifests without touching one
 * LFS-tracked byte. `E_NO_REPO` still applies: `log` is a shell over `git log`.
 */
function commandLog(
  options: CliOptions,
  io: CliIo,
  tokens: readonly string[],
): ExitCodeValue {
  const parsed = parseArgs(tokens, STUDY_ONLY_SPEC);
  // Argv-only, so ahead of study resolution (contract §1).
  requirePositionals(parsed, { count: 0, label: 'none' });

  const resolved = study(options, parsed);
  gitHelpers(options).log({ studyDir: resolved.dir, io: helperIo(io) });

  return ExitCode.Success;
}

/**
 * Contract §1's `E_NO_LFS` check, for the three commands scoped to it.
 *
 * **`run --dry-run` is carved out, and the carve-out is §1's own text**, not an
 * implementation reading of it: the `E_NO_LFS` row scopes the check to "`run`,
 * `keep`, `drop` — **not** the read-only commands, and **not `run --dry-run`**,
 * which writes no object and stages nothing, exactly as the `E_NO_CREDENTIAL`
 * row is scoped". The two carve-outs share one argument and now one flag read,
 * in {@link commandRun}.
 *
 * An earlier version of this docblock asserted the opposite as fact — that the
 * row "carries no such clause", and that carving it out "would be amending §1
 * from the implementation". §1 was amended by the orchestrator afterwards, which
 * left the claim stale in the worst possible direction: it told the next reader
 * not to make this fix.
 */
function assertLfs(options: CliOptions): void {
  (options.seams?.assertLfs ?? assertGitLfs)();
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
 * table is closed at thirteen codes and none covers this file, and a read-only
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
