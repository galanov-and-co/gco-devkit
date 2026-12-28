/**
 * run — e2e package checks.
 *
 * Covers the e2e check rows:
 *
 *  | check               | positive + no-op proof              | negative        |
 *  |---------------------|-------------------------------------|-----------------|
 *  | format:check        | runs; files > 0                     | mis-indent      |
 *  | lint:code           | runs; files-linted > 0              | no-debugger     |
 *  | test:e2e (smoke)    | `@smoke`-tagged count > 0           | broken endpoint |
 *
 * `test:e2e:smoke` is the untagged-smoke bug surface: a `--grep @smoke` that matches
 * ZERO tests is a silent no-op. The no-op rule mandates parsing the Playwright
 * JSON reporter and asserting the `@smoke` count > 0.
 *
 * THE SMOKE TEST + LIVE STACK. The smoke test (`smoke.e2e.test.ts`) probes
 * health endpoints of a RUNNING stack — it needs `stack:up` (Docker). Bringing
 * the whole stack up reliably in CI is the heaviest run operation; this file:
 *  - ALWAYS asserts the untagged-smoke fix structurally — the smoke test SELECTS ≥1
 *    `@smoke` test (`playwright test --grep @smoke --list` parses the spec
 *    inventory WITHOUT a live stack) — this is the durable untagged-smoke guard.
 *  - the LIVE smoke run + the negative "broken endpoint" negative need Docker.
 *    They skip, with the gate's reason, only where Docker is both undeclared
 *    (`GCO_ACCEPTANCE_CAPS`) and absent. Wherever Docker is present they run,
 *    and fail, not skip, when the stack cannot be raised; devkit CI declares
 *    it. No nightly run stands in for them.
 *
 * THE LANGUAGE PICKER. `language-picker.e2e.test.ts` walks the website's
 * header picker and suggestion line with axe, and
 * `language-offer-dismissed.e2e.test.ts` proves every other test runs with
 * the line dismissed (on each website's page in a language other than the
 * browser's, no offer file is fetched). devkit CI runs only `@smoke`, so both
 * are tagged: the `--list` row requires each of their tests by file and title
 * in both projects, so a dropped tag fails without a stack, and the live row
 * requires each passed in both projects, none skipped.
 *
 * The e2e `format:check`/`lint:*` are build/run — here run as full run three-phase.
 *
 * THE LOCALIZED PAGE FROM THE CONTAINER. The live stack is built from a copy
 * of the shared scaffold, which ships `uk` translated, so the `main`
 * website's container must serve `/main/uk/` with `<html lang="uk">` and the
 * scaffold's `uk` tagline, not the English one, from catalogs the image's own
 * `gco-i18n sync` compiled at build (the copy's compiled `uk` catalogs are
 * emptied before the build, so nothing else can have supplied them), and so
 * must the `admin` website at `/admin/uk/`: sync writes every component's
 * outputs, so a second website is what a sync run as the wrong user breaks.
 * The copy's description is a written one, still marked `"translate": false`, and the pseudo-locale
 * sweep must pass on both websites with it.
 * Its negative removes `COPY i18n/ ./i18n/` from the website Dockerfile in a
 * copy: the image build fails on sync's refusal to run without the product's
 * source catalog.
 */

import { mkdir, readFile, rm, stat, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  ACCEPTANCE_LIVE_STACK_HOOK_GRACE_MS,
  acceptanceLiveStackTimeoutMs,
  cleanupDir,
  composeBuildEnv,
  E2E_IMAGE_FILE_NEED_GB,
  IMAGE_FILE_HOOK_TIMEOUT_MS,
  reserveImageFile,
  copyScaffold,
  countEslintFiles,
  countPlaywrightTests,
  getOnHost,
  getScenario,
  loadSharedScaffolds,
  liveStackProjectName,
  mutations,
  pageClientAssets,
  playwrightFailures,
  playwrightTestFailed,
  playwrightTests,
  prepareLiveStack,
  requireCapabilities,
  requireTier,
  runCommand,
  startLiveStack,
  stopLiveStack,
  Tier,
  withMutatedCopy,
  type CommandResult,
  type GeneratedScaffold,
  type PlaywrightTestRecord,
  type PreparedLiveStack,
  type StartedLiveStack,
  waitForRoutedHealth,
  websiteHost,
  websiteImage,
} from '../harness/index.js';
import { bindingEnvName } from '../../src/manifest/bindings.js';

const gate = requireTier(Tier.Run);

/** Run an e2e-package script; never throws. */
function e2eScript(
  scaffold: GeneratedScaffold,
  script: string,
  args: string[] = [],
  timeout = 6 * 60_000,
) {
  return runCommand('pnpm', ['run', script, ...args], {
    cwd: path.join(scaffold.projectDir, 'e2e'),
    timeout,
  });
}

/**
 * Wait until the restarted Worker accepts an HTTP request, regardless of the
 * response status. The negative mutation deliberately turns `/health` into a
 * 404, so Compose health waiting would reject the very state this test needs.
 */
async function waitForBrokenWorkerToStart(
  projectDir: string,
  projectName: string,
  hostPorts: Readonly<Record<string, string>>,
): Promise<void> {
  let lastOutput = '';
  for (let attempt = 0; attempt < 40; attempt++) {
    const probe = await runCommand(
      'docker',
      [
        'compose',
        '-p',
        projectName,
        '-f',
        'compose.yaml',
        '-f',
        'compose.acceptance.yaml',
        'exec',
        '-T',
        'worker-api',
        'node',
        '-e',
        "fetch('http://127.0.0.1:8787/api/user/health').then(() => process.exit(0)).catch(() => process.exit(1))",
      ],
      { cwd: projectDir, timeout: 10_000, env: { ...hostPorts } },
    );
    if (probe.exitCode === 0) return;
    lastOutput = probe.output;
    await delay(2_000);
  }
  throw new Error(
    'worker-api did not begin serving HTTP after its negative rebuild:\n' +
      lastOutput.slice(-2000),
  );
}

