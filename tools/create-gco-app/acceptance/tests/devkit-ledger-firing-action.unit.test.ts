/**
 * UNIT — the `ledger-firing` composite action, EXECUTED.
 *
 * WHAT IS GUARDED. `.github/actions/ledger-firing/action.yml` runs create-gco-app's
 * `check-override-firing.ts` against a caller's `osv-scanner.toml` and its scan log, so
 * that an override which fires nothing fails CI instead of reading as active licence
 * policy forever (gco-devkit#237). It converts exactly one failure into a pass: the
 * tool's own empty-region line, for the region it was asked to check, and nothing else.
 *
 * WHY EXECUTED RATHER THAN READ. What goes wrong here is behaviour: which exit is
 * converted, whether stderr is compared whole or searched, whether the region reaches
 * the tool, whether a Node warning slips past. A test that grepped the YAML would pass
 * on a body that says the right words and does the wrong thing. So both `run:` bodies
 * are taken from `action.yml` and executed verbatim under GitHub's composite `bash`
 * form, with `GITHUB_ACTION_PATH` pointing at this checkout's action directory and
 * `RUNNER_TEMP` at a temp dir. The install is the real `npm ci` from the committed
 * lockfile and the check is the real script under plain `node`, so a Renovate bump of
 * `smol-toml` arrives here as a red pull request.
 *
 * WHY `.unit.test.ts`. It reads `DEVKIT_ROOT` and scaffolds nothing, so under the
 * DEFAULT config it gates every PR, as its `devkit-*.unit.test.ts` siblings do.
 *
 * The fixtures under `acceptance/fixtures/ledger-firing/` are real: gco-wiki's ledger
 * with its own `scan:osv` output, and gco-iam's ledger with a scan that exited 1 on
 * vulnerabilities (gco-iam a1341023). Every other ledger is built below from named
 * entries, so each cell shows the one shape it is about.
 */

