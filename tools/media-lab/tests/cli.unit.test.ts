import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import {
  HELP,
  NAMED_CODES,
  decideRunExitStatus,
  explainNamedCode,
  isProcessEntry,
  main,
  resolveStudyDir,
} from '../src/cli.js';
import type { CliOptions } from '../src/cli.js';
import type { ArmConfig, RunConfig, SubjectConfig } from '../src/config.js';
import { ExitCode, MediaLabError } from '../src/errors.js';
import type { NamedErrorCode } from '../src/errors.js';
import { MANIFEST_FILE_NAME, MANIFEST_VERSION } from '../src/output.js';
import type { ManifestRecord } from '../src/output.js';
import type { RunSummary } from '../src/run.js';
import type { Attempt, CallBudget, Provider, ProviderRequest } from '../src/types.js';

/**
 * Step 3.10 and the `show` half of 3.9 — dispatch, flag parsing, study
 * resolution, `--help`, and contract §1's exit-code contract with its thirteen
 * named codes. Phase 4 added `sheet`; Phase 5 adds `keep`, `drop`, `log`, the
 * `git lfs` assert and §1's repeated-value-flag rule.
 *
 * **Nothing here reads a credential or touches a network.** `FAL_KEY` is set to
 * a dummy value for the cases that need one to get past §1's
 * `E_NO_CREDENTIAL` check, and unset for the case that asserts that check; the
 * provider is always a fake built through contract §8's `Provider` seam, and
 * every study is a temporary directory whose PNGs are assembled byte by byte
 * (phase-3-runner.md's QA note: CI checks out LFS pointers, not content).
 *
 * The exit-status assertions are the money path of this unit. A run that really
 * failed reporting success means the operator re-runs and pays twice, so the
 * table below asserts the status is decided on the **folded** outcome and that
 * a failure beats a ceiling truncation.
 */

// ---------------------------------------------------------------------------
// Fixtures — bytes, never files read from the repository
// ---------------------------------------------------------------------------

const PNG_SIGNATURE = Uint8Array.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);

function concat(parts: readonly Uint8Array[]): Uint8Array {
  const total = parts.reduce((sum, part) => sum + part.byteLength, 0);
  const out = new Uint8Array(total);
  let offset = 0;
  for (const part of parts) {
    out.set(part, offset);
    offset += part.byteLength;
  }
  return out;
}

function pngChunk(type: string, data: Uint8Array): Uint8Array {
  const out = new Uint8Array(12 + data.byteLength);
  new DataView(out.buffer).setUint32(0, data.byteLength);
  out.set(Uint8Array.from([...type].map((character) => character.charCodeAt(0))), 4);
  out.set(data, 8);
  return out;
}

/** A PNG over contract §5's 1024-byte floor, so it passes the reference check. */
function makePng(seed = 1): Uint8Array {
  const pixels = new Uint8Array(4096);
  pixels.fill(seed % 251);
  return concat([
    PNG_SIGNATURE,
    pngChunk('IHDR', new Uint8Array(13)),
    pngChunk('IDAT', pixels),
    pngChunk('IEND', new Uint8Array(0)),
  ]);
}

// ---------------------------------------------------------------------------
// Studies on disk
// ---------------------------------------------------------------------------

const temporaries: string[] = [];

function makeDir(prefix: string): string {
  const dir = mkdtempSync(path.join(tmpdir(), prefix));
  temporaries.push(dir);
  return dir;
}

/** A directory carrying `run.config.ts` — contract §1's definition of a study. */
function makeStudy(referenceFiles: readonly string[] = ['in/a.png']): string {
  const dir = makeDir('media-lab-cli-study-');
  writeFileSync(path.join(dir, 'run.config.ts'), 'export default {}\n', 'utf8');
  for (const [index, file] of referenceFiles.entries()) {
    const absolute = path.join(dir, file);
    mkdirSync(path.dirname(absolute), { recursive: true });
    writeFileSync(absolute, makePng(index + 3));
  }
  return dir;
}

/** A directory that is **not** a study — no `run.config.ts`. */
function makeNonStudy(): string {
  return makeDir('media-lab-cli-empty-');
}

/** Writes one run's manifest directly, so a read-only command has data to fold. */
function writeManifest(
  studyDir: string,
  runId: string,
  records: readonly Partial<ManifestRecord>[],
): void {
  const dir = path.join(studyDir, 'out', runId);
  mkdirSync(dir, { recursive: true });
  const lines = records.map((record) => JSON.stringify({ ...manifestBase(runId), ...record }));
  writeFileSync(path.join(dir, MANIFEST_FILE_NAME), `${lines.join('\n')}\n`, 'utf8');
}

/**
 * §6 raised `v` to **2** on 2026-08-16 when `accepted` and `error` were added.
 * The fixture reads the writer's own constant rather than a literal, for two
 * reasons: a literal here would silently become a `W_UNKNOWN_VERSION` fixture
 * the day the constant moves again — testing the lenient read by accident
 * instead of `show` — and the version is `output.ts`'s to declare, not this
 * file's to restate.
 */
function manifestBase(runId: string): ManifestRecord {
  return {
    v: MANIFEST_VERSION,
    tool: 'media-lab@test',
    gitSha: 'test',
    runId,
    requestKey: 'k1',
    endpoint: 'fal-ai/flux-2/flash/edit',
    armId: 'A',
    subjectId: 'S1',
    replicate: 0,
    prompt: 'a prompt',
    params: {},
    referenceHashes: ['abc'],
    seed: 7,
    file: 'out/objects/k1.png',
    billableUnits: 2,
    costUsd: 0.01,
    ms: 12,
    attempts: 1,
    refusalExhausted: false,
    // Contract §8/§6: an `ok` row reached an accepted submit by definition —
    // it produced an image, so it was billed.
    accepted: true,
    error: null,
    outcome: 'ok',
    at: '2026-08-16T00:00:00.000Z',
  };
}

afterEach(() => {
  while (temporaries.length > 0) {
    const dir = temporaries.pop();
    if (dir !== undefined) rmSync(dir, { recursive: true, force: true });
  }
});

// ---------------------------------------------------------------------------
// The credential, and the fake provider
// ---------------------------------------------------------------------------

const savedEnv: Record<string, string | undefined> = {};

/**
 * A dummy value, never a real credential: contract §12's own short-circuit
 * means no file on the resolution order is read at all when it is set. It is
 * injected through `CliOptions.env` by `invoke`, and mirrored onto
 * `process.env` below only as a belt-and-braces guard for any path that still
 * reads the process.
 */
const DUMMY_CREDENTIAL = 'dummy-key-for-tests';

beforeEach(() => {
  for (const name of ['FAL_KEY', 'MEDIA_LAB_ENV', 'MEDIA_LAB_STUDY']) {
    savedEnv[name] = process.env[name];
  }
  process.env['FAL_KEY'] = DUMMY_CREDENTIAL;
  delete process.env['MEDIA_LAB_ENV'];
  delete process.env['MEDIA_LAB_STUDY'];
});

afterEach(() => {
  for (const [name, value] of Object.entries(savedEnv)) {
    if (value === undefined) delete process.env[name];
    else process.env[name] = value;
  }
});

interface Fake {
  provider: Provider;
  submits: ProviderRequest[];
  uploads: string[];
}

/** Contract §8's seam, faked: it spends the budget exactly as the real one does. */
function createFakeProvider(plan: readonly Attempt['outcome'][] = ['ok']): Fake {
  const submits: ProviderRequest[] = [];
  const uploads: string[] = [];

  const provider: Provider = {
    upload: (_bytes: Uint8Array, filename: string): Promise<string> => {
      uploads.push(filename);
      return Promise.resolve(`https://fake.invalid/${filename}`);
    },
    submit: (req: ProviderRequest, budget: CallBudget): Promise<{ attempts: Attempt[] }> => {
      submits.push(req);
      const attempts: Attempt[] = [];
      for (const outcome of plan) {
        if (!budget.take()) break;
        attempts.push({
          outcome,
          // Contract §8: `accepted` is "did fal accept this request into the
          // queue". The fake models a submit-time refusal — accepted only when
          // the request produced an image — which is the unbilled side of §9's
          // split and the conservative one for a test that must never imply
          // spend that did not happen.
          accepted: outcome === 'ok',
          bytes: outcome === 'ok' ? makePng(submits.length) : null,
          billableUnits: outcome === 'ok' ? 2 : null,
          ms: 1,
          error: outcome === 'ok' ? null : `fake ${outcome}`,
        });
      }
      return Promise.resolve({ attempts });
    },
  };

  return { provider, submits, uploads };
}

// ---------------------------------------------------------------------------
// Invoking the CLI
// ---------------------------------------------------------------------------

interface Invocation {
  code: number;
  out: string;
  err: string;
}

async function invoke(
  argv: readonly string[],
  overrides: Partial<CliOptions> = {},
): Promise<Invocation> {
  const out: string[] = [];
  const err: string[] = [];

  const code = await main({
    argv,
    io: {
      out: (message: string): void => {
        out.push(message);
      },
      err: (message: string): void => {
        err.push(message);
      },
      ...overrides.io,
    },
    // The dummy credential rides on the **injected** env, not on `process.env`.
    // `CliOptions.env` now carries contract §12's inputs as well as §1's
    // `$MEDIA_LAB_STUDY`, so a suite that passed `env: {}` and leaned on the
    // process for its credential would fall through to whatever
    // `~/.config/media-lab/.env` the machine happens to hold — green here and
    // red on CI, off a real key nothing in this suite should ever read. A test
    // that wants the credential *absent* says so with `env: { FAL_KEY:
    // undefined }`, which this spread preserves.
    env: { FAL_KEY: DUMMY_CREDENTIAL, ...overrides.env },
    ...(overrides.cwd === undefined ? {} : { cwd: overrides.cwd }),
    // **`assertLfs` defaults to a no-op, and that default is load-bearing.**
    // `git-lfs` is installed on this machine (3.7.1) and is absent on CI, so a
    // suite that let §1's `E_NO_LFS` check reach the real binary would be
    // asserting the machine rather than the code — green here, red there, and
    // in neither case testing what it names. Every test that cares about the
    // assert injects its own `assertLfs` and says which case it is driving; no
    // other test may depend on the machine having LFS at all.
    seams: { assertLfs: (): void => undefined, ...overrides.seams },
  });

  return { code, out: out.join('\n'), err: err.join('\n') };
}

/** A `run` invocation against a fake provider and an in-memory config. */
async function invokeRun(
  argv: readonly string[],
  config: RunConfig,
  overrides: Partial<CliOptions> = {},
): Promise<Invocation> {
  const fake = createFakeProvider();
  return await invoke(argv, {
    ...overrides,
    seams: {
      createProvider: (): Provider => fake.provider,
      importModule: (): Promise<unknown> => Promise.resolve({ default: config }),
      ...overrides.seams,
    },
  });
}

interface ConfigShape {
  arms?: readonly ArmConfig[];
  subjects?: readonly SubjectConfig[];
  replicates?: number;
  prompt?: RunConfig['prompt'];
}

const KNOWN_ENDPOINT = 'fal-ai/flux-2/flash/edit';

function makeConfig(overrides: ConfigShape = {}): RunConfig {
  return {
    arms: overrides.arms ?? [{ id: 'A', endpoint: KNOWN_ENDPOINT }],
    subjects: overrides.subjects ?? [
      { id: 'S1', references: [{ file: 'in/a.png', role: 'photo', order: 1 }] },
    ],
    prompt: overrides.prompt ?? ((subject, arm): string => `${subject.id}/${arm.id}`),
    replicates: overrides.replicates ?? 1,
  };
}

function summary(overrides: Partial<RunSummary> = {}): RunSummary {
  return {
    runId: '20260816-120000-abcdef',
    dryRun: false,
    present: 0,
    toGenerate: 1,
    generated: 1,
    cached: 0,
    failed: 0,
    remaining: 0,
    truncated: false,
    skippedRefusalExhausted: 0,
    sweptPartials: 0,
    unrecordedFailures: 0,
    ...overrides,
  };
}

// ---------------------------------------------------------------------------
// Study resolution — contract §1: it follows the argv-only checks, and still
// refuses a well-formed command outside a study. (This banner quoted §1's
// retired "the first line of every command" wording as contract text.)
// ---------------------------------------------------------------------------