/** The full-multi-stack websites whose localized pages the live stack serves, and the language fetched. */
const LIVE_WEBSITES = ['main', 'admin'] as const;

/**
 * The root e2e's language-picker tests the `@smoke` run must select and pass, by file and title, in every project
 * (`PROJECTS`). The dismissal assertion runs once per website (`LIVE_WEBSITES`).
 */
const PICKER_SMOKE_TESTS: Readonly<Record<string, readonly string[]>> = {
  'language-picker.e2e.test.ts': [
    'a search for germ leads with Deutsch, whose row moves to the German page and stores it',
    'one Escape closes it, focus returns to the trigger, and it reopens unfiltered',
    'a search for arab, ArrowDown and Enter move to the Arabic page, right to left and translated',
    'mirrors, marks العربية current, and keeps each own name in its own direction',
    'offers German once and moves nothing, and after its close no line shows and nothing is fetched',
    'its link moves to the German page and stores the choice',
    'opens and its Deutsch row links the German page',
    'opens as a scrolling bottom sheet with tall rows and the search in view',
  ],
  'language-offer-dismissed.e2e.test.ts': LIVE_WEBSITES.map(
    (website) => `${website}: the suggestion line stays dismissed on a page in another language @smoke`,
  ),
};
/** The root e2e's Playwright projects: desktop and mobile Chromium. */
const PROJECTS = ['chromium-desktop', 'chromium-mobile'] as const;

/**
 * Each required picker test missing from `tests` in a project, or present but not `passed` when `ran`, as
 * `file > title [project]: why`, with the first failed attempt's error when one failed. `[]` when every one is
 * there.
 */
function pickerSmokeProblems(tests: readonly PlaywrightTestRecord[], ran: boolean): string[] {
  const problems: string[] = [];
  for (const [file, titles] of Object.entries(PICKER_SMOKE_TESTS)) {
    for (const title of titles) {
      for (const project of PROJECTS) {
        const found = tests.filter(
          (test) => test.file.endsWith(file) && test.title === title && test.project === project,
        );
        const where = `${file} > ${title} [${project}]`;
        if (found.length !== 1) problems.push(`${where}: selected ${found.length} times`);
        else if (ran && (found[0]!.outcome !== 'expected' || found[0]!.lastStatus !== 'passed')) {
          const { outcome, lastStatus, firstFailure } = found[0]!;
          const first = firstFailure === undefined ? '' : `; first failed attempt ${firstFailure}`;
          problems.push(`${where}: ${outcome}, last attempt ${lastStatus ?? 'none'}${first}`);
        }
      }
    }
  }
  return problems;
}

/** The website the container negative mutates. */
const LIVE_WEBSITE = LIVE_WEBSITES[0];
const LIVE_WEBSITE_SERVICE = `website-${LIVE_WEBSITE}`;
const LIVE_LOCALE = 'uk';
/** The home page's tagline: the one message the `[locale]` home page renders from its catalog. */
const TAGLINE_KEY = 'web.home.tagline';
/** The Dockerfile line that brings the product's languages and messages into the website image. */
const COPY_I18N_LINE = 'COPY i18n/ ./i18n/';

/** Remove the one `COPY i18n/ ./i18n/` line from a Dockerfile, refusing a file without it. */
async function removeCopyI18nLine(file: string): Promise<void> {
  const lines = (await readFile(file, 'utf-8')).split('\n');
  const at = lines.findIndex((line) => line.trim() === COPY_I18N_LINE);
  if (at === -1) throw new Error(`${file} has no \`${COPY_I18N_LINE}\` line to remove`);
  lines.splice(at, 1);
  await writeFile(file, lines.join('\n'), 'utf-8');
}

async function fileExists(file: string): Promise<boolean> {
  try {
    await stat(file);
    return true;
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === 'ENOENT') return false;
    throw err;
  }
}

/** A catalog value is a message or `{ message, … }`. */
function messageText(value: unknown): string {
  if (typeof value === 'string') return value;
  if (typeof value === 'object' && value !== null && typeof (value as { message?: unknown }).message === 'string') {
    return (value as { message: string }).message;
  }
  throw new Error(`not a catalog message: ${JSON.stringify(value)}`);
}

/** A website's compiled `LIVE_LOCALE` catalog on the host: what `gco-i18n sync` writes and its image copies in. */
const compiledCatalog = (projectDir: string, website: string): string =>
  path.join(projectDir, 'website', website, 'public', '_i18n', `${LIVE_LOCALE}.json`);

async function catalogMessage(projectDir: string, tag: string, key: string): Promise<string> {
  const catalog = JSON.parse(await readFile(path.join(projectDir, 'i18n', `${tag}.json`), 'utf-8')) as Record<
    string,
    unknown
  >;
  return messageText(catalog[key]);
}

/** A description as a product writes it, its key still marked `"translate": false`. */
const COPIED_DESCRIPTION = 'Small tools for busy people, all in one place.';

/**
 * Replace the description token in `i18n/en.json` and keep the key's `"translate": false`: the image's own
 * `gco-i18n sync` then copies the English into every language, the pseudo-locales too, which the sweep accepts.
 */
async function writeCopiedDescription(projectDir: string): Promise<void> {
  const file = path.join(projectDir, 'i18n', 'en.json');
  const catalog = JSON.parse(await readFile(file, 'utf-8')) as Record<string, { message: string; translate?: boolean }>;
  const entry = catalog['seo.home.description'];
  if (entry?.translate !== false) throw new Error(`${file} no longer marks seo.home.description "translate": false`);
  entry.message = COPIED_DESCRIPTION;
  await writeFile(file, `${JSON.stringify(catalog, null, 2)}\n`, 'utf-8');
}