import { execFile } from 'node:child_process';
import { existsSync } from 'node:fs';
import { copyFile, mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { promisify } from 'node:util';
import { parse as parseYaml } from 'yaml';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { DEVKIT_ROOT, PACKAGE_ROOT } from '../harness/devkit-root.js';

const execFileAsync = promisify(execFile);

const ACTION_DIR = path.join(DEVKIT_ROOT, '.github/actions/ledger-firing');
const FIXTURES = path.join(PACKAGE_ROOT, 'acceptance/fixtures/ledger-firing');
const SCRIPT = path.join(PACKAGE_ROOT, 'scripts/check-override-firing.ts');
const INSTALL_STEP = 'Install the ledger parser (outside every checkout)';
const CHECK_STEP = 'Check every override fired';

const VACUOUS_ALL =
  'No entries in region(s) baseline, hand-authored — nothing was checked. A vacuous pass is not a pass.\n';
const VACUOUS_HAND =
  'No entries in region(s) hand-authored — nothing was checked. A vacuous pass is not a pass.\n';
const NOTICE_ALL =
  '::notice title=Ledger firing::region(s) baseline, hand-authored of osv-scanner.toml hold no [[PackageOverrides]] entry, so there was nothing to check. The first entry added there is checked by the run that adds it.\n';
const NOTICE_HAND =
  '::notice title=Ledger firing::region(s) hand-authored of osv-scanner.toml hold no [[PackageOverrides]] entry, so there was nothing to check. The first entry added there is checked by the run that adds it.\n';
const BASELINE_REFUSAL =
  "::error title=Ledger firing::region 'baseline' proves the scaffolder template's own baseline block, never a consumer's ledger. Pass 'hand-authored' for a generated ledger or 'all' for a hand-maintained one.\n";
const EMPTY_LOG_REFUSAL =
  '::error title=Ledger firing::the log input is empty. Pass the path, relative to the job workspace, of the file the scan step wrote its output to.\n';
const MISSING_LEDGER_REFUSAL =
  "::error title=Ledger firing::no osv-scanner.toml at the workspace root. This action always reads ./osv-scanner.toml from the job's working directory, whatever a caller's config-path input names, so the ledger must sit at the repository root.\n";
const MISSING_LOG_REFUSAL =
  '::error title=Ledger firing::the file the log input names does not exist. Pass the path, relative to the job workspace, of the file the scan step wrote its output to (gco-osv-scan.yml writes osv-scan.log).\n';

interface Step {
  name?: string;
  uses?: string;
  with?: Record<string, unknown>;
  shell?: string;
  env?: Record<string, string>;
  run?: string;
}

interface Action {
  inputs?: Record<string, unknown>;
  runs?: { using?: string; steps?: Step[] };
}

interface RunResult {
  readonly code: number;
  readonly stdout: string;
  readonly stderr: string;
}

let action: Action;
let steps: Step[];
let scratch: string;
let home: string;
let runnerTemp: string;

const stepNamed = (name: string): Step => {
  const step = steps.find((candidate) => candidate.name === name);
  if (step === undefined || typeof step.run !== 'string') {
    throw new Error(
      `action.yml: no step ${JSON.stringify(name)} with a run: body — it was renamed or removed, ` +
        'and every cell below was about to pass vacuously',
    );
  }
  return step;
};

/**
 * Execute a `run:` body verbatim, the way GitHub runs a composite `shell: bash` step:
 * written to a file and run as `bash --noprofile --norc -eo pipefail {0}`. The
 * environment is PATH, a throwaway HOME (so no developer `.npmrc` credential is read),
 * and exactly the variables the row names.
 */
const runBody = async (body: string, cwd: string, env: Record<string, string>): Promise<RunResult> => {
  const script = path.join(scratch, `body-${Math.random().toString(36).slice(2)}.sh`);
  await writeFile(script, body, 'utf8');
  try {
    const { stdout, stderr } = await execFileAsync(
      'bash',
      ['--noprofile', '--norc', '-eo', 'pipefail', script],
      { cwd, env: { PATH: process.env['PATH'] ?? '', HOME: home, ...env } },
    );
    return { code: 0, stdout, stderr };
  } catch (error) {
    const failure = error as { code?: number; stdout?: string; stderr?: string };
    return { code: failure.code ?? -1, stdout: failure.stdout ?? '', stderr: failure.stderr ?? '' };
  }
};

const entry = (name: string): string =>
  `[[PackageOverrides]]\nname = "${name}"\nlicense.ignore = true\nreason = "fixture"\n`;

const BEGIN = '# --- BEGIN template-managed overrides (generated first-party + baseline; do not hand-edit) ---\n';
const END = '# --- END template-managed overrides. Hand-authored entries below. ---\n';

/** A ledger built from named entries, one region at a time. */
const ledger = (parts: {
  above?: string[];
  template?: string[];
  hand?: string[];
  end?: boolean;
}): string =>
  [
    ...(parts.above ?? []).map(entry),
    BEGIN,
    ...(parts.template ?? []).map(entry),
    ...(parts.end === false ? [] : [END]),
    ...(parts.hand ?? []).map(entry),
  ].join('\n');

const fixture = (name: string): Promise<string> => readFile(path.join(FIXTURES, name), 'utf8');

/** A workspace holding `osv-scanner.toml` and `osv-scan.log`, as the scan job leaves it. */
const workspace = async (toml: string, log: string): Promise<string> => {
  const dir = await mkdtemp(path.join(scratch, 'ws-'));
  await writeFile(path.join(dir, 'osv-scanner.toml'), toml, 'utf8');
  await writeFile(path.join(dir, 'osv-scan.log'), log, 'utf8');
  return dir;
};

/** Run the check step's body in a workspace, with the inputs mapped as `env:` maps them. */
const check = async (
  toml: string,
  log: string,
  region: string,
  temp: string = runnerTemp,
  extra: Record<string, string> = {},
): Promise<RunResult> =>
  runBody(stepNamed(CHECK_STEP).run!, await workspace(toml, log), {
    RUNNER_TEMP: temp,
    GITHUB_ACTION_PATH: ACTION_DIR,
    LOG: 'osv-scan.log',
    REGION: region,
    ...extra,
  });

/**
 * A stand-in for the tool that prints a chosen stderr and exits 1. Two cells need a
 * stderr the real tool cannot produce on demand: its vacuous line with something after
 * it, and the other region's vacuous line. The check body runs whatever sits at
 * `$RUNNER_TEMP/gco-ledger-firing/check-override-firing.ts`, so the stand-in is put
 * there, in a RUNNER_TEMP of its own, with a `type: module` manifest so Node itself
 * adds nothing to stderr.
 */
let stubTemp: string;

beforeAll(async () => {
  scratch = await mkdtemp(path.join(tmpdir(), 'gco-ledger-firing-'));
  home = await mkdtemp(path.join(scratch, 'home-'));
  runnerTemp = await mkdtemp(path.join(scratch, 'runner-temp-'));

  action = parseYaml(await readFile(path.join(ACTION_DIR, 'action.yml'), 'utf8')) as Action;
  steps = action.runs?.steps ?? [];
  expect(steps.length, 'action.yml: parsed no composite steps').toBeGreaterThan(0);

  const install = await runBody(stepNamed(INSTALL_STEP).run!, scratch, {
    RUNNER_TEMP: runnerTemp,
    GITHUB_ACTION_PATH: ACTION_DIR,
  });
  expect(install.code, `the install step failed:\n${install.stdout}\n${install.stderr}`).toBe(0);

  stubTemp = await mkdtemp(path.join(scratch, 'stub-temp-'));
  const stubDir = path.join(stubTemp, 'gco-ledger-firing');
  await mkdir(stubDir, { recursive: true });
  await writeFile(path.join(stubDir, 'package.json'), '{ "type": "module" }\n', 'utf8');
  await writeFile(
    path.join(stubDir, 'check-override-firing.ts'),
    "process.stderr.write(process.env['STUB_STDERR'] ?? '');\nprocess.exit(1);\n",
    'utf8',
  );
}, 180_000);

afterAll(async () => {
  if (scratch !== undefined) await rm(scratch, { recursive: true, force: true });
});

beforeEach(async () => {
  await rm(path.join(runnerTemp, 'gco-ledger-firing', 'result.log'), { force: true });
});

describe('ledger-firing — the action as declared', () => {
  it('takes a required log and a region defaulting to all', () => {
    expect(action.inputs).toEqual({
      log: {
        description:
          'Path, relative to the job workspace, of the osv-scanner output to check against `./osv-scanner.toml`',
        required: true,
      },
      region: {
        description:
          "Which ledger region must fire: `all` for a hand-maintained ledger, `hand-authored` for a generated one. `baseline` is refused: it proves the scaffolder template, never a consumer's ledger.",
        required: false,
        default: 'all',
      },
    });
  });

  it('pins Node, caches nothing, and hands inputs to the check through env: only', () => {
    expect(action.runs?.using).toBe('composite');
    expect(steps.map((step) => step.name)).toEqual(['Setup Node.js', INSTALL_STEP, CHECK_STEP]);
    expect(steps[0]).toEqual({
      name: 'Setup Node.js',
      uses: 'actions/setup-node@v7',
      // Pinned to an exact version; which one is Renovate's to move.
      with: { 'node-version': expect.stringMatching(/^\d+\.\d+\.\d+$/) as unknown },
    });
    expect(stepNamed(INSTALL_STEP).env).toBeUndefined();
    expect(stepNamed(CHECK_STEP).env).toEqual({
      LOG: '${{ inputs.log }}',
      REGION: '${{ inputs.region }}',
    });
    for (const step of steps) {
      expect(step.run ?? '', `${step.name}: a \${{ }} in a run: body`).not.toMatch(/\$\{\{/);
    }
  });

  it('copies the script from its single source in this repository', async () => {
    // GitHub unpacks the whole repository under `_actions/<owner>/<repo>/<ref>/`, so the
    // layout here is the layout there.
    const resolved = path.resolve(ACTION_DIR, '../../../tools/create-gco-app/scripts/check-override-firing.ts');
    expect(resolved).toBe(SCRIPT);
    expect(existsSync(resolved)).toBe(true);
    expect(await readFile(path.join(runnerTemp, 'gco-ledger-firing', 'check-override-firing.ts'), 'utf8')).toBe(
      await readFile(SCRIPT, 'utf8'),
    );
  });

  it('installs the pinned smol-toml, which create-gco-app\'s catalog range admits', async () => {
    const manifest = JSON.parse(await readFile(path.join(ACTION_DIR, 'package.json'), 'utf8')) as {
      type?: string;
      dependencies?: Record<string, string>;
    };
    expect(manifest.type).toBe('module');
    expect(manifest.dependencies).toEqual({ 'smol-toml': '1.9.1' });
    const installed = JSON.parse(
      await readFile(
        path.join(runnerTemp, 'gco-ledger-firing', 'node_modules', 'smol-toml', 'package.json'),
        'utf8',
      ),
    ) as { version?: string };
    expect(installed.version).toBe('1.9.1');

    // create-gco-app declares `catalog:`, so the range is the workspace catalog's.
    const createManifest = JSON.parse(await readFile(path.join(PACKAGE_ROOT, 'package.json'), 'utf8')) as {
      dependencies?: Record<string, string>;
    };
    expect(createManifest.dependencies?.['smol-toml']).toBe('catalog:');
    const workspaceYaml = parseYaml(
      await readFile(path.join(DEVKIT_ROOT, 'pnpm-workspace.yaml'), 'utf8'),
    ) as { catalog?: Record<string, unknown> };
    const range = workspaceYaml.catalog?.['smol-toml'];
    expect(typeof range === 'string' && range !== '' && range !== 'catalog:', `catalog range: ${String(range)}`).toBe(
      true,
    );
    // Compared without a semver library, which no workspace package declares. Any range
    // shape other than a plain caret fails here rather than being guessed at.
    const caret = /^\^(\d+)\.(\d+)\.(\d+)$/.exec(range as string);
    expect(caret, `catalog range ${String(range)} is not ^MAJOR.MINOR.PATCH`).not.toBeNull();
    const minimum = caret!.slice(1).map(Number);
    expect(minimum[0]).toBeGreaterThanOrEqual(1);
    const pin = manifest.dependencies!['smol-toml']!.split('.').map(Number);
    expect(pin[0]).toBe(minimum[0]);
    const atLeast =
      pin[1]! > minimum[1]! || (pin[1] === minimum[1] && pin[2]! >= minimum[2]!);
    expect(atLeast, `pin ${pin.join('.')} is below the catalog minimum ${minimum.join('.')}`).toBe(true);
  });

  it('installs with npm ci, install scripts off, as its one npm command', () => {
    // `--ignore-scripts` is what keeps an install hook, arriving with a Renovate bump or an
    // added dependency, from running in the scan job. Nothing else here would notice it
    // gone: the pinned tree has no hook today, so the install succeeds either way.
    const npmLines = stepNamed(INSTALL_STEP)
      .run!.split('\n')
      .map((line) => line.trim())
      .filter((line) => /(^|\s)npm\s/.test(line) && !line.startsWith('#'));
    expect(npmLines).toEqual(['npm ci --ignore-scripts --no-audit --no-fund']);
  });

  it('refuses a lockfile that disagrees with package.json (npm ci, not npm install)', async () => {
    // A copy of the action tree whose manifest pins another version than its lockfile.
    // `npm ci` refuses before installing anything; `npm install` would rewrite the lock.
    const tree = await mkdtemp(path.join(scratch, 'tree-'));
    const actionCopy = path.join(tree, '.github/actions/ledger-firing');
    await mkdir(actionCopy, { recursive: true });
    await mkdir(path.join(tree, 'tools/create-gco-app/scripts'), { recursive: true });
    await copyFile(SCRIPT, path.join(tree, 'tools/create-gco-app/scripts/check-override-firing.ts'));
    await copyFile(path.join(ACTION_DIR, 'package-lock.json'), path.join(actionCopy, 'package-lock.json'));
    const manifest = await readFile(path.join(ACTION_DIR, 'package.json'), 'utf8');
    await writeFile(
      path.join(actionCopy, 'package.json'),
      manifest.replace('"smol-toml": "1.9.1"', '"smol-toml": "1.7.0"'),
      'utf8',
    );
    const temp = await mkdtemp(path.join(scratch, 'drift-temp-'));
    const run = await runBody(stepNamed(INSTALL_STEP).run!, scratch, {
      RUNNER_TEMP: temp,
      GITHUB_ACTION_PATH: actionCopy,
    });
    expect(run.code).toBe(1);
    // Whole lines of npm's refusal, as the npm bundled with Node 26.5.0 prints them. The
    // second names this row's drift, so a refusal for any other reason does not pass.
    const lines = run.stderr.split('\n');
    expect(lines).toContain('npm error code EUSAGE');
    expect(lines).toContain("npm error Invalid: lock file's smol-toml@1.9.1 does not satisfy smol-toml@1.7.0");
    expect(existsSync(path.join(temp, 'gco-ledger-firing', 'node_modules'))).toBe(false);
  });
});

describe('ledger-firing — devkit-tag-actions moves v1 when the script changes', () => {
  it('lists the script beside the published paths', async () => {
    const workflow = parseYaml(
      await readFile(path.join(DEVKIT_ROOT, '.github/workflows/devkit-tag-actions.yml'), 'utf8'),
    ) as { on?: { push?: { paths?: string[] } } };
    expect(workflow.on?.push?.paths).toEqual([
      '.github/workflows/gco-*.yml',
      '.github/actions/**',
      'tools/create-gco-app/scripts/check-override-firing.ts',
      'tools/create-gco-app/dependencies/pnpm/pnpm-workspace.yaml',
    ]);
  });
});

describe('ledger-firing — the check, cell by cell', () => {
  it('passes a fresh ledger against its own scan (gco-wiki)', async () => {
    const run = await check(await fixture('gco-wiki.osv-scanner.toml'), await fixture('gco-wiki.osv-scan.log'), 'all');
    expect(run).toEqual({
      code: 0,
      stdout:
        'Checked 11 override(s) in region(s) baseline, hand-authored against 16 fired line(s); 15 generated first-party exempt (over-emitted by design).\n' +
        'Every checked override produced its matching line.\n',
      stderr: '',
    });
    expect(await readFile(path.join(runnerTemp, 'gco-ledger-firing', 'result.log'), 'utf8')).toBe(run.stdout);
  });

  it('fails a stale entry with the whole report, and keeps it for the summary', async () => {
    const toml = (await fixture('gco-wiki.osv-scanner.toml')) + '\n' + entry('left-pad-not-in-graph');
    const run = await check(toml, await fixture('gco-wiki.osv-scan.log'), 'all');
    const stderr =
      '\n1 override(s) fired nothing:\n\n' +
      '  left-pad-not-in-graph [hand-authored] — no matching line; misspelled or no longer in the graph\n' +
      '\nAn override that suppresses nothing is stale policy. Correct the name or delete the entry.\n';
    expect(run).toEqual({
      code: 1,
      stdout:
        'Checked 12 override(s) in region(s) baseline, hand-authored against 16 fired line(s); 15 generated first-party exempt (over-emitted by design).\n',
      stderr,
    });
    expect(await readFile(path.join(runnerTemp, 'gco-ledger-firing', 'result.log'), 'utf8')).toBe(
      run.stdout + stderr,
    );
  });

  it('passes a markers-only ledger with the notice for all', async () => {
    const run = await check(ledger({}), await fixture('gco-wiki.osv-scan.log'), 'all');
    expect(run).toEqual({ code: 0, stdout: NOTICE_ALL, stderr: VACUOUS_ALL });
  });

  it('fails the vacuous line when anything else is on stderr', async () => {
    const stderr = VACUOUS_ALL + '(node:1) Warning: something a future Node prints\n';
    const run = await check(ledger({}), await fixture('gco-wiki.osv-scan.log'), 'all', stubTemp, {
      STUB_STDERR: stderr,
    });
    expect(run).toEqual({ code: 1, stdout: '', stderr });
  });

  it('fails the vacuous line followed by a blank line (compared byte for byte)', async () => {
    const stderr = VACUOUS_ALL + '\n';
    const run = await check(ledger({}), await fixture('gco-wiki.osv-scan.log'), 'all', stubTemp, {
      STUB_STDERR: stderr,
    });
    expect(run).toEqual({ code: 1, stdout: '', stderr });
  });

  it('fails a ledger missing its END marker', async () => {
    const run = await check(
      ledger({ template: ['caniuse-lite'], hand: ['@galanov-and-co/llm'], end: false }),
      await fixture('gco-wiki.osv-scan.log'),
      'all',
    );
    expect(run).toEqual({
      code: 1,
      stdout: '',
      stderr:
        'osv-scanner.toml is missing the template-managed boundary markers — without them the generated block cannot be told from hand-authored entries.\n',
    });
  });

  it('fails an entry above the BEGIN marker', async () => {
    const run = await check(
      ledger({ above: ['left-pad-above-begin'], template: ['caniuse-lite'], hand: ['@galanov-and-co/llm'] }),
      await fixture('gco-wiki.osv-scan.log'),
      'all',
    );
    expect(run).toEqual({
      code: 1,
      stdout: '',
      stderr:
        'osv-scanner.toml has 3 [[PackageOverrides]] entr(ies) but only 2 fall inside a marked region. Entries outside the markers are never checked and suppress silently — move them below the END marker: left-pad-above-begin\n',
    });
  });

  it('fails a scan log that fired no line at all', async () => {
    const log = (await fixture('gco-wiki.osv-scan.log'))
      .split('\n')
      .filter((line) => !/^(ignoring|overriding) license for package /.test(line))
      .join('\n');
    const run = await check(await fixture('gco-wiki.osv-scanner.toml'), log, 'all');
    expect(run).toEqual({
      code: 1,
      stdout: '',
      stderr:
        'The scan log contains no "ignoring/overriding license for package" lines at all. Either the scan did not run with --licenses, or the config was rejected.\n',
    });
  });

  it('checks the ledger of a scan that went red on vulnerabilities (gco-iam)', async () => {
    const run = await check(await fixture('gco-iam.osv-scanner.toml'), await fixture('gco-iam.osv-scan.log'), 'all');
    expect(run).toEqual({
      code: 0,
      stdout:
        'Checked 7 override(s) in region(s) baseline, hand-authored against 18 fired line(s); 16 generated first-party exempt (over-emitted by design).\n' +
        'Every checked override produced its matching line.\n',
      stderr: '',
    });
  });

  it('passes an empty hand-authored region with the notice for hand-authored', async () => {
    const run = await check(
      ledger({ template: ['caniuse-lite'] }),
      await fixture('gco-wiki.osv-scan.log'),
      'hand-authored',
    );
    expect(run).toEqual({ code: 0, stdout: NOTICE_HAND, stderr: VACUOUS_HAND });
  });

  it('fails a stale hand-authored entry under hand-authored, naming what it skipped', async () => {
    const run = await check(
      ledger({ template: ['caniuse-lite'], hand: ['@galanov-and-co/llm', 'left-pad-not-in-graph'] }),
      await fixture('gco-wiki.osv-scan.log'),
      'hand-authored',
    );
    expect(run).toEqual({
      code: 1,
      stdout:
        'Checked 2 override(s) in region(s) hand-authored against 16 fired line(s); 0 generated first-party exempt (over-emitted by design), 1 baseline NOT CHECKED (pass --region baseline to include).\n',
      stderr:
        '\n1 override(s) fired nothing:\n\n' +
        '  left-pad-not-in-graph [hand-authored] — no matching line; misspelled or no longer in the graph\n' +
        '\nAn override that suppresses nothing is stale policy. Correct the name or delete the entry.\n',
    });
  });

  it('does not convert the other region\'s vacuous line', async () => {
    const run = await check(ledger({}), await fixture('gco-wiki.osv-scan.log'), 'hand-authored', stubTemp, {
      STUB_STDERR: VACUOUS_ALL,
    });
    expect(run).toEqual({ code: 1, stdout: '', stderr: VACUOUS_ALL });
  });

  it('refuses baseline itself, without running the tool', async () => {
    const run = await check(
      await fixture('gco-wiki.osv-scanner.toml'),
      await fixture('gco-wiki.osv-scan.log'),
      'baseline',
    );
    expect(run).toEqual({ code: 1, stdout: BASELINE_REFUSAL, stderr: '' });
    expect(existsSync(path.join(runnerTemp, 'gco-ledger-firing', 'result.log'))).toBe(false);
  });

  it('passes an unknown region to the tool, which refuses it', async () => {
    const run = await check(await fixture('gco-wiki.osv-scanner.toml'), await fixture('gco-wiki.osv-scan.log'), 'foo');
    expect(run).toEqual({ code: 1, stdout: '', stderr: 'Unknown region: foo\n' });
  });

  it('passes an explicitly empty region to the tool, which refuses it', async () => {
    const run = await check(await fixture('gco-wiki.osv-scanner.toml'), await fixture('gco-wiki.osv-scan.log'), '');
    expect(run).toEqual({ code: 1, stdout: '', stderr: 'Unknown region: \n' });
  });

  it('refuses an empty log input, naming what to pass, without running the tool', async () => {
    const run = await check(await fixture('gco-wiki.osv-scanner.toml'), await fixture('gco-wiki.osv-scan.log'), 'all', runnerTemp, {
      LOG: '',
    });
    expect(run).toEqual({ code: 1, stdout: EMPTY_LOG_REFUSAL, stderr: '' });
    expect(existsSync(path.join(runnerTemp, 'gco-ledger-firing', 'result.log'))).toBe(false);
  });

  it('refuses a workspace with no osv-scanner.toml at its root, naming where the ledger must be', async () => {
    const dir = await mkdtemp(path.join(scratch, 'ws-no-ledger-'));
    await writeFile(path.join(dir, 'osv-scan.log'), await fixture('gco-wiki.osv-scan.log'), 'utf8');
    // A ledger one level down is the shape a caller's `config-path` would describe; the
    // action does not read it.
    await mkdir(path.join(dir, 'config'));
    await writeFile(path.join(dir, 'config', 'osv-scanner.toml'), await fixture('gco-wiki.osv-scanner.toml'), 'utf8');
    const run = await runBody(stepNamed(CHECK_STEP).run!, dir, {
      RUNNER_TEMP: runnerTemp,
      GITHUB_ACTION_PATH: ACTION_DIR,
      LOG: 'osv-scan.log',
      REGION: 'all',
    });
    expect(run).toEqual({ code: 1, stdout: MISSING_LEDGER_REFUSAL, stderr: '' });
    expect(existsSync(path.join(runnerTemp, 'gco-ledger-firing', 'result.log'))).toBe(false);
  });

  it('refuses a log input naming a file that does not exist, without running the tool', async () => {
    const run = await check(await fixture('gco-wiki.osv-scanner.toml'), await fixture('gco-wiki.osv-scan.log'), 'all', runnerTemp, {
      LOG: 'osv-scan.txt',
    });
    expect(run).toEqual({ code: 1, stdout: MISSING_LOG_REFUSAL, stderr: '' });
    expect(existsSync(path.join(runnerTemp, 'gco-ledger-firing', 'result.log'))).toBe(false);
  });
});