describe('resolveStudyDir', () => {
  it('prefers --study over $MEDIA_LAB_STUDY and the cwd', () => {
    const flag = makeStudy();
    const env = makeStudy();
    const cwd = makeStudy();

    const resolved = resolveStudyDir({ study: flag, env: { MEDIA_LAB_STUDY: env }, cwd });

    expect(resolved.dir).toBe(path.resolve(flag));
    expect(resolved.source).toBe('--study');
  });

  it('falls back to $MEDIA_LAB_STUDY when --study is absent', () => {
    const env = makeStudy();
    const cwd = makeStudy();

    const resolved = resolveStudyDir({ env: { MEDIA_LAB_STUDY: env }, cwd });

    expect(resolved.dir).toBe(path.resolve(env));
    expect(resolved.source).toBe('$MEDIA_LAB_STUDY');
  });

  it('falls back to the cwd when neither is set', () => {
    const cwd = makeStudy();

    const resolved = resolveStudyDir({ env: {}, cwd });

    expect(resolved.dir).toBe(path.resolve(cwd));
    expect(resolved.source).toBe('the current directory');
  });

  it.each([
    ['--study', (dir: string): Parameters<typeof resolveStudyDir>[0] => ({ study: dir, env: {}, cwd: makeStudy() })],
    ['$MEDIA_LAB_STUDY', (dir: string): Parameters<typeof resolveStudyDir>[0] => ({ env: { MEDIA_LAB_STUDY: dir }, cwd: makeStudy() })],
    ['the cwd', (dir: string): Parameters<typeof resolveStudyDir>[0] => ({ env: {}, cwd: dir })],
  ])('refuses with E_NO_STUDY when %s names a directory with no run.config.ts', (_label, build) => {
    const dir = makeNonStudy();

    expect(() => resolveStudyDir(build(dir))).toThrowError(/E_NO_STUDY|run\.config\.ts/u);
  });
});

/**
 * **Contract §1: "Every usage error is decided from argv alone, before the study
 * is resolved."**
 *
 * The two describes below are one pair and have to be read together, because
 * each is the other's guard rail. The first says a *malformed* command reports
 * the malformation wherever it is typed; the second says a *well-formed* one
 * still reports `E_NO_STUDY` where there is no study. Delete the second and this
 * reordering could swallow `E_NO_STUDY` for every command without a single test
 * going red — which is exactly the way this change goes wrong.
 */
describe('a well-formed command still refuses outside a study', () => {
  it.each([
    ['run', ['run']],
    ['sheet', ['sheet', '20260816-120000-abcdef']],
    ['show', ['show', 'k1']],
    ['grades import', ['grades', 'import', '-']],
    ['keep', ['keep', 'a why']],
    ['drop', ['drop', 'a why']],
    ['log', ['log']],
  ])('%s exits 3 with E_NO_STUDY outside a study', async (_label, argv) => {
    const result = await invoke(argv, { cwd: makeNonStudy(), env: {} });

    expect(result.code).toBe(ExitCode.Refused);
    expect(result.err).toContain('E_NO_STUDY');
  });
});

describe('a usage error is decided from argv alone, before the study is resolved', () => {
  /**
   * Every row is run in a directory with **no `run.config.ts`**, which is what
   * makes the assertion mean anything: before the amendment each of these
   * reported `E_NO_STUDY` (exit 3), so `sheet --allow-mixed-format` and `sheet`
   * with no `<runId>` exited differently in the same directory for the same
   * underlying reason.
   */
  it.each([
    ['sheet — missing positional', ['sheet']],
    ['sheet — unexpected positional', ['sheet', 'a', 'b']],
    ['sheet — unknown flag', ['sheet', '20260816-120000-abcdef', '--nope']],
    ['sheet — illegal flag combination', ['sheet', '20260816-120000-abcdef', '--allow-mixed-format']],
    ['sheet — boolean =value', ['sheet', '20260816-120000-abcdef', '--blind=false']],
    ['show — missing positional', ['show']],
    ['show — unexpected positional', ['show', 'k1', 'k2']],
    ['show — unknown flag', ['show', 'k1', '--nope']],
    ['grades import — missing positional', ['grades', 'import']],
    ['grades import — unexpected positional', ['grades', 'import', 'a', 'b']],
    ['grades import — unknown flag', ['grades', 'import', 'f.jsonl', '--nope']],
    ['run — unexpected positional', ['run', 'extra']],
    ['run — unknown flag', ['run', '--nope']],
    ['run — -n and +N together', ['run', '-n', '2', '+1']],
    ['run — boolean =value', ['run', '--dry-run=false']],
    // **A flag whose VALUE is malformed is the same class**, and the rows above
    // were exhaustive per *mechanism* while missing this entire surface: not one
    // of them exercised a value. `+abc` was refused by the parser and `-n abc`
    // was validated below study resolution, so the same typo in the two flags
    // contract §1 spends a paragraph distinguishing exited 2 and 3 in one
    // directory. These four are the rows that would have caught it.
    ['run — -n with a non-numeric value', ['run', '-n', 'abc']],
    ['run — -n below its floor', ['run', '-n', '0']],
    ['run — --max-calls with a non-numeric value', ['run', '--max-calls', 'abc']],
    ['run — --arm naming nothing', ['run', '--arm', ',,,']],
    ['run — +N with a non-numeric value', ['run', '+abc']],
  ])('%s exits 2 outside a study', async (_label, argv) => {
    const result = await invoke(argv, { cwd: makeNonStudy(), env: {} });

    expect(result.code).toBe(ExitCode.Usage);
    expect(result.code).not.toBe(ExitCode.Refused);
    // §1's exit-3 table belongs to exit 3: a usage error carries no named code,
    // and `E_NO_STUDY` in particular must not be the answer here.
    for (const code of NAMED_CODES) expect(result.err).not.toContain(code);
  });

  /**
   * **A malformed flag value beats the credential too, not only the study.**
   *
   * `loadFalKey` sat *above* the old call site, so before this fix `run -n abc`
   * in a study with no credential answered `E_NO_CREDENTIAL` and exit 3 — two
   * things were ahead of those validations, not one. It is easy to measure
   * otherwise: contract §12 short-circuits on an exported `FAL_KEY` and reads no
   * file, so a machine with a real key shows exit 2 and hides the ordering
   * entirely. This test forces the absence through the seam instead of the
   * environment, so it cannot be fooled by the machine it runs on.
   *
   * Nothing about the credential path moved to make this pass. Validating in the
   * parser puts these checks ahead of `study()` and `loadFalKey` at once.
   */
  it('exits 2 on a malformed flag value even when no credential resolves', async () => {
    for (const argv of [
      ['run', '-n', 'abc'],
      ['run', '--max-calls', 'abc'],
      ['run', '--arm', ',,,'],
    ]) {
      const result = await invoke(argv, {
        cwd: makeStudy(),
        env: {},
        seams: {
          createProvider: (): never => {
            throw new Error('the credential must never be reached for a malformed flag value');
          },
        },
      });

      expect(result.code).toBe(ExitCode.Usage);
      for (const code of NAMED_CODES) expect(result.err).not.toContain(code);
    }
  });

  /**
   * **The read stays behind study resolution, and this is the test that says so.**
   *
   * §1 makes an unreadable `grades import` source a usage error, but *reading*
   * is not an argv-only decision. Hoisting `readExport` alongside the positional
   * check would report a missing file in a directory that is not a study at all
   * — answering a question nobody asked, about a study that does not exist.
   */
  it('reports E_NO_STUDY, not the unreadable source, for grades import outside a study', async () => {
    const result = await invoke(['grades', 'import', '/nonexistent/definitely-not-here.jsonl'], {
      cwd: makeNonStudy(),
      env: {},
    });

    expect(result.code).toBe(ExitCode.Refused);
    expect(result.err).toContain('E_NO_STUDY');
    expect(result.err).not.toContain('definitely-not-here.jsonl');
  });

  /**
   * And `-` must not consume fd 0 before the study is resolved: a `grades import
   * -` outside a study has to refuse without reading stdin at all, or a piped
   * export is swallowed by a command that then declines to do anything with it.
   */
  it('does not read stdin for `grades import -` outside a study', async () => {
    let reads = 0;
    const result = await invoke(['grades', 'import', '-'], {
      cwd: makeNonStudy(),
      env: {},
      io: {
        readStdin: (): string => {
          reads += 1;
          return '';
        },
      },
    });

    expect(result.code).toBe(ExitCode.Refused);
    expect(result.err).toContain('E_NO_STUDY');
    expect(reads).toBe(0);
  });
});

// ---------------------------------------------------------------------------
// The command surface — contract §1, no more and no less
// ---------------------------------------------------------------------------

describe('--help', () => {
  it('prints exactly contract §1’s seven invocations and exits 0', async () => {
    const result = await invoke(['--help']);

    expect(result.code).toBe(ExitCode.Success);
    for (const command of ['run', 'sheet', 'show', 'grades import', 'keep', 'drop', 'log']) {
      expect(result.out).toContain(`media-lab ${command}`);
    }
    expect(HELP).toContain('--study DIR');
  });

  it('is available after a command name too', async () => {
    const result = await invoke(['run', '--help']);

    expect(result.code).toBe(ExitCode.Success);
    expect(result.out).toContain('media-lab run');
  });
});