/** Text as Astro writes it into an element. */
function htmlText(text: string): string {
  return text.replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;');
}

/**
 * GET a page of `website` through Traefik, on the website's host, until it answers 200. The website has no
 * healthcheck and `astro dev` compiles a route on its first request, so the first requests can see Traefik's 404 or
 * a 502 while the dev server starts.
 */
async function fetchServedPage(
  origin: string,
  website: string,
  pathname: string,
): Promise<{ status: number; body: string }> {
  let last = { status: 0, body: '' };
  for (let attempt = 0; attempt < 60; attempt++) {
    try {
      last = await getOnHost(origin, websiteHost(website), pathname);
      if (last.status === 200) return last;
    } catch (err) {
      last = { status: 0, body: err instanceof Error ? err.message : String(err) };
    }
    await delay(2_000);
  }
  return last;
}

/**
 * The failure message of a live smoke run: every unexpected Playwright test by
 * title, project and first error line, then the stream that carries the
 * diagnosis. Under `--reporter=json` stdout is one long report line, so its
 * tail names nothing (`devkit/rules/acceptance-suite.md` §3); stderr gets the
 * tail instead. When no unexpected test is named, the
 * report is missing or says nothing, so stdout's head and tail go in too.
 */
function smokeFailureMessage(heading: string, result: CommandResult): string {
  const failures = playwrightFailures(result);
  const named =
    failures.length > 0
      ? failures.map((f) => `  - ${f.title} [${f.project}]: ${f.error}`).join('\n')
      : '  (no unexpected test named by a Playwright report)';
  const stderr = result.stderr.trim() === '' ? '(empty)' : result.stderr.slice(-3000);
  const stdout =
    failures.length > 0
      ? ''
      : `\nstdout (head):\n${result.stdout.slice(0, 1500)}\nstdout (tail):\n${result.stdout.slice(-1500)}`;
  return `${heading}\nunexpected Playwright tests:\n${named}\nstderr (tail):\n${stderr}${stdout}`;
}

describe('run — e2e package checks (full-multi-stack) [run]', () => {
  let scaffold: GeneratedScaffold;

  beforeAll(async () => {
    if (gate.skip) return;
    // full-multi-stack — the smoke test probes the superset scaffold's
    // website + worker + go health endpoints.
    const shared = await loadSharedScaffolds();
    scaffold = shared.fullMultiStack;
  });

  // ── format:check ───────────────────────────────────────────────────────
  it.skipIf(gate.skip)(
    `format:check — passes on a clean e2e package [positive] (${gate.reason})`,
    async () => {
      const result = await e2eScript(scaffold, 'format:check');
      expect(
        result.exitCode,
        `e2e format:check failed:\n` + result.output.slice(-2000),
      ).toBe(0);
    },
    8 * 60_000,
  );

  it.skipIf(gate.skip)('format:check — fails on a mis-indented file [negative]', async () => {
    const result = await withMutatedCopy(
      scaffold.projectDir,
      async (copy) => {
        await mutations.mutateE2eFormat(copy);
        return runCommand('pnpm', ['run', 'format:check'], {
          cwd: path.join(copy, 'e2e'),
          timeout: 6 * 60_000,
        });
      },
      { label: 'e2e-format-neg' },
    );
    expect(result.exitCode).not.toBe(0);
  }, 10 * 60_000);

  // ── lint:code ──────────────────────────────────────────────────────────
  it.skipIf(gate.skip)(
    'lint:code — passes; files-linted > 0 [positive]',
    async () => {
      const result = await runCommand(
        'pnpm',
        ['exec', 'eslint', '.', '--format', 'json'],
        { cwd: path.join(scaffold.projectDir, 'e2e'), timeout: 6 * 60_000 },
      );
      expect(
        result.exitCode,
        `e2e eslint reported findings on a clean scaffold:\n` +
          result.output.slice(-1500),
      ).toBe(0);
      expect(
        countEslintFiles(result),
        `e2e eslint linted 0 files — no-op`,
      ).toBeGreaterThan(0);
    },
    8 * 60_000,
  );

  it.skipIf(gate.skip)('lint:code — fails on a rule violation [negative]', async () => {
    const result = await withMutatedCopy(
      scaffold.projectDir,
      async (copy) => {
        await mutations.mutateE2eLintCode(copy);
        return runCommand('pnpm', ['run', 'lint:code'], {
          cwd: path.join(copy, 'e2e'),
          timeout: 6 * 60_000,
        });
      },
      { label: 'e2e-lint-neg' },
    );
    expect(
      result.exitCode,
      `e2e lint:code must FAIL on a no-debugger violation`,
    ).not.toBe(0);
  }, 10 * 60_000);

  // ── test:e2e:smoke — the untagged-smoke no-op surface ─────────
  it.skipIf(gate.skip)(
    'test:e2e:smoke — selects ≥1 @smoke-tagged test (untagged-smoke regression guard) [positive no-op]',
    async () => {
      // `test:e2e:smoke` is `playwright test --grep @smoke`. The untagged-smoke
      // bug was that NO test carried a `@smoke` tag, so the grep matched zero
      // tests and the smoke job silently passed having done nothing.
      // `--list --reporter=json` enumerates the SELECTED specs WITHOUT a live
      // stack — the durable, environment-independent untagged-smoke guard.
      const result = await runCommand(
        'pnpm',
        [
          'exec',
          'playwright',
          'test',
          '--config=playwright.config.ts',
          '--grep',
          '@smoke',
          '--list',
          '--reporter=json',
        ],
        { cwd: path.join(scaffold.projectDir, 'e2e'), timeout: 4 * 60_000 },
      );
      const smokeCount = countPlaywrightTests(result);
      expect(
        smokeCount,
        `\`test:e2e:smoke\` selected 0 @smoke-tagged tests — the untagged-smoke no-op ` +
          `bug. A full-stack scaffold's smoke suite must tag ≥1 test ` +
          `\`@smoke\`. playwright --list output:\n` + result.output.slice(-2000),
      ).toBeGreaterThan(0);
      // A dropped `@smoke` tag on a picker test deselects it here, without a stack.
      expect(pickerSmokeProblems(playwrightTests(result), false), result.output.slice(-2000)).toEqual([]);
    },
    6 * 60_000,
  );

  // (live smoke run + negative broken-endpoint negative live in a separate
  // describe block below — they need Docker and bring up the full stack.)
});