describe('dispatch', () => {
  it('exits 2 with the help text when invoked with no command', async () => {
    const result = await invoke([]);

    expect(result.code).toBe(ExitCode.Usage);
    expect(result.err).toContain('media-lab run');
  });

  it('exits 2 on an unknown command', async () => {
    const result = await invoke(['sheeet'], { cwd: makeStudy(), env: {} });

    expect(result.code).toBe(ExitCode.Usage);
    expect(result.err).toContain('sheeet');
  });

  it('exits 2 on an unknown flag', async () => {
    const result = await invoke(['show', 'k1', '--verbose'], { cwd: makeStudy(), env: {} });

    expect(result.code).toBe(ExitCode.Usage);
    expect(result.err).toContain('--verbose');
  });

  it('exits 2 on a missing argument', async () => {
    const result = await invoke(['show'], { cwd: makeStudy(), env: {} });

    expect(result.code).toBe(ExitCode.Usage);
    expect(result.err).toContain('requestKey');
  });

  it('exits 2 when a value flag is given no value', async () => {
    const result = await invoke(['show', 'k1', '--study'], { cwd: makeStudy(), env: {} });

    expect(result.code).toBe(ExitCode.Usage);
    expect(result.err).toContain('--study');
  });

  it('accepts the --flag=value spelling for a value flag', async () => {
    const wanted = makeStudy();
    writeManifest(wanted, '20260816-090000-aaaaaa', [{ prompt: 'reached by --study=' }]);

    const result = await invoke(['show', 'k1', `--study=${wanted}`], {
      cwd: makeNonStudy(),
      env: {},
    });

    expect(result.code).toBe(ExitCode.Success);
    expect(result.out).toContain('reached by --study=');
  });

  it('exits 2 on an empty value, rather than falling through to the next resolution step', async () => {
    const result = await invoke(['show', 'k1', '--study', ''], { cwd: makeStudy(), env: {} });

    expect(result.code).toBe(ExitCode.Usage);
    expect(result.err).toContain('--study');
  });

  /**
   * A boolean flag given a value is exit 2, per flag, **whatever the value
   * says** — contract §1: "A boolean flag does not accept `=value`:
   * `--retry-refused=false` is a usage error and exits 2, rather than being
   * read as `--retry-refused` and silently inverting the default that stops a
   * permanently-refusing cell re-paying its ceiling on every run."
   *
   * `=true` is in the table for the same reason `=false` is: §1 bars the
   * *form*, so a parser that started reading values would have to agree with
   * the operator about what each one means — and the first such parser read
   * `=false` as the flag being present.
   */
  it.each([
    ['--dry-run', ['run', '--dry-run=false']],
    ['--dry-run with a true', ['run', '--dry-run=true']],
    ['--retry-refused', ['run', '--retry-refused=false']],
    ['--retry-refused with a true', ['run', '--retry-refused=true']],
    ['--retry-refused with a 0', ['run', '--retry-refused=0']],
    ['--retry-refused with an empty value', ['run', '--retry-refused=']],
    ['--blind', ['sheet', '20260816-120000-abcdef', '--blind=false']],
  ])('exits 2 when %s is given a value', async (_label, argv) => {
    const study = makeStudy();
    const fake = createFakeProvider();

    const result = await invoke(argv, {
      cwd: study,
      env: {},
      seams: {
        createProvider: (): Provider => fake.provider,
        importModule: (): Promise<unknown> => Promise.resolve({ default: makeConfig() }),
        runImpl: (): Promise<RunSummary> => {
          throw new Error('the runner must never be reached for a rejected flag form');
        },
      },
    });

    expect(result.code).toBe(ExitCode.Usage);
    expect(result.err).toContain('takes no value');
  });

  /**
   * **The refusal must also say why it exists.** The table above pins the form;
   * this pins §1's *reason*, which is the half a message rewrite can quietly
   * drop — and the half that explains the defect this phase actually shipped: a
   * parser that matched `--retry-refused` and discarded the `=false` turned
   * retries on, re-attempting every key §9 marked `refusalExhausted` and
   * re-paying its full ceiling on every later run. An operator who sees only
   * "takes no value" learns the spelling; an operator who sees the consequence
   * learns why the tool would not guess.
   */
  it('names the spend the accepted spelling would have caused, not just the form', async () => {
    const study = makeStudy();

    const result = await invoke(['run', '--retry-refused=false'], {
      cwd: study,
      env: {},
      seams: {
        createProvider: (): Provider => createFakeProvider().provider,
        importModule: (): Promise<unknown> => Promise.resolve({ default: makeConfig() }),
        runImpl: (): Promise<RunSummary> => {
          throw new Error('the runner must never be reached for a rejected flag form');
        },
      },
    });

    expect(result.code).toBe(ExitCode.Usage);
    expect(result.err).toContain('re-paying its full refusal ceiling on every run');
    expect(result.err).toContain('permanently-refusing cell');
    expect(result.err).toMatch(/spend/u);
  });

  it('names the consequence for --dry-run too, in its own terms', async () => {
    const result = await invoke(['run', '--dry-run=false'], {
      cwd: makeStudy(),
      env: {},
      seams: {
        importModule: (): Promise<unknown> => Promise.resolve({ default: makeConfig() }),
      },
    });

    expect(result.code).toBe(ExitCode.Usage);
    // The inversion costs no money here — it costs the images. Asserted apart
    // from `--retry-refused` so the two reasons cannot be collapsed into one
    // generic sentence that fits neither.
    expect(result.err).toContain('a preview that sends nothing');
    expect(result.err).not.toContain('refusal ceiling');
  });

  it('treats a bare -- as the end of options, so free text may start with a dash', async () => {
    let handed: string | null = null;
    const result = await invoke(['keep', '--', '-why the leading dash'], {
      cwd: makeStudy(),
      env: {},
      seams: {
        assertLfs: (): void => undefined,
        gitHelpers: {
          keep: (helperOptions): void => {
            handed = helperOptions.why;
          },
        },
      },
    });

    // It reaches the helper with the dash-leading text intact, rather than
    // dying on an unknown flag.
    expect(result.code).toBe(ExitCode.Success);
    expect(result.err).not.toContain('unknown flag');
    expect(handed).toBe('-why the leading dash');
  });

  /**
   * **Reversed by contract §1's amendment**, and kept rather than deleted
   * because the old expectation is the thing that has to stay wrong.
   *
   * This previously asserted `E_NO_STUDY` — study resolution ahead of the
   * positional check, "the first line of every command". §1 now says the
   * opposite: "Every usage error is decided from argv alone, before the study is
   * resolved", because `run extra` is malformed whatever directory it is typed
   * in, and `E_NO_STUDY` describes the environment rather than the command.
   */
  it('validates positionals before resolving the study, on `run` as on every command', async () => {
    const result = await invoke(['run', 'unexpected'], { cwd: makeNonStudy(), env: {} });

    expect(result.code).toBe(ExitCode.Usage);
    expect(result.err).toContain('unexpected argument');
    expect(result.err).not.toContain('E_NO_STUDY');
  });

  it('treats an empty $MEDIA_LAB_STUDY as unset and falls through to the cwd', async () => {
    const cwd = makeStudy();
    writeManifest(cwd, '20260816-090000-aaaaaa', [{ prompt: 'from the cwd' }]);

    const result = await invoke(['show', 'k1'], { cwd, env: { MEDIA_LAB_STUDY: '' } });

    expect(result.code).toBe(ExitCode.Success);
    expect(result.out).toContain('from the cwd');
  });
});

describe('the entry-point guard', () => {
  it('matches through a symlink, which is how a `bin` entry is invoked', async () => {
    const { symlinkSync } = await import('node:fs');
    const link = path.join(makeDir('media-lab-cli-bin-'), 'media-lab');
    const target = path.resolve(import.meta.dirname, '..', 'src', 'cli.ts');
    symlinkSync(target, link);

    // `path.resolve` alone leaves the symlink unresolved while Node realpaths
    // the main module — which made the whole entry block dead through the
    // declared `bin`, printing nothing and exiting 0.
    expect(isProcessEntry(link)).toBe(true);
    expect(isProcessEntry(target)).toBe(true);
    expect(isProcessEntry(path.join(makeDir('media-lab-cli-other-'), 'nope.js'))).toBe(false);
    expect(isProcessEntry(undefined)).toBe(false);
  });

  /**
   * The "lands in a later phase" table that stood here is **gone, not
   * weakened**. It covered `sheet` until Phase 4 implemented it and
   * `keep`/`drop`/`log` until Phase 5 did; with the last three wired, every
   * command on §1's surface is carried, `notImplemented` is deleted, and a table
   * asserting the notice would be asserting a message no code can print. Each
   * command's real behaviour is asserted in its own block: `sheet <runId>`
   * below, and `keep`, `drop` and `log` in the Phase 5 blocks at the foot of
   * this file.
   */
});

// ---------------------------------------------------------------------------
// `show` — contract §6's cross-run fold (step 3.9)
// ---------------------------------------------------------------------------

// ---------------------------------------------------------------------------
// `sheet` — steps 4.5, 4.12, 4.13
// ---------------------------------------------------------------------------

describe('sheet <runId>', () => {
  const RUN = '20260816-090000-aaaaaa';

  /**
   * `makeStudy()` writes `export default {}`, which is not a valid `RunConfig`
   * — so this block also exercises the fallback the command is built around: a
   * config that cannot be loaded warns and orders the axes lexicographically,
   * rather than turning a read-only render of paid objects into a refusal.
   */
  it('emits manifest.json plus the two assets, and exits 0', async () => {
    const study = makeStudy();
    writeManifest(study, RUN, [{ outcome: 'ok' }]);

    const result = await invoke(['sheet', RUN], { cwd: study, env: {} });

    expect(result.code).toBe(ExitCode.Success);
    for (const name of ['manifest.json', 'sheet.html', 'viewer.js']) {
      expect(existsSync(path.join(study, 'out', RUN, name))).toBe(true);
    }
    expect(existsSync(path.join(study, 'out', RUN, 'manifest.blind.json'))).toBe(false);
    expect(result.out).toContain('manifest.json');
  });

  it('emits the blind trio under --blind and never the sighted manifest', async () => {
    const study = makeStudy();
    writeManifest(study, RUN, [{ outcome: 'ok' }]);

    const result = await invoke(['sheet', RUN, '--blind'], { cwd: study, env: {} });

    expect(result.code).toBe(ExitCode.Success);
    for (const name of ['manifest.blind.json', 'sheet.blind.html', 'blind-key.json', 'viewer.js']) {
      expect(existsSync(path.join(study, 'out', RUN, name))).toBe(true);
    }
    expect(existsSync(path.join(study, 'out', RUN, 'manifest.json'))).toBe(false);
  });

  it('exits 0 for a run holding only failures — the sheet rendered, the run did not', async () => {
    const study = makeStudy();
    writeManifest(study, RUN, [
      { outcome: 'refused', attempts: 0, refusalExhausted: true, error: null, accepted: false },
    ]);

    const result = await invoke(['sheet', RUN], { cwd: study, env: {} });

    // Contract §1's exit-1 row is written about a *run*'s folded outcome, and
    // §1 settles the analogous read-only case for `show` outright. Reported.
    expect(result.code).toBe(ExitCode.Success);
  });

  /**
   * **Contract §7's mixed-format gate, at the exit-status boundary.** §7 fixes
   * the refusal at §1's exit 2 — not exit 3, whose table is closed at thirteen
   * named codes and covers preconditions of *starting*, and not exit 1, which
   * is defined on a run's folded outcome. The message must name the arms and
   * their formats, because "which arm do I drop?" is the only question the
   * operator has at that moment.
   */
  it('exits 2 when --blind spans two output formats, and names the arms', async () => {
    const study = makeStudy();
    writeManifest(study, RUN, [
      { requestKey: 'k1', armId: 'gpt-image-2', file: 'out/objects/k1.png', outcome: 'ok' },
      { requestKey: 'k2', armId: 'seedream', file: 'out/objects/k2.jpg', outcome: 'ok' },
    ]);

    const result = await invoke(['sheet', RUN, '--blind'], { cwd: study, env: {} });

    expect(result.code).toBe(ExitCode.Usage);
    expect(result.code).not.toBe(ExitCode.Refused);
    for (const code of NAMED_CODES) expect(result.err).not.toContain(code);
    expect(result.err).toContain('gpt-image-2 → .png');
    expect(result.err).toContain('seedream → .jpg');
    expect(result.err).toContain('--allow-mixed-format');
    // Nothing written: a refused emission must not leave a half-blinded run.
    for (const name of ['manifest.blind.json', 'blind-key.json', 'sheet.blind.html']) {
      expect(existsSync(path.join(study, 'out', RUN, name))).toBe(false);
    }
  });

  it('proceeds under --allow-mixed-format and records the leak in blind-key.json', async () => {
    const study = makeStudy();
    writeManifest(study, RUN, [
      { requestKey: 'k1', armId: 'gpt-image-2', file: 'out/objects/k1.png', outcome: 'ok' },
      { requestKey: 'k2', armId: 'seedream', file: 'out/objects/k2.jpg', outcome: 'ok' },
    ]);

    const result = await invoke(['sheet', RUN, '--blind', '--allow-mixed-format'], {
      cwd: study,
      env: {},
    });

    expect(result.code).toBe(ExitCode.Success);
    expect(result.err).toContain('--allow-mixed-format');
    const key: unknown = JSON.parse(
      readFileSync(path.join(study, 'out', RUN, 'blind-key.json'), 'utf8'),
    );
    expect((key as Record<string, unknown>)['mixedFormat']).toEqual({
      allowedBy: '--allow-mixed-format',
      extensions: { 'gpt-image-2': 'png', seedream: 'jpg' },
    });
  });

  /**
   * **Contract §1's exit-2 row: `--allow-mixed-format` without `--blind`.**
   *
   * Not a silently inert flag. §1's synopsis nests it —
   * `[--blind [--allow-mixed-format]]` — and an operator who passes it alone
   * believes they have authorised a leak; the next time they pass it, on a real
   * blind emission, they would have no reason to expect a refusal. Same class as
   * `--retry-refused=false`, which §1 also makes an error rather than reading it
   * as the flag and silently inverting a default.
   *
   * **Decidable from argv alone**, so it is refused before the study is resolved
   * and before the config is loaded: asserted here by running it in a directory
   * that is not a study at all and with a `runId` that names nothing. A check
   * that had drifted into the emitter would report `E_NO_STUDY` (exit 3) or the
   * unknown-run refusal instead, and both are the wrong answer to a wrong flag.
   */
  it('exits 2 on --allow-mixed-format without --blind, from argv alone', async () => {
    const study = makeStudy();
    writeManifest(study, RUN, [{ outcome: 'ok' }]);

    const result = await invoke(['sheet', RUN, '--allow-mixed-format'], { cwd: study, env: {} });

    expect(result.code).toBe(ExitCode.Usage);
    expect(result.err).toContain('--allow-mixed-format');
    expect(result.err).toContain('--blind');
    // Nothing was emitted: the sighted manifest this command would otherwise
    // have written is absent.
    expect(existsSync(path.join(study, 'out', RUN, 'manifest.json'))).toBe(false);

    // Decided before the study is read: no study directory, and a runId naming
    // nothing, still give the flag error rather than E_NO_STUDY or the
    // unknown-run refusal.
    const notAStudy = mkdtempSync(path.join(tmpdir(), 'media-lab-nostudy-'));
    temporaries.push(notAStudy);
    const early = await invoke(['sheet', '20200101-000000-ffffff', '--allow-mixed-format'], {
      cwd: notAStudy,
      env: {},
    });
    expect(early.code).toBe(ExitCode.Usage);
    expect(early.err).toContain('--allow-mixed-format');
    for (const code of NAMED_CODES) expect(early.err).not.toContain(code);
  });

  it('does not accept --allow-mixed-format as a value flag (contract §1: no =value)', async () => {
    const study = makeStudy();
    writeManifest(study, RUN, [{ outcome: 'ok' }]);

    const result = await invoke(['sheet', RUN, '--blind', '--allow-mixed-format=false'], {
      cwd: study,
      env: {},
    });

    expect(result.code).toBe(ExitCode.Usage);
  });

  it('exits 2 with no runId, and exits 2 on a runId naming no run directory', async () => {
    const study = makeStudy();
    writeManifest(study, RUN, [{ outcome: 'ok' }]);

    const missing = await invoke(['sheet'], { cwd: study, env: {} });
    expect(missing.code).toBe(ExitCode.Usage);
    expect(missing.err).toContain('<runId>');

    const unknown = await invoke(['sheet', '20200101-000000-ffffff'], { cwd: study, env: {} });
    expect(unknown.code).toBe(ExitCode.Usage);
    expect(unknown.code).not.toBe(ExitCode.Refused);
    for (const code of NAMED_CODES) expect(unknown.err).not.toContain(code);
    expect(existsSync(path.join(study, 'out', '20200101-000000-ffffff'))).toBe(false);
  });
});

// ---------------------------------------------------------------------------
// `show` — contract §6's cross-run fold (step 3.9)
// ---------------------------------------------------------------------------

describe('show <requestKey>', () => {
  it('prints the last-wins record across every run, with the object’s path', async () => {
    const study = makeStudy();
    writeManifest(study, '20260816-090000-aaaaaa', [{ outcome: 'ok', costUsd: 0.02, attempts: 1 }]);
    writeManifest(study, '20260816-100000-bbbbbb', [
      { outcome: 'ok', costUsd: 0.05, attempts: 2, prompt: 'the later prompt' },
    ]);

    const result = await invoke(['show', 'k1'], { cwd: study, env: {} });

    expect(result.code).toBe(ExitCode.Success);
    expect(result.out).toContain('the later prompt');
    expect(result.out).toContain('out/objects/k1.png');
    expect(result.out).toContain(path.join(study, 'out', 'objects', 'k1.png'));
  });

  it('keeps the paid record when a later run resolved the key from cache', async () => {
    const study = makeStudy();
    writeManifest(study, '20260816-090000-aaaaaa', [
      { outcome: 'ok', costUsd: 0.07, attempts: 1, billableUnits: 3 },
    ]);
    writeManifest(study, '20260816-100000-bbbbbb', [
      { outcome: 'cached', costUsd: null, billableUnits: null, attempts: 0 },
    ]);

    const result = await invoke(['show', 'k1'], { cwd: study, env: {} });

    // Contract §6's second fold exception: a `cached` row reporting
    // `attempts: 0` and a null cost for an image that really cost money would
    // destroy the provenance `show` exists for.
    expect(result.out).toContain('0.07');
    expect(result.out).not.toMatch(/outcome\s*:?\s*cached/u);
  });

  it('reads a study named by --study rather than the cwd', async () => {
    const wanted = makeStudy();
    const other = makeStudy();
    writeManifest(wanted, '20260816-090000-aaaaaa', [{ prompt: 'the wanted study' }]);
    writeManifest(other, '20260816-090000-aaaaaa', [{ prompt: 'the other study' }]);

    const result = await invoke(['show', 'k1', '--study', wanted], { cwd: other, env: {} });

    expect(result.out).toContain('the wanted study');
    expect(result.out).not.toContain('the other study');
  });

  /**
   * Contract §1: "`show` on a key with no records prints 'no records' and exits
   * **0** — an absent key is an answer, not a failure." The answer goes to
   * stdout, where an answer belongs, and no named code is printed: this is not
   * a refusal to start, and a `show` that exited 3 would send an operator
   * hunting a broken precondition instead of a mistyped key.
   */
  it('prints "no records" on stdout and exits 0 for a key with no records (§1)', async () => {
    const study = makeStudy();
    writeManifest(study, '20260816-090000-aaaaaa', [{ requestKey: 'other' }]);

    const result = await invoke(['show', 'k1'], { cwd: study, env: {} });

    expect(result.code).toBe(ExitCode.Success);
    expect(result.code).not.toBe(ExitCode.Refused);
    expect(result.out).toContain('no records');
    expect(result.out).toContain('k1');
    for (const code of NAMED_CODES) expect(result.err).not.toContain(code);
  });

  /**
   * §6's **skip row** — a shape `show` had never rendered. A key skipped for
   * `refusalExhausted` "still gets a record": `outcome: "refused"`,
   * `attempts: 0`, `refusalExhausted: true`, `costUsd: null`, and, as one of the
   * two synthetic rows, `accepted: false`, `ms: 0` and `error: null`.
   *
   * Read without help that is a flat contradiction — a refusal with no attempt,
   * no time and no error — so the rendering must say what it is. The two nulls
   * are the load-bearing part: a null cost here means *nothing was billed*, not
   * "the amount was not reported", and a null `error` on a `refused` row means
   * no call was ever made rather than a fault the writer forgot to record.
   */
  it('renders §6’s refusalExhausted skip row without implying a bill or a fault', async () => {
    const study = makeStudy();
    writeManifest(study, '20260816-090000-aaaaaa', [
      {
        outcome: 'refused',
        attempts: 0,
        refusalExhausted: true,
        costUsd: null,
        billableUnits: null,
        accepted: false,
        ms: 0,
        error: null,
      },
    ]);

    const result = await invoke(['show', 'k1'], { cwd: study, env: {} });

    expect(result.code).toBe(ExitCode.Success);
    expect(result.out).toContain('refusalExhausted: true');
    expect(result.out).toContain('nothing billed');
    expect(result.out).not.toContain('real spend of unknown size');
    expect(result.out).toContain('this row records no fault');
    expect(result.out).toContain('no wall-clock is attributable');
    expect(result.out).toContain('--retry-refused');
  });

  /**
   * The other synthetic row, and the other half of §6's cost states: a `cached`
   * row "contributes **0** to a run's cost total and is never counted as
   * unknown-cost — a re-run is genuinely free, and must not read as missing
   * data." Its null cost must therefore never render like an unreported charge.
   */
  it('renders a cached row as free, never as an unreported charge (§6)', async () => {
    const study = makeStudy();
    writeManifest(study, '20260816-090000-aaaaaa', [
      {
        outcome: 'cached',
        attempts: 0,
        costUsd: null,
        billableUnits: null,
        accepted: false,
        ms: 0,
        error: null,
      },
    ]);

    const result = await invoke(['show', 'k1'], { cwd: study, env: {} });

    expect(result.out).toContain('cache hit');
    expect(result.out).toContain('free');
    expect(result.out).not.toContain('real spend of unknown size');
    expect(result.out).toContain('this row records no fault');
  });

  /**
   * The opposite pole of the same field: an `accepted: true` row with a null
   * cost **is** real spend of unknown size (§6's "unknown cost" definition), and
   * collapsing it into the two states above would hide a bill.
   */
  it('renders an accepted row with no price as real spend of unknown size (§6)', async () => {
    const study = makeStudy();
    writeManifest(study, '20260816-090000-aaaaaa', [
      { outcome: 'error', attempts: 1, costUsd: null, billableUnits: null, accepted: true, error: 'boom' },
    ]);

    const result = await invoke(['show', 'k1'], { cwd: study, env: {} });

    expect(result.out).toContain('real spend of unknown size');
    expect(result.out).toContain('error:            boom');
  });
});

// ---------------------------------------------------------------------------
// `grades import` — contract §7 (step 3.9)
// ---------------------------------------------------------------------------

describe('grades import', () => {
  const grade = (requestKey: string, verdict: string, note?: string): string =>
    JSON.stringify({
      v: 1,
      requestKey,
      verdict,
      ...(note === undefined ? {} : { note }),
      gradedAt: '2026-08-16T00:00:00.000Z',
    });

  it('merges last-wins into out/grades.jsonl from a file', async () => {
    const study = makeStudy();
    const exportFile = path.join(makeDir('media-lab-cli-export-'), 'grades.jsonl');
    writeFileSync(exportFile, `${grade('k1', 'maybe')}\n${grade('k1', 'keep', 'the winner')}\n`);

    const result = await invoke(['grades', 'import', exportFile], { cwd: study, env: {} });

    expect(result.code).toBe(ExitCode.Success);
    const { readGrades } = await import('../src/grades.js');
    expect(readGrades(study)).toEqual([
      expect.objectContaining({ requestKey: 'k1', verdict: 'keep', note: 'the winner' }),
    ]);
  });

  it('merges from stdin when the argument is `-`', async () => {
    const study = makeStudy();

    const result = await invoke(['grades', 'import', '-'], {
      cwd: study,
      env: {},
      io: { readStdin: (): string => `${grade('k9', 'reject')}\n` },
    });

    expect(result.code).toBe(ExitCode.Success);
    const { readGrades } = await import('../src/grades.js');
    expect(readGrades(study)).toEqual([
      expect.objectContaining({ requestKey: 'k9', verdict: 'reject' }),
    ]);
  });

  it('merges the file over an existing store, last-wins per requestKey', async () => {
    const study = makeStudy();
    mkdirSync(path.join(study, 'out'), { recursive: true });
    writeFileSync(path.join(study, 'out', 'grades.jsonl'), `${grade('k1', 'reject')}\n`, 'utf8');

    const exportFile = path.join(makeDir('media-lab-cli-export-'), 'grades.jsonl');
    writeFileSync(exportFile, `${grade('k1', 'keep')}\n${grade('k2', 'maybe')}\n`);

    await invoke(['grades', 'import', exportFile], { cwd: study, env: {} });

    const { readGrades } = await import('../src/grades.js');
    expect(readGrades(study)).toEqual([
      expect.objectContaining({ requestKey: 'k1', verdict: 'keep' }),
      expect.objectContaining({ requestKey: 'k2', verdict: 'maybe' }),
    ]);
  });

  /**
   * Contract §1's exit-2 row now names this case in its own text: "usage error
   * — unknown flag, missing argument, an unreadable `grades import` source". It
   * is not exit 3 — §1 scopes `E_INPUT_INVALID` to **`run` only**, and §11 says
   * so in as many words ("`keep` and `drop` do not run §5's input checks.
   * `E_INPUT_INVALID` is `run`'s alone"), so no read-only command has a code to
   * reach for and the table is closed at thirteen — and it is not a raw `ENOENT`
   * stack trace either.
   */
  it('exits 2 naming the path when the source is unreadable (§1)', async () => {
    const study = makeStudy();
    const missing = path.join(study, 'nowhere', 'grades.jsonl');

    const result = await invoke(['grades', 'import', missing], { cwd: study, env: {} });

    expect(result.code).toBe(ExitCode.Usage);
    expect(result.code).not.toBe(ExitCode.Refused);
    expect(result.err).toContain(missing);
    // Never a raw stack trace, and never one of §1's thirteen.
    expect(result.err).not.toContain('    at ');
    expect(result.err).not.toContain('ENOENT');
    for (const code of NAMED_CODES) expect(result.err).not.toContain(code);
    // The store is untouched: the argument was rejected before any merge.
    expect(existsSync(path.join(study, 'out', 'grades.jsonl'))).toBe(false);
  });

  it('reports the skipped-line counts per source, never as one total', async () => {
    const study = makeStudy();
    mkdirSync(path.join(study, 'out'), { recursive: true });
    // Two lines of pre-existing damage in the store, one bad line in the import.
    writeFileSync(
      path.join(study, 'out', 'grades.jsonl'),
      `{ torn\n${grade('k1', 'reject')}\nnot json either\n`,
      'utf8',
    );
    const exportFile = path.join(makeDir('media-lab-cli-export-'), 'grades.jsonl');
    writeFileSync(exportFile, `${grade('k2', 'keep')}\n{ half a line\n`);

    const result = await invoke(['grades', 'import', exportFile], { cwd: study, env: {} });

    expect(result.code).toBe(ExitCode.Success);
    expect(result.out).toContain(`1 line(s) unreadable in ${exportFile}`);
    expect(result.out).toContain('2 already unreadable in the store');
  });

  it('does not convert an unreadable export into a usage error', async () => {
    const study = makeStudy();
    // A directory: `readFileSync` gives EISDIR, which means the path is there
    // and cannot be read — not a mistyped argument.
    const directory = makeDir('media-lab-cli-notafile-');

    const result = await invoke(['grades', 'import', directory], { cwd: study, env: {} });

    expect(result.code).toBe(ExitCode.PartialFailure);
    expect(result.err).not.toContain('no such file');
  });

  it('refuses an LFS-pointer grade store with an actionable message, exit 1 and no stack trace', async () => {
    const study = makeStudy();
    mkdirSync(path.join(study, 'out'), { recursive: true });
    writeFileSync(
      path.join(study, 'out', 'grades.jsonl'),
      'version https://git-lfs.github.com/spec/v1\noid sha256:0\nsize 1\n',
      'utf8',
    );
    const exportFile = path.join(makeDir('media-lab-cli-export-'), 'grades.jsonl');
    writeFileSync(exportFile, `${grade('k1', 'keep')}\n`);

    const result = await invoke(['grades', 'import', exportFile], { cwd: study, env: {} });

    // Not exit 3: §1's table is closed at thirteen codes and none covers this
    // file. Not exit 0 either: a grader's verdicts are at risk.
    expect(result.code).toBe(ExitCode.PartialFailure);
    expect(result.err).toMatch(/lfs|pointer/iu);
    expect(result.err).not.toContain('    at ');
    for (const code of NAMED_CODES) expect(result.err).not.toContain(code);
  });

  it('exits 2 on an unknown grades subcommand', async () => {
    const result = await invoke(['grades', 'export'], { cwd: makeStudy(), env: {} });

    expect(result.code).toBe(ExitCode.Usage);
    expect(result.err).toContain('export');
  });
});