// ─── A caller and its host in the live stack ─────────────────────────────────

/** The caller and the host it binds in full-multi-stack, read from the scenario. */
const { CALLER, CALLER_PREFIX, HOST_BINDING } = (() => {
  for (const comp of getScenario('full-multi-stack').components) {
    const bound = comp.bindings?.find((b) => b.kind === 'durable-object');
    if (bound) {
      const binding = { kind: 'durable-object', to: bound.to, class: bound.class! } as const;
      return {
        CALLER: comp.name,
        CALLER_PREFIX: `/api/${comp.area!}`,
        HOST_BINDING: { ...binding, envName: bindingEnvName(binding) },
      };
    }
  }
  throw new Error('full-multi-stack binds no host: the caller-to-host rows have nothing to call');
})();
/** The route the copy gives the caller to call the host. */
const HOST_PROBE_PATH = `${CALLER_PREFIX}/v1/host-probe`;

/**
 * A caller route that creates one host object, adds an item and lists the object's items: each call reaches the
 * host's class through the binding, in the host's copy that runs in the caller's container: the dev stack's path
 * from a caller to its host.
 */
const HOST_PROBE_ROUTE = `import { Hono } from 'hono';

import type { AppBindings } from '../env.js';
import { objectStub } from '../object-stub.js';

export const hostProbeRoutes = new Hono<AppBindings>();

hostProbeRoutes.post('/:name', async (c) => {
  const stub = objectStub(c.env.${HOST_BINDING.envName}, c.req.param('name'), 'owned');
  await stub.createObject();
  await stub.addItem(c.req.query('item') ?? 'item');
  const items = await stub.listItems();
  return c.json({ names: items.map((item) => item.name) });
});
`;

/** Give the caller in `projectDir` the host-probe route, mounted beside its health route. */
async function writeHostProbe(projectDir: string): Promise<void> {
  const src = path.join(projectDir, 'edge', 'workers', CALLER, 'src');
  await mkdir(path.join(src, 'host-probe'), { recursive: true });
  await writeFile(path.join(src, 'host-probe', 'index.ts'), HOST_PROBE_ROUTE, 'utf-8');
  const entry = path.join(src, 'index.ts');
  const source = await readFile(entry, 'utf-8');
  const mount = "  app.route('/v1/greeting', greetingRoutes);\n";
  if (!source.includes(mount)) throw new Error(`${entry} no longer mounts the greeting routes: place the probe anew`);
  await writeFile(
    entry,
    `import { hostProbeRoutes } from './host-probe/index.js';\n` +
      source.replace(mount, `${mount}  app.route('/v1/host-probe', hostProbeRoutes);\n`),
    'utf-8',
  );
}

/** POST the host probe through Traefik: the status and the body as text. */
async function callHostProbe(origin: string, name: string, item: string): Promise<{ status: number; body: string }> {
  const response = await fetch(`${origin}${HOST_PROBE_PATH}/${name}?item=${item}`, { method: 'POST' });
  return { status: response.status, body: await response.text() };
}

/** The script the caller's `wrangler.toml` binds its host's class on, for local dev; throws when it binds none. */
function hostScriptName(toml: string): string {
  const block = new RegExp(
    `\\[\\[durable_objects\\.bindings\\]\\]\\nname = "${HOST_BINDING.envName}"\\n` +
      `class_name = "${HOST_BINDING.class}"\\nscript_name = "([^"\\n]+)"\\n`,
  );
  const script = block.exec(toml)?.[1];
  if (script === undefined) throw new Error(`the caller's wrangler.toml binds no ${HOST_BINDING.envName}:\n${toml}`);
  return script;
}

/** The compose files the live stack runs on. */
const LIVE_COMPOSE_FILES = ['-f', 'compose.yaml', '-f', 'compose.acceptance.yaml'] as const;

/**
 * The caller's compose command without the host's config: `wrangler dev` then runs the caller alone, its binding to
 * the host's class kept, so nothing in its container serves the class. Throws when the command loads no host config.
 */
async function callerCommandWithoutHost(
  projectDir: string,
  projectName: string,
  env: Record<string, string>,
): Promise<string[]> {
  const config = await runCommand(
    'docker',
    ['compose', '-p', projectName, ...LIVE_COMPOSE_FILES, 'config', '--format', 'json'],
    { cwd: projectDir, timeout: 60_000, env },
  );
  if (config.exitCode !== 0) throw new Error(`docker compose config failed:\n${config.output.slice(-2000)}`);
  const services = (JSON.parse(config.stdout) as { services: Record<string, { command?: string[] }> }).services;
  const command = services[`worker-${CALLER}`]?.command ?? [];
  const hostConfig = `../${HOST_BINDING.to}/wrangler.toml`;
  const at = command.findIndex((arg, i) => arg === '-c' && command[i + 1] === hostConfig);
  if (at === -1) {
    throw new Error(`worker-${CALLER}'s compose command loads no ${hostConfig}: ${JSON.stringify(command)}`);
  }
  return [...command.slice(0, at), ...command.slice(at + 2)];
}