// ---------------------------------------------------------------------------
// Contract §1's four exit statuses, decided on the fold
// ---------------------------------------------------------------------------

describe('decideRunExitStatus', () => {
  it.each([
    ['a clean run', summary(), ExitCode.Success],
    [
      'a run truncated by --max-calls, with the remainder printed',
      summary({ remaining: 6, truncated: true }),
      ExitCode.Success,
    ],
    ['a folded failure', summary({ generated: 0, failed: 1 }), ExitCode.PartialFailure],
    [
      'a folded failure and a truncation together — failure takes precedence',
      summary({ failed: 1, remaining: 6, truncated: true }),
      ExitCode.PartialFailure,
    ],
    [
      // `run.ts` folds `unrecordedFailures` into `failed`, so this is the shape
      // the runner actually emits for a billed cell it could not record.
      'a failure that could not even be recorded, as run.ts reports it',
      summary({ generated: 0, failed: 1, unrecordedFailures: 1 }),
      ExitCode.PartialFailure,
    ],
    [
      // Defence in depth only: `failed: 0` with an unrecorded failure is a
      // state `run.ts` can no longer produce. The disjunct is kept so a future
      // regression upstream cannot make a billed, unrecorded cell exit 0.
      'an unrecorded failure that the fold somehow missed (the defensive disjunct)',
      summary({ unrecordedFailures: 1 }),
      ExitCode.PartialFailure,
    ],
    ['a fully cached run', summary({ generated: 0, cached: 4, present: 4 }), ExitCode.Success],
    [
      // Contract §6: "A key skipped for `refusalExhausted` still gets a
      // record… without it, a study every cell of which is permanently
      // refusing writes an empty manifest, renders an empty sheet, and
      // **exits 0**." The record folds as `refused`, so the skip arrives here
      // inside `failed` and the study exits 1 through §1's ordinary rule.
      'a study every cell of which is permanently refusing',
      summary({ generated: 0, failed: 4, skippedRefusalExhausted: 4 }),
      ExitCode.PartialFailure,
    ],
  ])('%s exits %o', (_label, given, expected) => {
    expect(decideRunExitStatus(given)).toBe(expected);
  });

  /**
   * Defence in depth, exactly like the `unrecordedFailures` disjunct above.
   * Under §6 a skipped key always leaves a `refused` record, so `failed: 0`
   * beside a skip is unreachable — but it is the precise state §6 was amended
   * to abolish (an empty manifest, an empty sheet, and exit 0 on a study that
   * refused every cell), so a writer regression must not restore it here.
   */
  it('exits 1 on a skipped refusalExhausted key even if the fold somehow missed it', () => {
    expect(decideRunExitStatus(summary({ generated: 0, skippedRefusalExhausted: 3 }))).toBe(
      ExitCode.PartialFailure,
    );
  });
});

describe('run', () => {
  it('exits 0 and prints what the run did', async () => {
    const study = makeStudy();

    const result = await invokeRun(['run'], makeConfig(), { cwd: study, env: {} });

    expect(result.code).toBe(ExitCode.Success);
    expect(`${result.out}\n${result.err}`).toContain('0 present, 1 to generate');
  });

  it('exits 1 when the folded outcome for some key is a failure', async () => {
    const study = makeStudy();
    const fake = createFakeProvider(['error', 'error', 'error', 'error']);

    const result = await invoke(['run'], {
      cwd: study,
      env: {},
      seams: {
        createProvider: (): Provider => fake.provider,
        importModule: (): Promise<unknown> => Promise.resolve({ default: makeConfig() }),
      },
    });

    expect(result.code).toBe(ExitCode.PartialFailure);
  });

  /**
   * Contract §6's `refusalExhausted` row, read from the CLI's side. Every cell
   * of the study is permanently refusing, so every one leaves a `refused`
   * record and the run **exits 1** rather than the 0 an empty manifest used to
   * produce. The printed line names the skips as a **subset** of `failed`, not
   * as a fifth number beside it: reporting them twice would make the summary's
   * own arithmetic wrong, and the failure count is what an operator decides a
   * re-run — and a re-spend — on.
   */
  it('exits 1 and names skipped refusalExhausted keys as a subset of the failures', async () => {
    const study = makeStudy();

    const result = await invoke(['run'], {
      cwd: study,
      env: {},
      seams: {
        createProvider: (): Provider => createFakeProvider().provider,
        runImpl: (): Promise<RunSummary> =>
          Promise.resolve(
            summary({ generated: 0, toGenerate: 4, failed: 4, skippedRefusalExhausted: 4 }),
          ),
      },
    });

    expect(result.code).toBe(ExitCode.PartialFailure);
    expect(result.out).toContain('4 failed');
    expect(result.out).toContain('4 of those failures were keys skipped as refusalExhausted');
    expect(result.out).toContain('counted once in `failed`');
    expect(result.out).toContain('--retry-refused');
    // Never presented as an eighth cell: 0 + 0 + 4 + 0 is the whole study.
    expect(result.out).not.toContain('8 failed');
  });

  it('says nothing about refusalExhausted when no key was skipped', async () => {
    const study = makeStudy();

    const result = await invokeRun(['run'], makeConfig(), { cwd: study, env: {} });

    expect(result.out).not.toContain('refusalExhausted');
  });

  it('exits 0 when a cell failed once and succeeded on retry', async () => {
    const study = makeStudy();
    const fake = createFakeProvider(['error', 'ok']);

    const result = await invoke(['run'], {
      cwd: study,
      env: {},
      seams: {
        createProvider: (): Provider => fake.provider,
        importModule: (): Promise<unknown> => Promise.resolve({ default: makeConfig() }),
      },
    });

    expect(result.code).toBe(ExitCode.Success);
  });

  it('exits 0 on a --max-calls truncation and prints the remainder', async () => {
    const study = makeStudy();

    const result = await invokeRun(['run', '--max-calls', '1'], makeConfig({ replicates: 3 }), {
      cwd: study,
      env: {},
    });

    expect(result.code).toBe(ExitCode.Success);
    expect(`${result.out}\n${result.err}`).toContain('not started');
  });

  it('passes --dry-run through and sends nothing', async () => {
    const study = makeStudy();
    const fake = createFakeProvider();

    const result = await invoke(['run', '--dry-run'], {
      cwd: study,
      env: {},
      seams: {
        createProvider: (): Provider => fake.provider,
        importModule: (): Promise<unknown> => Promise.resolve({ default: makeConfig() }),
      },
    });

    expect(result.code).toBe(ExitCode.Success);
    expect(fake.submits).toHaveLength(0);
    expect(`${result.out}\n${result.err}`).toContain('[dry-run]');
  });

  it.each([
    ['-n', ['run', '-n', 'four']],
    ['--max-calls', ['run', '--max-calls', '-3']],
    ['+N', ['run', '+zero']],
  ])('exits 2 when %s is not a number', async (_label, argv) => {
    const result = await invokeRun(argv, makeConfig(), { cwd: makeStudy(), env: {} });

    expect(result.code).toBe(ExitCode.Usage);
  });

  /**
   * The replicate flags are covered **one at a time**, and the pair is asserted
   * as a refusal below.
   *
   * These two tests earn their keep on their own merits: each asserts that a
   * replicate flag composes with every other `run` flag §1 lists — `--arm`,
   * `--max-calls`, `--dry-run`, `--retry-refused` — which is a combination §1
   * does fix. What they deliberately no longer do is put `-n` and `+N` in one
   * argv: contract §1, amended 2026-08-16, makes that pair a usage error, and
   * the test that once accepted it is now the exit-2 assertion that follows.
   */
  it('accepts -n with --arm, --max-calls, --dry-run and --retry-refused together', async () => {
    const study = makeStudy();

    const result = await invokeRun(
      ['run', '-n', '2', '--arm', 'A', '--max-calls', '8', '--dry-run', '--retry-refused'],
      makeConfig(),
      { cwd: study, env: {} },
    );

    expect(result.code).toBe(ExitCode.Success);
  });

  it('accepts +N with --arm, --max-calls, --dry-run and --retry-refused together', async () => {
    const study = makeStudy();

    const result = await invokeRun(
      ['run', '+2', '--arm', 'A', '--max-calls', '8', '--dry-run', '--retry-refused'],
      makeConfig(),
      { cwd: study, env: {} },
    );

    expect(result.code).toBe(ExitCode.Success);
  });

  /**
   * Contract §1, amended 2026-08-16: "**`-n N` and `+N` together are a usage
   * error, exit 2.** One is a target and the other a delta, so neither is a
   * special case of the other, and the difference between them is the whole
   * cost of a run — `run -n 8 +2` could mean *ensure eight* or *add two*."
   *
   * Both orders are asserted, because either order is the same mistake and a
   * check written per token would refuse only one of them.
   */
  it.each([
    ['-n before +N', ['run', '-n', '8', '+2']],
    ['+N before -n', ['run', '+2', '-n', '8']],
  ])('exits 2 when %s — §1 refuses the pair rather than letting one win', async (_label, argv) => {
    const fake = createFakeProvider();

    const result = await invoke(argv, {
      cwd: makeStudy(),
      env: {},
      seams: {
        createProvider: (): Provider => fake.provider,
        importModule: (): Promise<unknown> => Promise.resolve({ default: makeConfig() }),
      },
    });

    expect(result.code).toBe(ExitCode.Usage);
    // Refused before anything could be sent — this is a spend rule, and the
    // ambiguity is over how much a run costs.
    expect(fake.submits).toHaveLength(0);
  });

  /**
   * The refusal's **message** is the whole value of refusing: one retyped
   * command is the entire cost, but only if the operator is told which flag
   * expresses what they meant. §1's own reasoning is the model, so the message
   * must name both flags, say which is the target and which the delta, and give
   * the single flag for each intent.
   */
  it('names both flags, which is the target and which the delta, and the fix for each intent', async () => {
    const result = await invokeRun(['run', '-n', '8', '+2'], makeConfig(), {
      cwd: makeStudy(),
      env: {},
    });

    expect(result.code).toBe(ExitCode.Usage);
    expect(result.err).toContain('-n 8');
    expect(result.err).toContain('+2');
    expect(result.err).toMatch(/-n 8 is a target/u);
    expect(result.err).toMatch(/\+2 is a delta/u);
    expect(result.err).toContain('-n N to bring the study up to N replicates in total');
    expect(result.err).toContain('+N to add N more');
    expect(result.err).toContain('contract §1');
  });

  /**
   * The pair is a **flag-level** usage error, so it refuses in the parser —
   * before the study is resolved, exactly like an unknown flag or a boolean
   * given `=value`. The positional check is the one this file deliberately runs
   * *after* study resolution (see the `run extra` case above), and this is not
   * that.
   */
  it('refuses the pair before the study is even resolved, like every other flag error', async () => {
    const result = await invoke(['run', '-n', '8', '+2'], { cwd: makeNonStudy(), env: {} });

    expect(result.code).toBe(ExitCode.Usage);
    expect(result.err).not.toContain('E_NO_STUDY');
  });

  it('accepts --max-calls 0 as a real ceiling: nothing is started', async () => {
    const study = makeStudy();
    const fake = createFakeProvider();

    const result = await invoke(['run', '--max-calls', '0'], {
      cwd: study,
      env: {},
      seams: {
        createProvider: (): Provider => fake.provider,
        importModule: (): Promise<unknown> => Promise.resolve({ default: makeConfig() }),
      },
    });

    expect(result.code).toBe(ExitCode.Success);
    expect(fake.submits).toHaveLength(0);
    expect(result.out).toContain('1 not started');
  });

  it.each([
    ["--arm ''", ['run', '--arm', '']],
    ['--arm with only separators', ['run', '--arm', ',,']],
  ])('exits 2 on %s rather than silently running every arm', async (_label, argv) => {
    const result = await invokeRun(argv, makeConfig(), { cwd: makeStudy(), env: {} });

    expect(result.code).toBe(ExitCode.Usage);
  });

  it('prints the cost line and names the unrecorded failures as a subset of the failed count', async () => {
    const study = makeStudy();

    const result = await invoke(['run'], {
      cwd: study,
      env: {},
      seams: {
        createProvider: (): Provider => createFakeProvider().provider,
        runImpl: (): Promise<RunSummary> =>
          Promise.resolve(summary({ generated: 0, failed: 2, unrecordedFailures: 1 })),
      },
    });

    expect(result.code).toBe(ExitCode.PartialFailure);
    expect(result.out).toContain('2 failed (1 of them with no manifest record)');
    expect(result.out).toContain('cost: $');
    expect(result.err).toContain('could not be recorded in the manifest');
  });

  /**
   * Contract §6's definition of "unknown cost", printed without collapsing a
   * state into its neighbour: "Unknown cost counts only rows that were billed
   * and whose price is unknown — an `ok` or an `accepted: true` failure with
   * `costUsd: null`. A `cached` row contributes 0 and is never unknown; an
   * `accepted: false` refusal cost nothing and is likewise not unknown."
   *
   * The manifest below carries **both sides of §9's split**: a failure that
   * reached an accepted submit (billed, price unreported) and a refusal that
   * never did (charged nothing). Each of the four states is asserted with its
   * own number **and** its own label, so swapping "billed, unreported" for
   * "not charged" fails here — a rate-limit storm folded into the unknown-cost
   * count reads as dozens of unknown charges on a run fal charged nothing for.
   */
  it('prints all four cost states separately, each named for what it is', async () => {
    const study = makeStudy();
    const runId = '20260816-120000-abcdef';
    writeManifest(study, runId, [
      { requestKey: 'a', outcome: 'ok', costUsd: 0.25, billableUnits: 2, accepted: true },
      { requestKey: 'b', outcome: 'ok', costUsd: null, billableUnits: null, accepted: true },
      // Accepted, so billed, and §6 leaves `costUsd` null on a non-`ok` attempt
      // whose units the vendor did not report: real spend of unknown size.
      {
        requestKey: 'c',
        outcome: 'error',
        costUsd: null,
        billableUnits: 3,
        accepted: true,
        error: 'the poll ladder gave up on an accepted submit',
      },
      // Never accepted into the queue: a 422 refusal costs nothing, and must
      // not read as an unpriced charge.
      {
        requestKey: 'd',
        outcome: 'refused',
        costUsd: null,
        billableUnits: null,
        accepted: false,
        error: 'fake refused',
      },
      {
        requestKey: 'e',
        outcome: 'cached',
        costUsd: null,
        billableUnits: null,
        accepted: false,
        attempts: 0,
      },
    ]);

    const result = await invoke(['run'], {
      cwd: study,
      env: {},
      seams: {
        createProvider: (): Provider => createFakeProvider().provider,
        runImpl: (): Promise<RunSummary> =>
          Promise.resolve(summary({ runId, generated: 2, cached: 1, failed: 2 })),
      },
    });

    expect(result.out).toContain('cost: $0.2500 billed and reported');
    expect(result.out).toContain('2 row(s) billed with the amount unreported');
    expect(result.out).toContain('1 row(s) provably not charged');
    expect(result.out).toContain('1 cache hit(s), free');
    // **No over-reporting caveat.** §6 now rules `costUsd` is null on a
    // non-`ok` attempt unless `billableUnits` is present, so the total no
    // longer prices attempts nobody was charged for. The warning that used to
    // ride along here would now be false, and a false caveat teaches an
    // operator to distrust a number that is correct.
    expect(result.out).not.toContain('may not have been billed');
    expect(result.out).not.toMatch(/over-report/u);
    expect(result.out).not.toMatch(/[Pp]ending a contract/u);
  });

  /**
   * Contract §1: "A fault that is neither a named refusal nor a usage error
   * exits **1**, never 3, because by the time an unexpected fault reaches the
   * top the run may already have been billed and exit 3 claims nothing
   * started." The printed reason is asserted alongside the number, because the
   * number alone does not tell an operator whether to check the manifest before
   * re-running — and re-running is what pays twice.
   */
  it('reports an unexpected fault as exit 1, never exit 3, and says why (§1)', async () => {
    const study = makeStudy();

    const result = await invoke(['run'], {
      cwd: study,
      env: {},
      seams: {
        createProvider: (): Provider => createFakeProvider().provider,
        runImpl: (): Promise<RunSummary> => {
          throw new Error('EIO: the disk went away mid-run');
        },
      },
    });

    expect(result.code).toBe(ExitCode.PartialFailure);
    expect(result.code).not.toBe(ExitCode.Refused);
    expect(result.err).toContain('EIO: the disk went away mid-run');
    expect(result.err).toContain('may already have been billed');
    // §1's stated reason, not just its number: exit 3 would claim nothing
    // started, on a run that may already have been charged for.
    expect(result.err).toContain('refused to start');
    expect(result.err).toContain('manifest');
    for (const code of NAMED_CODES) expect(result.err).not.toContain(code);
  });

  it('exits 2 for an unknown --arm id, before the cross-product is built', async () => {
    const study = makeStudy();
    // This config would fail `E_KEY_COLLISION` — an exit-3 check that runs
    // **after** the cross-product. Getting exit 2 instead is the assertion that
    // the usage error is raised first.
    const collides = makeConfig({
      arms: [
        { id: 'A', endpoint: KNOWN_ENDPOINT },
        { id: 'B', endpoint: KNOWN_ENDPOINT },
      ],
      prompt: (): string => 'one prompt for every arm',
    });

    const collision = await invokeRun(['run'], collides, { cwd: study, env: {} });
    expect(collision.code).toBe(ExitCode.Refused);
    expect(collision.err).toContain('E_KEY_COLLISION');

    const result = await invokeRun(['run', '--arm', 'Z'], collides, { cwd: study, env: {} });

    expect(result.code).toBe(ExitCode.Usage);
    expect(result.err).toContain('Z');
    expect(result.err).not.toContain('E_KEY_COLLISION');
  });
});

// ---------------------------------------------------------------------------
// Contract §1's exit-3 table — every code reachable in this phase
// ---------------------------------------------------------------------------

/**
 * Eleven of §1's thirteen codes are reachable through this table.
 *
 * The other two are Phase 5's and are asserted in their own blocks below:
 * `E_NO_LFS` (`run`/`keep`/`drop`'s git-lfs precondition, driven through
 * `seams.assertLfs` because `git-lfs` **is** installed on this machine) and
 * `E_NO_REPO` (§11's refusal, driven through `seams.gitHelpers`). The
 * `explainNamedCode` assertion at the foot is what proves the exhaustive switch
 * carries a branch for every one of the thirteen.
 */
describe('the exit-3 table', () => {
  interface Case {
    code: NamedErrorCode;
    argv: readonly string[];
    build: (study: string) => RunConfig;
    study?: () => string;
  }

  const cases: readonly Case[] = [
    {
      code: 'E_NO_STUDY',
      argv: ['run'],
      build: (): RunConfig => makeConfig(),
      study: makeNonStudy,
    },
    {
      code: 'E_ENDPOINT_UNKNOWN',
      argv: ['run'],
      build: (): RunConfig => makeConfig({ arms: [{ id: 'A', endpoint: 'nobody/such/model' }] }),
    },
    {
      code: 'E_PARAM_COLLISION',
      argv: ['run'],
      build: (): RunConfig =>
        makeConfig({
          arms: [{ id: 'A', endpoint: KNOWN_ENDPOINT, params: { shared: 1 } }],
          subjects: [
            {
              id: 'S1',
              references: [{ file: 'in/a.png', role: 'photo', order: 1 }],
              params: { shared: 2 },
            },
          ],
        }),
    },
    {
      code: 'E_CAP_OVERRIDE_INVALID',
      argv: ['run'],
      build: (): RunConfig =>
        makeConfig({ arms: [{ id: 'A', endpoint: KNOWN_ENDPOINT, referenceCapOverride: 99 }] }),
    },
    {
      code: 'E_CONFIG_INVALID',
      argv: ['run'],
      build: (): RunConfig =>
        makeConfig({
          arms: [
            { id: 'A', endpoint: KNOWN_ENDPOINT },
            { id: 'A', endpoint: KNOWN_ENDPOINT, params: { quality: 'high' } },
          ],
        }),
    },
    {
      code: 'E_INPUT_INVALID',
      argv: ['run'],
      build: (): RunConfig =>
        makeConfig({
          subjects: [{ id: 'S1', references: [{ file: 'in/gone.png', role: 'photo', order: 1 }] }],
        }),
    },
    {
      code: 'E_CAP_UNKNOWN',
      argv: ['run'],
      build: (): RunConfig =>
        makeConfig({ arms: [{ id: 'A', endpoint: 'fal-ai/flux-2-max/edit' }] }),
    },
    {
      code: 'E_CAP_EXCEEDED',
      argv: ['run'],
      build: (): RunConfig =>
        makeConfig({
          subjects: [
            {
              id: 'S1',
              references: [1, 2, 3, 4, 5].map((order) => ({
                file: `in/r${String(order)}.png`,
                role: 'photo' as const,
                order,
              })),
            },
          ],
        }),
      study: (): string =>
        makeStudy(['in/r1.png', 'in/r2.png', 'in/r3.png', 'in/r4.png', 'in/r5.png']),
    },
    {
      code: 'E_KEY_COLLISION',
      argv: ['run'],
      build: (): RunConfig =>
        makeConfig({
          arms: [
            { id: 'A', endpoint: KNOWN_ENDPOINT },
            { id: 'B', endpoint: KNOWN_ENDPOINT },
          ],
          prompt: (): string => 'one prompt for every arm',
        }),
    },
    {
      code: 'E_NOT_CANONICAL',
      argv: ['run'],
      build: (): RunConfig =>
        makeConfig({ arms: [{ id: 'A', endpoint: KNOWN_ENDPOINT, params: { scale: Infinity } }] }),
    },
  ];

  it.each(cases.map((entry) => [entry.code, entry] as const))(
    '%s exits 3 and prints its named code',
    async (_label, entry) => {
      const study = (entry.study ?? makeStudy)();

      const result = await invokeRun(entry.argv, entry.build(study), { cwd: study, env: {} });

      expect(result.code).toBe(ExitCode.Refused);
      expect(result.err).toContain(entry.code);
    },
  );

  it('E_NO_CREDENTIAL — checked on `run`, and on `run` only, and never under --dry-run', async () => {
    delete process.env['FAL_KEY'];
    const study = makeStudy();
    const nowhere = makeNonStudy();

    const refused = await invoke(['run'], {
      cwd: study,
      // Absent through the seam, not through the process — see
      // `withoutCredential` below.
      env: { FAL_KEY: undefined },
      seams: {
        credentialOptions: { homeDir: nowhere, toolDir: nowhere },
        importModule: (): Promise<unknown> => Promise.resolve({ default: makeConfig() }),
      },
    });

    expect(refused.code).toBe(ExitCode.Refused);
    expect(refused.err).toContain('E_NO_CREDENTIAL');
    // The message never carries a credential value — only the paths consulted.
    expect(refused.err).not.toContain('dummy-key-for-tests');
    // §1's guidance names the carve-out, so the operator who hits this learns
    // that the preview is still available to them.
    expect(refused.err).toContain('--dry-run');

    // The same invocation with --dry-run succeeds: §1 scopes the row to "`run`,
    // **except under `--dry-run`** — the preview sends nothing, so the
    // credential is provably unused". No credential exists anywhere on §12's
    // order here, so this passing is proof the check did not run.
    const preview = await invoke(['run', '--dry-run'], {
      cwd: study,
      env: { FAL_KEY: undefined },
      seams: {
        credentialOptions: { homeDir: nowhere, toolDir: nowhere },
        importModule: (): Promise<unknown> => Promise.resolve({ default: makeConfig() }),
      },
    });

    expect(preview.code).toBe(ExitCode.Success);
    expect(preview.err).not.toContain('E_NO_CREDENTIAL');

    // A read-only command in the same state runs to completion: §1 scopes the
    // check to `run`.
    writeManifest(study, '20260816-090000-aaaaaa', [{ prompt: 'still readable' }]);
    const readOnly = await invoke(['show', 'k1'], { cwd: study, env: {} });

    expect(readOnly.code).toBe(ExitCode.Success);
    expect(readOnly.out).toContain('still readable');
  });

  /**
   * **§12's inputs travel on `CliOptions.env`, the same object §1's
   * `$MEDIA_LAB_STUDY` travels on.**
   *
   * Before this seam existed, `$FAL_KEY` and `$MEDIA_LAB_ENV` were read
   * straight off `process.env`, so an in-process caller could supply a study
   * but not a credential and had to mutate process-global state to say anything
   * about one. Three credential probes in this phase produced wrong answers for
   * exactly that reason — a probe that leaves the machine's own
   * `~/.config/media-lab/.env` reachable proves only that the machine has one.
   *
   * Both halves are asserted, and **neither test body touches `process.env`**:
   * the ambient process here still carries the dummy key, and the invocation
   * that suppresses it still refuses.
   */
  it('reads §12’s credential inputs from CliOptions.env, not from the process', async () => {
    const study = makeStudy();
    const nowhere = makeNonStudy();
    let handed: string | null = null;

    const supplied = await invoke(['run', '--dry-run'], {
      cwd: study,
      env: { FAL_KEY: 'supplied-through-the-seam' },
      seams: {
        credentialOptions: { homeDir: nowhere, toolDir: nowhere },
        importModule: (): Promise<unknown> => Promise.resolve({ default: makeConfig() }),
      },
    });
    expect(supplied.code).toBe(ExitCode.Success);

    // The supplied value is what reaches the provider factory — the seam
    // carries the credential, it does not merely fail to block it.
    const used = await invoke(['run'], {
      cwd: study,
      env: { FAL_KEY: 'supplied-through-the-seam' },
      seams: {
        credentialOptions: { homeDir: nowhere, toolDir: nowhere },
        createProvider: (credentials: string): Provider => {
          handed = credentials;
          return createFakeProvider().provider;
        },
        importModule: (): Promise<unknown> => Promise.resolve({ default: makeConfig() }),
      },
    });
    expect(used.code).toBe(ExitCode.Success);
    expect(handed).toBe('supplied-through-the-seam');

    // And suppressing it through the same seam refuses, while `process.env`
    // still carries the dummy key this suite sets.
    expect(process.env['FAL_KEY']).toBe(DUMMY_CREDENTIAL);
    const refused = await invoke(['run'], {
      cwd: study,
      env: { FAL_KEY: undefined },
      seams: {
        credentialOptions: { homeDir: nowhere, toolDir: nowhere },
        importModule: (): Promise<unknown> => Promise.resolve({ default: makeConfig() }),
      },
    });

    expect(refused.code).toBe(ExitCode.Refused);
    expect(refused.err).toContain('E_NO_CREDENTIAL');
  });

  it('E_NO_LFS and E_NO_REPO are in the vocabulary, and Phase 5 checks both', () => {
    expect(NAMED_CODES).toContain('E_NO_LFS');
    expect(explainNamedCode('E_NO_LFS')).toMatch(/git lfs/iu);
    expect(NAMED_CODES).toContain('E_NO_REPO');
    expect(explainNamedCode('E_NO_REPO')).toMatch(/git repository/iu);
    // §1 scopes the row to the three helpers, and the guidance says so — an
    // operator who hits it on `keep` learns it will not hit them on `sheet`.
    expect(explainNamedCode('E_NO_REPO')).toMatch(/keep/u);
    expect(explainNamedCode('E_NO_REPO')).toMatch(/log/u);
  });

  /**
   * §1's table grew to **thirteen** on 2026-08-16 when `E_NO_REPO` was ruled in
   * — the mechanism working, not failing: §11 mandated a refusal, Phase 5 found
   * no row, reported the gap rather than inventing a code, and shipped an
   * interim mapped to exit 1 until the row existed.
   *
   * The count is asserted as a literal rather than derived from `NAMED_CODES`,
   * for the reason `cli.ts` gives at the constant: a length compared against its
   * own array is a check that cannot fail.
   */
  it('explains every one of the thirteen codes, and only those thirteen', () => {
    expect(NAMED_CODES).toHaveLength(13);
    for (const code of NAMED_CODES) expect(explainNamedCode(code)).not.toBe('');
  });
});