/** One container in `docker compose ps --format json`. */
interface ComposePsRow {
  Service?: string;
  Health?: string;
}

/** A compose service's health, as `docker compose ps` reports it; `undefined` when the service has no container. */
async function serviceHealth(projectDir: string, projectName: string, service: string): Promise<string | undefined> {
  const ps = await runCommand('docker', ['compose', '-p', projectName, 'ps', '--all', '--format', 'json', service], {
    cwd: projectDir,
    timeout: 60_000,
  });
  const rows = ps.stdout
    .trim()
    .split('\n')
    .filter((line) => line.trim() !== '')
    .flatMap((line): ComposePsRow[] => {
      const parsed = JSON.parse(line) as ComposePsRow | ComposePsRow[];
      return Array.isArray(parsed) ? parsed : [parsed];
    });
  return rows.find((row) => row.Service === service)?.Health;
}

// ── test:e2e:smoke — live full-stack run (Docker) [positive + negative] ────────
//
// Brings up the canonical compose stack via the acceptance overlay (vendors
// the host `link:` deps into the build context — see harness/live-stack.ts)
// and runs the smoke suite against it. The positive asserts the smoke
// run exits 0 AND executed ≥1 test; the negative breaks the worker's
// `/health` route in-place, rebuilds just that service, and asserts the smoke
// run now FAILS — the non-vacuous proof that the smoke suite actually
// probes the live stack.
describe('run — e2e live smoke run (full-multi-stack, Docker) [run]', () => {
  const dockerGate = requireCapabilities('docker');
  const skip = gate.skip || dockerGate.skip;
  const skipReason = gate.skip ? gate.reason : dockerGate.reason;
  // This describe MUTATES the worker /health route in place (negative) and
  // writes a docker-compose override (prepareLiveStack), so it cannot use the
  // shared scaffold directly — copy it to a throwaway dir and operate on the
  // copy. The copy inherits node_modules so we skip a re-install.
  let scaffold: GeneratedScaffold;
  let workspaceCopy: string;
  let liveProject: string | undefined;
  let started: StartedLiveStack | undefined;
  let prepared: PreparedLiveStack | undefined;
  const liveStackTimeoutMs = acceptanceLiveStackTimeoutMs();

  // This file's turn on the Docker engine: one image file builds at a time. Its own hook and timeout,
  // so a wait for another run never counts against a build or a test.
  beforeAll(async () => {
    if (!skip) await reserveImageFile({ needGb: E2E_IMAGE_FILE_NEED_GB });
  }, IMAGE_FILE_HOOK_TIMEOUT_MS);

  beforeAll(async () => {
    if (skip) return;
    const shared = await loadSharedScaffolds();
    workspaceCopy = await copyScaffold(shared.fullMultiStack.projectDir, {
      label: 'e2e-live-stack',
    });
    // Reuse the shared scaffold's Scenario metadata; only projectDir differs.
    scaffold = {
      ...shared.fullMultiStack,
      projectDir: workspaceCopy,
      scenarioDir: path.dirname(workspaceCopy),
    };
    // Pre-compute the project name so afterAll can tear down a PARTIALLY-up
    // stack even if `startLiveStack` throws.
    liveProject = liveStackProjectName(scaffold.projectDir);
    // The image copies each website's directory whole, compiled catalogs included, and `create` already compiled
    // them from the scaffold's translations. Emptied here, the only messages a container can hold are the ones its
    // image's own `gco-i18n sync` compiled (the localized-page row).
    for (const website of LIVE_WEBSITES) {
      const compiled = compiledCatalog(scaffold.projectDir, website);
      const held = Object.keys(JSON.parse(await readFile(compiled, 'utf-8')) as object).length;
      if (held === 0) throw new Error(`${compiled} holds no message before the build: this copy proves nothing`);
      await writeFile(compiled, '{}\n', 'utf-8');
    }
    await writeCopiedDescription(scaffold.projectDir);
    // The caller's route to its host, built into its image with the rest of its source.
    await writeHostProbe(scaffold.projectDir);
    prepared = await prepareLiveStack(scaffold.projectDir);
    started = await startLiveStack(scaffold.projectDir, {
      timeoutMs: liveStackTimeoutMs,
      // The row without `COPY i18n/` and the broken /health row build these again, from this build's layers.
      rebuilds: [LIVE_WEBSITE_SERVICE, 'worker-api'],
    });
    // What the routed-health poll absorbed: a `404` here is a request the
    // smoke run would otherwise have sent before Traefik routed the service.
    console.log(`[live-stack] routes ready: ${JSON.stringify(started.routes)}`);
  }, liveStackTimeoutMs + ACCEPTANCE_LIVE_STACK_HOOK_GRACE_MS);

  afterAll(async () => {
    if (liveProject) {
      // stopLiveStack uses `-p NAME` only (no `-f`), so cleanup still works
      // after we delete the workspace copy below.
      await stopLiveStack(scaffold?.projectDir ?? process.cwd(), liveProject);
    }
    if (workspaceCopy) await cleanupDir(path.dirname(workspaceCopy));
  });

  it.skipIf(skip)(
    `test:e2e:smoke — live run probes the stack [positive] (${skipReason ?? ''})`,
    async () => {
      // The poll is what keeps the first probe out of Traefik's unrouted
      // window, so pin what it waited on: the full-multi-stack shape's two go
      // services and its public HTTP worker. A partial set passes `startLiveStack`, whose
      // own guard only refuses an empty one. The worker `edge` has no public
      // address, and the host `tenant` serves no route.
      expect(started?.routes.map((route) => route.path)).toEqual([
        '/api/ops/health',
        '/api/user/billing/health',
        '/api/user/health',
      ]);
      // The host's own container came up healthy: its check is that wrangler accepts a connection.
      expect(await serviceHealth(scaffold.projectDir, liveProject!, 'worker-tenant')).toBe('healthy');
      const result = await runCommand(
        'pnpm',
        [
          'exec',
          'playwright',
          'test',
          '--config=playwright.config.ts',
          '--grep',
          '@smoke',
          '--reporter=json',
        ],
        {
          cwd: path.join(scaffold.projectDir, 'e2e'),
          timeout: 10 * 60_000,
          // The e2e package reaches the stack through Traefik on HOST_PORT.
          env: { HOST_PORT: started!.hostPorts['HOST_PORT']! },
        },
      );
      expect(result.exitCode, smokeFailureMessage('live smoke run failed:', result)).toBe(0);
      expect(
        countPlaywrightTests(result),
        smokeFailureMessage('live smoke run executed 0 @smoke tests.', result),
      ).toBeGreaterThan(0);
      // Every picker test ran and passed in both projects; a skipped or flaky one fails here.
      expect(
        pickerSmokeProblems(playwrightTests(result), true),
        smokeFailureMessage('the language-picker smoke tests did not all pass in both projects:', result),
      ).toEqual([]);
    },
    14 * 60_000,
  );

  it.skipIf(skip)(
    'the pseudo-locale sweep passes with a description copied into every language [positive]',
    async () => {
      // The pages hold the copied text, so the sweep below judged it.
      for (const website of LIVE_WEBSITES) {
        for (const tag of ['en-XA', 'ar-XB']) {
          const page = await fetchServedPage(started!.origin, website, `/${website}/${tag}/`);
          expect(page.status, `${website} ${tag}`).toBe(200);
          expect(page.body, `${website} ${tag}`).toContain(`content="${COPIED_DESCRIPTION}"`);
        }
      }
      const result = await runCommand(
        'pnpm',
        [
          'exec',
          'playwright',
          'test',
          '--config=playwright.config.ts',
          'i18n-sweep',
          '--grep',
          'pseudo-locale sweep',
          '--reporter=json',
        ],
        {
          cwd: path.join(scaffold.projectDir, 'e2e'),
          timeout: 6 * 60_000,
          env: { HOST_PORT: started!.hostPorts['HOST_PORT']! },
        },
      );
      expect(result.exitCode, smokeFailureMessage('the pseudo-locale sweep failed:', result)).toBe(0);
      // Both websites, both pseudo-locales, both projects.
      expect(countPlaywrightTests(result)).toBeGreaterThanOrEqual(LIVE_WEBSITES.length * 2 * PROJECTS.length);
    },
    10 * 60_000,
  );

  it.skipIf(skip)(
    'each public backend answers under its own area alone, and one with no public address nowhere [positive + negative]',
    async () => {
      const get = async (pathname: string): Promise<{ status: number; type: string; body: string }> => {
        const response = await fetch(`${started!.origin}${pathname}`);
        return {
          status: response.status,
          type: response.headers.get('content-type') ?? '',
          body: (await response.text()).slice(0, 500),
        };
      };
      // Traefik forwards a path unchanged and a backend serves its own prefix alone, so a 200 under an area comes from
      // that area's backend: the nested one is not its parent's.
      for (const area of ['/api/user', '/api/ops', '/api/user/billing']) {
        const greeting = await get(`${area}/v1/greeting?name=Ada`);
        expect(greeting, `GET ${area}/v1/greeting`).toMatchObject({ status: 200, body: expect.stringContaining('Ada') as string });
      }
      // The worker `edge` runs, so a path that finds no backend is not one that is down.
      expect(await serviceHealth(scaffold.projectDir, liveProject!, 'worker-edge')).toBe('healthy');
      // Every backend answers JSON, its 404 included; Traefik and a website do not.
      for (const pathname of ['/api/userx/health', '/api/user/billingx/health', '/api/edge/health', '/edge/edge/health', '/health']) {
        const answer = await get(pathname);
        const parent = pathname.startsWith('/api/user/');
        expect(answer.status, `GET ${pathname}: ${answer.body}`).toBe(404);
        if (parent) expect(answer.body, 'the parent area answers a path no nested area takes').toContain('not_found');
        else expect(answer.type, `GET ${pathname} reached a backend: ${answer.body}`).not.toContain('json');
      }
    },
    3 * 60_000,
  );

  it.skipIf(skip)(
    `website containers serve a localized page from catalogs their image's sync compiled [positive]`,
    async () => {
      // The scaffold's `uk` text, as the template ships it, not the English it was translated from.
      const localized = await catalogMessage(scaffold.projectDir, LIVE_LOCALE, TAGLINE_KEY);
      const english = await catalogMessage(scaffold.projectDir, 'en', TAGLINE_KEY);
      expect(localized).not.toBe(english);
      for (const website of LIVE_WEBSITES) {
        const pathname = `/${website}/${LIVE_LOCALE}/`;
        const url = `http://${websiteHost(website)}${pathname}`;
        const page = await fetchServedPage(started!.origin, website, pathname);
        expect(page.status, `GET ${url}:\n${page.body.slice(-2000)}`).toBe(200);
        expect(page.body, url).toContain(`<html lang="${LIVE_LOCALE}"`);
        expect(page.body, url).toContain(htmlText(localized));
        expect(page.body, url).not.toContain(htmlText(english));

        // The page's client assets load through Traefik from its host: `astro dev` serves them at the origin root
        // whatever the base, so a rule on the base's path leaves them unrouted and the page unstyled. The
        // library's stylesheet and the Vite client are among them, so the list cannot pass empty.
        const assets = pageClientAssets(page.body);
        expect(assets, `${url}'s client assets`).toEqual(
          expect.arrayContaining([
            '/@vite/client',
            expect.stringMatching(/\/packages\/ui-library\/src\/styles\/base\.css$/),
          ]),
        );
        const unserved: string[] = [];
        for (const asset of assets) {
          const served = await getOnHost(started!.origin, websiteHost(website), asset);
          if (served.status !== 200) unserved.push(`${served.status} ${asset}`);
        }
        expect(unserved, `client assets of ${url} not served through Traefik`).toEqual([]);

        // The image's `gco-i18n sync` ran: the compiled catalog in the container holds messages, where the host
        // copy the image was built from was emptied before the build (`beforeAll`) and is empty still. The server
        // runs as `node`, which owns what sync wrote.
        const host = await readFile(compiledCatalog(scaffold.projectDir, website), 'utf-8');
        expect(JSON.parse(host), `the host's compiled ${LIVE_LOCALE} catalog for ${website}`).toEqual({});
        const inspect = await runCommand(
          'docker',
          [
            'compose',
            '-p',
            liveProject!,
            '-f',
            'compose.yaml',
            '-f',
            'compose.acceptance.yaml',
            'exec',
            '-T',
            `website-${website}`,
            'sh',
            '-c',
            `id -un && stat -c '%U %n' public/_i18n/${LIVE_LOCALE}.json src/i18n/locales.ts && ` +
              `node -e "process.stdout.write(String(Object.keys(JSON.parse(require('fs').readFileSync('public/_i18n/${LIVE_LOCALE}.json','utf8'))).length))"`,
          ],
          { cwd: scaffold.projectDir, timeout: 60_000, env: { ...started!.hostPorts } },
        );
        console.log(`[live-stack] website-${website} i18n files:\n${inspect.output}`);
        expect(inspect.exitCode, inspect.output.slice(-2000)).toBe(0);
        const lines = inspect.stdout.trim().split('\n');
        expect(lines.slice(0, 3)).toEqual([
          'node',
          `node public/_i18n/${LIVE_LOCALE}.json`,
          'node src/i18n/locales.ts',
        ]);
        expect(
          Number(lines[3]),
          `messages in website-${website}'s public/_i18n/${LIVE_LOCALE}.json`,
        ).toBeGreaterThan(0);
      }
    },
    8 * 60_000,
  );

  it.skipIf(skip)(
    `website image FAILS to build without \`${COPY_I18N_LINE}\` [negative]`,
    async () => {
      const { overlay, run } = await withMutatedCopy(
        scaffold.projectDir,
        async (copy) => {
          const dockerfile = path.join(copy, 'website', LIVE_WEBSITE, 'Dockerfile');
          await removeCopyI18nLine(dockerfile);
          // The shared scaffold already ran the live stack, so the copy holds its derived overlay, and
          // `prepareLiveStack` does not rewrite an overlay once the links are vendored: the line goes from both.
          const overlay = `${dockerfile}.acceptance`;
          if (await fileExists(overlay)) await removeCopyI18nLine(overlay);
          else await prepareLiveStack(copy);
          const overlayText = await readFile(overlay, 'utf-8');
          const project = `${liveStackProjectName(copy)}-noi18n`;
          const compose = ['compose', '-p', project, '-f', 'compose.yaml', '-f', 'compose.acceptance.yaml'];
          try {
            const result = await runCommand(
              'docker',
              [...compose, 'run', '--rm', '--no-deps', '-T', '--build', LIVE_WEBSITE_SERVICE],
              { cwd: copy, timeout: 12 * 60_000, env: await composeBuildEnv() },
            );
            return { overlay: overlayText, run: result };
          } finally {
            await stopLiveStack(copy, project);
          }
        },
        {
          label: 'e2e-website-no-i18n',
          reads: websiteImage(`website/${LIVE_WEBSITE}`, { vendored: (prepared?.vendored.length ?? 0) > 0 }),
        },
      );
      console.log(`[live-stack] ${LIVE_WEBSITE_SERVICE} without ${COPY_I18N_LINE}:\n${run.output.slice(-4000)}`);
      expect(overlay).not.toContain(COPY_I18N_LINE);
      expect(run.exitCode, run.output.slice(-3000)).not.toBe(0);
      // The red is the image's sync refusing to run without the source catalog, not a timeout or another failure.
      expect(run.output).toContain('i18n/en.json');
      expect(run.output).toContain('fix: write the English source catalog.');
      // The rebuild reuses the install layer the stack's build made earlier in this file. An evicted
      // layer re-runs the install, which once ran the Docker VM out of memory (gco-devkit#1249).
      const install = /^#(\d+) \[base [^\]]*\] RUN [^\n]*pnpm install/m.exec(run.output)?.[1];
      expect(install, 'the base stage pnpm install step is missing from the build output').toBeDefined();
      expect(run.output, 'the base stage pnpm install step re-ran instead of being CACHED').toMatch(
        new RegExp(`^#${install} CACHED$`, 'm'),
      );
    },
    14 * 60_000,
  );

  it.skipIf(skip)(
    `the caller ${CALLER} calls its host's class in the dev stack [positive]`,
    async () => {
      // Two calls on one object: the second lists both items, so the object the first created kept its state.
      const first = await callHostProbe(started!.origin, 'acceptance', 'first');
      expect(first.status, `POST ${HOST_PROBE_PATH}: ${first.body.slice(-2000)}`).toBe(200);
      expect(JSON.parse(first.body)).toEqual({ names: ['first'] });
      const second = await callHostProbe(started!.origin, 'acceptance', 'second');
      expect(second.status, `POST ${HOST_PROBE_PATH}: ${second.body.slice(-2000)}`).toBe(200);
      expect(JSON.parse(second.body)).toEqual({ names: ['first', 'second'] });
    },
    2 * 60_000,
  );

  it.skipIf(skip)(
    `the caller ${CALLER} cannot reach its host once its container runs without the host [negative]`,
    async () => {
      // The caller keeps its binding, so its env validation passes, its container turns healthy and Traefik routes
      // it. Only the host's config leaves its command: nothing in the container serves the class, and the probe's
      // call to it is what fails. (Removing the binding instead fails env validation on every route, the health
      // route included, so the container is never routed and the row would prove nothing about reaching the host.)
      const env = { ...(await composeBuildEnv()), ...started!.hostPorts };
      const service = `worker-${CALLER}`;
      const toml = await readFile(path.join(scaffold.projectDir, 'edge', 'workers', CALLER, 'wrangler.toml'), 'utf-8');
      const script = hostScriptName(toml);
      const command = await callerCommandWithoutHost(scaffold.projectDir, liveProject!, env);
      const override = path.join(scaffold.projectDir, 'compose.caller-without-host.yaml');
      await writeFile(override, `${JSON.stringify({ services: { [service]: { command } } }, null, 2)}\n`, 'utf-8');
      const up = (files: readonly string[]): Promise<CommandResult> =>
        runCommand('docker', ['compose', '-p', liveProject!, ...files, 'up', '-d', '--no-deps', service], {
          cwd: scaffold.projectDir,
          timeout: 5 * 60_000,
          env,
        });
      try {
        const recreated = await up([...LIVE_COMPOSE_FILES, '-f', path.basename(override)]);
        expect(
          recreated.exitCode,
          `${service} without the host's config did not start:\n${recreated.output.slice(-2000)}`,
        ).toBe(0);
        // Healthy and routed: the caller itself is up.
        const health = `${CALLER_PREFIX}/health`;
        await waitForRoutedHealth(started!.origin, [health], { timeoutMs: 3 * 60_000 });
        const call = await callHostProbe(started!.origin, 'unhosted', 'first');
        const logs = await runCommand('docker', ['compose', '-p', liveProject!, 'logs', '--no-color', service], {
          cwd: scaffold.projectDir,
          timeout: 60_000,
        });
        console.log(
          `[live-stack] ${HOST_PROBE_PATH} with ${service} running without ../${HOST_BINDING.to}/wrangler.toml: ` +
            `${call.status} ${call.body.slice(0, 2000)}\n${service} log:\n${logs.output.slice(-3000)}`,
        );
        expect(
          call.status,
          `the caller ${CALLER} without its host answered ${call.status}, not the 500 of a class nothing serves:\n` +
            call.body.slice(-2000),
        ).toBe(500);
        expect(call.body, 'the probe listed items from a host the container does not run').not.toContain('"names"');
        expect(
          logs.output,
          `${service}'s log does not name the host script "${script}" as not running, so the 500 has another cause`,
        ).toContain(`Worker "${script}" not found`);
      } finally {
        await rm(override, { force: true });
        // Back to the stack's own command, for the rows after this one.
        const restored = await up([...LIVE_COMPOSE_FILES]);
        if (restored.exitCode !== 0) {
          console.log(`[live-stack] ${service} restore failed:\n${restored.output.slice(-2000)}`);
        }
      }
    },
    10 * 60_000,
  );

  it.skipIf(skip)(
    'test:e2e:smoke — fails when the worker /health route is broken [negative]',
    async () => {
      // Mutate the worker's /health route IN PLACE on the running stack: the
      // smoke run hits the LIVE compose stack, so we mutate + restart the
      // worker service in-place rather than rebuilding from scratch.
      await mutations.mutateWorkerHealthBroken(scaffold.projectDir, 'api');
      // Rebuild + restart only the worker service. Full-stack scenario emits
      // `worker:api`, so the compose service key is `worker-api`.
      const rebuild = await runCommand(
        'docker',
        [
          'compose',
          '-p',
          liveProject!,
          '-f',
          'compose.yaml',
          '-f',
          'compose.acceptance.yaml',
          'up',
          '-d',
          '--build',
          'worker-api',
        ],
        {
          cwd: scaffold.projectDir,
          timeout: 8 * 60_000,
          // The stack's own host ports: on the defaults, Compose would re-create
          // Traefik on 3000 as a dependency of the service it starts.
          env: { ...(await composeBuildEnv()), ...started!.hostPorts },
        },
      );
      expect(
        rebuild.exitCode,
        'worker-api rebuild failed:\n' + rebuild.output.slice(-2000),
      ).toBe(0);
      // The intentionally broken route makes worker-api's healthcheck fail,
      // so `docker compose up --wait` cannot be used for this negative. Wait
      // only for an HTTP response (including the expected 404) before running
      // Playwright; the reporter assertion below proves the named route probe,
      // not a startup race, is what failed.
      await waitForBrokenWorkerToStart(scaffold.projectDir, liveProject!, started!.hostPorts);

      const result = await runCommand(
        'pnpm',
        [
          'exec',
          'playwright',
          'test',
          '--config=playwright.config.ts',
          '--grep',
          '@smoke',
          '--reporter=json',
        ],
        {
          cwd: path.join(scaffold.projectDir, 'e2e'),
          timeout: 10 * 60_000,
          // The e2e package reaches the stack through Traefik on HOST_PORT.
          env: { HOST_PORT: started!.hostPorts['HOST_PORT']! },
        },
      );
      expect(
        result.exitCode,
        smokeFailureMessage(
          'live smoke run must FAIL when the worker /health endpoint is broken:',
          result,
        ),
      ).not.toBe(0);
      expect(
        playwrightTestFailed(result, 'worker health endpoint responds @smoke'),
        smokeFailureMessage(
          'the worker health smoke test must be the failing Playwright spec:',
          result,
        ),
      ).toBe(true);
    },
    18 * 60_000,
  );
});