// ---------------------------------------------------------------------------
// Contract §1's `--dry-run` carve-out — the credential, and only the credential
// ---------------------------------------------------------------------------

/**
 * §1's `E_NO_CREDENTIAL` row is scoped: "`run`, **except under `--dry-run`** —
 * the preview sends nothing, so the credential is provably unused, and refusing
 * there makes the one spend-free command the one a new operator cannot run."
 *
 * The carve-out is **one check wide**. Everything else §1 requires of a dry run
 * still fires, and this block asserts each stage of the order separately, with
 * no credential anywhere on §12's resolution order: study resolution, the
 * config load and its named codes, and the whole-cross-product validation that
 * runs "before any call". A carve-out that quietly swallowed the rest would
 * turn the preview — the command an operator reaches for precisely to find out
 * whether a config is sound — into the one command that cannot tell them.
 */
describe('--dry-run and the credential (contract §1)', () => {
  /**
   * No `FAL_KEY`, and §12's file order pointed at a directory holding none.
   *
   * The absence is stated **through the seam** — `env: { FAL_KEY: undefined }`
   * plus `credentialOptions` pointing candidates 2 and 3 at empty directories —
   * so it holds on a machine that has a real `~/.config/media-lab/.env` exactly
   * as it does on CI, which has none. The `delete` on `process.env` remains
   * only so a path that still reads the process cannot rescue the test.
   */
  function withoutCredential(study: string, config: RunConfig): Partial<CliOptions> {
    delete process.env['FAL_KEY'];
    return {
      cwd: study,
      env: { FAL_KEY: undefined },
      seams: {
        credentialOptions: { homeDir: makeNonStudy(), toolDir: makeNonStudy() },
        importModule: (): Promise<unknown> => Promise.resolve({ default: config }),
      },
    };
  }

  it('previews a whole study with no credential in the environment or on disk', async () => {
    const study = makeStudy();

    const result = await invoke(['run', '--dry-run'], withoutCredential(study, makeConfig()));

    expect(result.code).toBe(ExitCode.Success);
    expect(`${result.out}\n${result.err}`).toContain('[dry-run]');
    for (const code of NAMED_CODES) expect(result.err).not.toContain(code);
  });

  it('allocates no runId and writes no manifest for the preview (§3)', async () => {
    const study = makeStudy();

    const result = await invoke(['run', '--dry-run'], withoutCredential(study, makeConfig()));

    expect(result.out).toContain('no runId was allocated');
    expect(existsSync(path.join(study, 'out'))).toBe(false);
  });

  it('still exits 3 with E_NO_STUDY — study resolution precedes the credential', async () => {
    const result = await invoke(
      ['run', '--dry-run'],
      withoutCredential(makeNonStudy(), makeConfig()),
    );

    expect(result.code).toBe(ExitCode.Refused);
    expect(result.err).toContain('E_NO_STUDY');
  });

  it('still exits 3 with a config-load code — only the credential check is skipped', async () => {
    const study = makeStudy();

    const result = await invoke(
      ['run', '--dry-run'],
      withoutCredential(study, makeConfig({ arms: [{ id: 'A', endpoint: 'nobody/such/model' }] })),
    );

    expect(result.code).toBe(ExitCode.Refused);
    expect(result.err).toContain('E_ENDPOINT_UNKNOWN');
  });

  it('still validates the whole cross-product before any call', async () => {
    const study = makeStudy();
    const collides = makeConfig({
      arms: [
        { id: 'A', endpoint: KNOWN_ENDPOINT },
        { id: 'B', endpoint: KNOWN_ENDPOINT },
      ],
      prompt: (): string => 'one prompt for every arm',
    });

    const result = await invoke(['run', '--dry-run'], withoutCredential(study, collides));

    expect(result.code).toBe(ExitCode.Refused);
    expect(result.err).toContain('E_KEY_COLLISION');
  });

  it('hands the runner a provider that cannot send anything', async () => {
    const study = makeStudy();
    let handed: Provider | null = null;

    const result = await invoke(['run', '--dry-run'], {
      ...withoutCredential(study, makeConfig()),
      seams: {
        credentialOptions: { homeDir: makeNonStudy(), toolDir: makeNonStudy() },
        importModule: (): Promise<unknown> => Promise.resolve({ default: makeConfig() }),
        runImpl: (options): Promise<RunSummary> => {
          handed = options.provider;
          return Promise.resolve(summary({ runId: null, dryRun: true, generated: 0 }));
        },
      },
    });

    expect(result.code).toBe(ExitCode.Success);
    // Not merely unused: unusable. No credential was read, so a runner that
    // reached for the network on a preview fails loudly rather than issuing an
    // unauthenticated request the operator was told cost nothing.
    const provider = handed as unknown as Provider;
    expect(() => provider.submit({} as ProviderRequest, {} as CallBudget)).toThrow(/dry-run/u);
    expect(() => provider.upload(new Uint8Array(1), 'a.png')).toThrow(/dry-run/u);
  });

  it('still reads the credential on a plain `run`', async () => {
    const study = makeStudy();

    const result = await invoke(['run'], withoutCredential(study, makeConfig()));

    expect(result.code).toBe(ExitCode.Refused);
    expect(result.err).toContain('E_NO_CREDENTIAL');
  });
});

// ---------------------------------------------------------------------------
// Phase 5 — the `git lfs` assert (step 5.5) and the `keep`/`drop`/`log` wiring
// ---------------------------------------------------------------------------

/**
 * Contract §1's `E_NO_LFS` row: "`git lfs` not installed | `run`, `keep`, `drop`
 * — **not** the read-only commands, and **not `run --dry-run`**, which writes no
 * object and stages nothing, exactly as the `E_NO_CREDENTIAL` row is scoped".
 *
 * Quoted in full deliberately: an earlier version stopped the quotation before
 * the `--dry-run` clause, directly above the test that implements it.
 *
 * **The absent case is injected, never taken from the machine.** `git-lfs` is
 * installed here (3.7.1, verified 2026-08-16), so
 * phase-5-git-helpers.md's "verified: `git lfs version` fails on this machine"
 * is stale and a test driving the real binary would assert nothing on this
 * machine. What is asserted is **which commands call the assert**, which is the
 * whole of step 5.5's wiring.
 */
describe('the git-lfs assert (contract §1, step 5.5)', () => {
  /** The assert as it behaves with `git-lfs` absent — §1's exit 3 and its code. */
  function absentLfs(): () => void {
    return (): void => {
      throw new MediaLabError(
        'E_NO_LFS',
        'git lfs is not installed (injected absence — the machine has 3.7.1)',
        ExitCode.Refused,
      );
    };
  }

  it('fires on `run`, refusing before the runner is reached', async () => {
    const study = makeStudy();
    let ran = false;

    const result = await invoke(['run'], {
      cwd: study,
      env: {},
      seams: {
        assertLfs: absentLfs(),
        importModule: (): Promise<unknown> => Promise.resolve({ default: makeConfig() }),
        createProvider: (): Provider => createFakeProvider().provider,
        runImpl: (): Promise<RunSummary> => {
          ran = true;
          return Promise.resolve(summary());
        },
      },
    });

    expect(result.code).toBe(ExitCode.Refused);
    expect(result.err).toContain('E_NO_LFS');
    // `run` writes into `out/objects/`, an LFS pattern (§4). Refusing after the
    // calls would refuse a study that had already been paid for.
    expect(ran).toBe(false);
  });

  /**
   * §1's `E_NO_LFS` row, amended 2026-08-16: the check is scoped to "`run`,
   * `keep`, `drop` — **not** the read-only commands, and **not `run --dry-run`**,
   * which writes no object and stages nothing, exactly as the
   * `E_NO_CREDENTIAL` row is scoped."
   *
   * **Asserted by the call count, never by the exit status.** `git-lfs` is
   * installed on this machine (3.7.1), so a status assertion would pass against
   * an implementation that called a *real*, passing assert — the
   * check-that-cannot-fail this plan keeps producing. The injected assert
   * throws, so a zero count is the only way this test is green, and it goes red
   * the moment the call is made unconditionally again.
   */
  it('never fires under `run --dry-run`, which writes no object and stages nothing', async () => {
    const study = makeStudy();
    let asserts = 0;
    let ran = false;

    const result = await invoke(['run', '--dry-run'], {
      cwd: study,
      env: {},
      seams: {
        assertLfs: (): void => {
          asserts += 1;
          throw new MediaLabError(
            'E_NO_LFS',
            'must never be called under --dry-run',
            ExitCode.Refused,
          );
        },
        importModule: (): Promise<unknown> => Promise.resolve({ default: makeConfig() }),
        runImpl: (): Promise<RunSummary> => {
          ran = true;
          return Promise.resolve(summary());
        },
      },
    });

    expect(asserts).toBe(0);
    expect(result.err).not.toContain('E_NO_LFS');
    expect(result.code).not.toBe(ExitCode.Refused);
    // The preview really ran: the carve-out lets the one spend-free command
    // through rather than merely reordering the refusal.
    expect(ran).toBe(true);
  });

  it.each([
    ['keep', ['keep', 'a why']],
    ['drop', ['drop', 'a why']],
  ])('fires on `%s`, before the helper stages anything', async (verdict, argv) => {
    const calls: string[] = [];

    const result = await invoke(argv, {
      cwd: makeStudy(),
      env: {},
      seams: {
        assertLfs: absentLfs(),
        gitHelpers: {
          keep: (): void => {
            calls.push('keep');
          },
          drop: (): void => {
            calls.push('drop');
          },
        },
      },
    });

    expect(result.code).toBe(ExitCode.Refused);
    expect(result.err).toContain('E_NO_LFS');
    // The money line: `keep` commits and `drop` additionally discards
    // working-tree state, both against a live product repository. Neither may
    // run once §1 has refused.
    expect(calls).toStrictEqual([]);
    expect(verdict).not.toBe('');
  });

  /**
   * §1: "**not** the read-only commands"; phase-5-git-helpers.md's reason: "a
   * blanket assert makes the offline half of the tool unusable until LFS is
   * installed."
   *
   * Asserted by **counting the calls**, not by checking the exit status. A
   * status assertion would pass on a command that called a *passing* assert,
   * which is precisely the check-that-cannot-fail this plan keeps producing —
   * so the injected assert throws, and the count proves it was never reached.
   */
  it('never fires on sheet, show, grades import or log', async () => {
    const study = makeStudy();
    const runId = '20260816-090000-aaaaaa';
    writeManifest(study, runId, [{ prompt: 'readable' }]);
    const exportFile = path.join(makeDir('media-lab-cli-grades-'), 'g.jsonl');
    writeFileSync(
      exportFile,
      `${JSON.stringify({ requestKey: 'k1', verdict: 'keep', at: '2026-08-16T00:00:00.000Z' })}\n`,
      'utf8',
    );

    for (const argv of [
      ['sheet', runId],
      ['show', 'k1'],
      ['grades', 'import', exportFile],
      ['log'],
    ]) {
      let asserts = 0;

      const result = await invoke(argv, {
        cwd: study,
        env: {},
        seams: {
          assertLfs: (): void => {
            asserts += 1;
            throw new MediaLabError('E_NO_LFS', 'must never be called here', ExitCode.Refused);
          },
          importModule: (): Promise<unknown> => Promise.resolve({ default: makeConfig() }),
          gitHelpers: { log: (): void => undefined },
        },
      });

      expect(asserts).toBe(0);
      expect(result.err).not.toContain('E_NO_LFS');
      expect(result.code).not.toBe(ExitCode.Refused);
    }
  });
});

/**
 * Steps 5.1–5.4 as the CLI reaches them. The helpers' own behaviour — the
 * trailer block, the restore, the sanitisation rules — is asserted against real
 * repositories in `git.unit.test.ts`; what is asserted here is the **order**,
 * which is where the money rules live.
 */
describe('keep and drop (contract §1, §11)', () => {
  interface Recorded {
    verdict: 'keep' | 'drop';
    studyDir: string;
    why: string;
  }

  function recorder(into: Recorded[]): NonNullable<CliOptions['seams']>['gitHelpers'] {
    return {
      keep: (options): void => {
        into.push({ verdict: 'keep', studyDir: options.studyDir, why: options.why });
      },
      drop: (options): void => {
        into.push({ verdict: 'drop', studyDir: options.studyDir, why: options.why });
      },
    };
  }

  it.each([
    ['keep', 'keep' as const],
    ['drop', 'drop' as const],
  ])('%s hands the resolved study and the raw why to its own helper', async (argv0, verdict) => {
    const study = makeStudy();
    const calls: Recorded[] = [];

    const result = await invoke([argv0, 'warm palette, 3 plates'], {
      cwd: study,
      env: {},
      seams: { gitHelpers: recorder(calls) },
    });

    expect(result.code).toBe(ExitCode.Success);
    expect(calls).toStrictEqual([
      { verdict, studyDir: study, why: 'warm palette, 3 plates' },
    ]);
  });

  /**
   * **The argv-first rule, on the half that cannot be retrofitted.**
   *
   * Contract §1: "Every usage error is decided from argv alone, before the study
   * is resolved… `E_NO_STUDY` describes the environment and cannot be the answer
   * to a command that was malformed before the environment was consulted."
   *
   * Every row runs in a directory with **no `run.config.ts`**. A `<why>` that
   * commitlint would abort on is malformed in every directory, so answering it
   * with `E_NO_STUDY` would misdescribe it exactly as a late positional check
   * would — and §11's real guarantee, "a sanitisation failure exits 2 before
   * anything is staged", is only worth anything if nothing between argv and the
   * sanitiser can pre-empt it.
   */
  it.each([
    ['no <why> at all', ['keep'], /missing argument/u],
    ['a second positional', ['keep', 'one', 'two'], /unexpected argument/u],
    ['an empty <why>', ['keep', '   '], /subject-empty/u],
    ['an all-caps <why>', ['keep', 'WARM PALETTE'], /upper-case/u],
    ['a Pascal-Case <why>', ['drop', 'Warm Palette, 3 Plates'], /Pascal-Case/u],
  ])('refuses %s from argv alone, outside a study', async (_label, argv, message) => {
    const calls: Recorded[] = [];

    const result = await invoke(argv, {
      cwd: makeNonStudy(),
      env: {},
      seams: { gitHelpers: recorder(calls) },
    });

    expect(result.code).toBe(ExitCode.Usage);
    expect(result.err).toMatch(message);
    expect(result.err).not.toContain('E_NO_STUDY');
    expect(calls).toStrictEqual([]);
  });

  /**
   * §11's refusal conditions, end to end through the **real** helper: a study
   * that is not inside a git repository. `E_NO_REPO` is §1's thirteenth code
   * (2026-08-16) and exit 3 — refused to start, nothing staged.
   */
  it('surfaces E_NO_REPO with exit 3 when the study is not inside a repository', async () => {
    const result = await invoke(['keep', 'a why'], { cwd: makeStudy(), env: {} });

    expect(result.code).toBe(ExitCode.Refused);
    expect(result.err).toContain('E_NO_REPO');
    // §1: "Exit 3 always prints a named code" — and the guidance beneath it.
    expect(result.err).toContain('shells over git');
  });
});

describe('log (contract §11, step 5.3)', () => {
  it('resolves the study, calls the helper and exits 0, with no LFS assert', async () => {
    const study = makeStudy();
    const seen: string[] = [];
    let asserts = 0;

    const result = await invoke(['log'], {
      cwd: study,
      env: {},
      seams: {
        assertLfs: (): void => {
          asserts += 1;
        },
        gitHelpers: {
          log: (options): void => {
            seen.push(options.studyDir);
          },
        },
      },
    });

    expect(result.code).toBe(ExitCode.Success);
    expect(seen).toStrictEqual([study]);
    expect(asserts).toBe(0);
  });

  it('refuses an unexpected positional from argv alone, outside a study', async () => {
    const result = await invoke(['log', 'extra'], { cwd: makeNonStudy(), env: {} });

    expect(result.code).toBe(ExitCode.Usage);
    expect(result.err).toContain('unexpected argument');
    expect(result.err).not.toContain('E_NO_STUDY');
  });
});

/**
 * **A value flag given twice is a usage error, exit 2** — contract §1, ruled
 * 2026-08-16. It was unimplemented until this step: `parseArgs` did
 * `parsed.values.set(name, value)` and `+N` overwrote, both silently last-wins.
 *
 * §1's own reason is the spend ceiling: "`--max-calls 2 --max-calls 9` quietly
 * authorising nine calls is the failure the ceiling exists to prevent, arriving
 * through the parser." So the ceiling row asserts the **number** reaches nobody,
 * not merely that the exit status is 2.
 */
describe('a value flag given twice (contract §1)', () => {
  it('refuses --max-calls twice, and the runner never sees either number', async () => {
    const study = makeStudy();
    const seen: (number | undefined)[] = [];

    const result = await invoke(['run', '--max-calls', '2', '--max-calls', '9'], {
      cwd: study,
      env: {},
      seams: {
        importModule: (): Promise<unknown> => Promise.resolve({ default: makeConfig() }),
        createProvider: (): Provider => createFakeProvider().provider,
        runImpl: (options): Promise<RunSummary> => {
          seen.push(options.maxCalls);
          return Promise.resolve(summary());
        },
      },
    });

    expect(result.code).toBe(ExitCode.Usage);
    // Not last-wins: the nine never reaches the budget. This is the assertion
    // the rule exists for — a status check alone would pass on a parser that
    // took the 9 and then failed for some other reason.
    expect(seen).toStrictEqual([]);
    // §1's reason travels in the message, so an operator learns what the
    // accepted spelling would have authorised.
    expect(result.err).toContain('spend ceiling');
    expect(result.err).toContain('9');
  });

  it.each([
    ['-n twice', ['run', '-n', '4', '-n', '8']],
    ['+N twice', ['run', '+2', '+3']],
    ['--max-calls twice, attached form', ['run', '--max-calls=2', '--max-calls=9']],
    ['--study twice on run', ['run', '--study', 'a', '--study', 'b']],
  ])('refuses %s', async (_label, argv) => {
    const result = await invoke(argv, {
      cwd: makeNonStudy(),
      env: {},
      seams: {
        importModule: (): Promise<unknown> => Promise.resolve({ default: makeConfig() }),
        runImpl: (): Promise<RunSummary> => {
          throw new Error('the runner must never be reached for a repeated flag');
        },
      },
    });

    expect(result.code).toBe(ExitCode.Usage);
    expect(result.err).toContain('was given twice');
    // Argv alone: refused in a directory that is not a study at all.
    expect(result.err).not.toContain('E_NO_STUDY');
  });

  /**
   * The rule lives in the parser, so it holds for **every** command and every
   * value flag — including one whose command has nothing else to validate. It
   * is asserted on `keep` as well as `run` because that is the property that
   * makes it structural rather than three call sites remembering a rule.
   */
  it('holds on keep, ahead of both study resolution and the helper', async () => {
    let called = false;

    const result = await invoke(['keep', 'a why', '--study', 'a', '--study', 'b'], {
      cwd: makeNonStudy(),
      env: {},
      seams: {
        gitHelpers: {
          keep: (): void => {
            called = true;
          },
        },
      },
    });

    expect(result.code).toBe(ExitCode.Usage);
    expect(result.err).toContain('--study was given twice');
    expect(result.err).not.toContain('E_NO_STUDY');
    expect(called).toBe(false);
  });

  it('still accepts a flag given once, so the refusal is not blanket', async () => {
    const study = makeStudy();
    const seen: (number | undefined)[] = [];

    const result = await invoke(['run', '--max-calls', '9'], {
      cwd: study,
      env: {},
      seams: {
        importModule: (): Promise<unknown> => Promise.resolve({ default: makeConfig() }),
        createProvider: (): Provider => createFakeProvider().provider,
        runImpl: (options): Promise<RunSummary> => {
          seen.push(options.maxCalls);
          return Promise.resolve(summary());
        },
      },
    });

    expect(result.code).toBe(ExitCode.Success);
    expect(seen).toStrictEqual([9]);
  });
});
