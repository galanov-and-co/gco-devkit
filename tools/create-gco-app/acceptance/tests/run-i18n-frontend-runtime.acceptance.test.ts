/**
 * The run i18n runtime cases of a two-frontend project (`multi-frontend`, Tier 0:
 * `en`, `de` and the rest of Tier 0). Its own scaffold, not a shared one: it
 * switches modes, commits a git baseline and rebuilds in place.
 *
 * What it owns is the non-root `base`: every frontend serves under `/<name>/`
 * and emits under `dist/<name>/`, so it checks that each language's page is
 * emitted there, that the sitemap's alternates carry the prefix, that the
 * static → SSR → static round-trip leaves no managed-file drift, that a
 * language the spec omits loses its route, that the static-mode Worker
 * boots and redirects, and that each frontend's production upload, static and
 * SSR, leaves the pseudo-locale pages and catalogs behind (decisions.md PD-114
 * and PD-115): the CI `pseudo-scan` action's dry run and scan, run here.
 *
 * It is also the Tier 0 SSR build: workerd formats every language of Tier 0
 * from its own `Intl`, so `gco-i18n sync` names the `catalogFor` without the
 * FormatJS classes in `src/i18n/catalog.ts` and each SSR server script carries
 * none of them (about 300 KB). `pnpm mode:ssr` puts the bundle-input gate
 * (`gco-i18n bundle-inputs`, on the inputs the build records) after the build,
 * which `gco-doctor` asks of a frontend on the Cloudflare adapter, and
 * `pnpm mode:static` takes it out again. `catalogFor` taken from the package
 * itself puts the classes back and the gate refuses the build, which is the
 * negative.
 *
 * What it no longer owns, and where that went:
 *  - hydration probes and the catalog-parity guard: the template ships no
 *    client message runtime (an island takes its strings as props from
 *    `serverT`), and catalog completeness is `gco-i18n check` and
 *    `scripts/i18n/assert-build.ts`, which `run-frontend-checks` runs;
 *  - head hreflang alternates: the head names no other language now
 *    (`tests/build/head.build.test.ts`, run by `run-frontend-checks`);
 *  - the pseudo-locale scaffold (negotiation, switcher, noindex, sitemap,
 *    leak sweep, string coverage): negotiation is `@galanov-and-co/i18n/routing`,
 *    tested there, and its wiring ships as `src/locale-router.unit.test.ts` and
 *    `src/middleware.unit.test.ts` (the unit suite), noindex as the head build test, the sitemap filter in
 *    `seo:check`, and the sweeps moved to `gco-i18n check` and the CI's
 *    `enable-pseudo-scan`. The switcher is gone.
 */
import { existsSync } from "node:fs";
import { mkdtemp, readdir, readFile, rename, rm, writeFile } from "node:fs/promises";
import path from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import {
  bootWorker,
  cleanupDir,
  frontendDir,
  generateViaCreate,
  getScenario,
  commandFailureMessage,
  isTestRunnerEnv,
  mutations,
  requireTier,
  runCommand,
  Tier,
  withMutatedCopy,
  type CommandResult,
  type GeneratedScaffold,
} from "../harness/index.js";
import { pseudoFill } from "../harness/pseudo-fill.js";

const gate = requireTier(Tier.Run);
const I18N = { defaultLocale: "en", maxTier: 0 };
/** Two of the Tier 0 languages the scaffold ships, read on every built frontend. */
const CHECKED_LOCALES = ["en", "de"] as const;
const FRONTENDS = ["main", "admin"] as const;

function frontendPath(scaffold: GeneratedScaffold, name: string): string {
  return path.join(scaffold.projectDir, frontendDir(name));
}

async function install(scaffold: GeneratedScaffold): Promise<void> {
  const result = await runCommand("pnpm", ["install", "--frozen-lockfile"], {
    cwd: scaffold.projectDir,
    timeout: 20 * 60_000,
  });
  if (result.exitCode !== 0) {
    throw new Error(
      `two-frontend scaffold install failed:\n${result.output.slice(-3000)}`,
    );
  }
}

async function tryBuild(scaffoldDir: string, frontend: string): Promise<CommandResult> {
  const cwd = path.join(scaffoldDir, frontendDir(frontend));
  // Astro's `outDir` is cacheable. Clear it so a removed locale's route is
  // evidence from this build, not an artifact a previous build left behind.
  await rm(path.join(cwd, "dist"), { recursive: true, force: true });
  return runCommand("pnpm", ["run", "build"], {
    cwd,
    timeout: 8 * 60_000,
  });
}

/** `pnpm run build`, which must pass; its output. */
async function build(scaffoldDir: string, frontend: string): Promise<string> {
  const result = await tryBuild(scaffoldDir, frontend);
  if (result.exitCode !== 0) {
    throw new Error(
      `${frontend} build failed:\n${result.output.slice(-3000)}`,
    );
  }
  return result.output;
}

async function runOrThrow(
  cwd: string,
  command: string,
  args: string[],
  label: string,
): Promise<string> {
  const timeout = 12 * 60_000;
  const result = await runCommand(command, args, { cwd, timeout });
  if (result.exitCode !== 0) {
    // Head and tail: a Playwright `webServer` that exits prints why at the
    // start of the run, which a tail alone cuts off (gco-devkit#311).
    throw new Error(commandFailureMessage(label, result, timeout));
  }
  return result.stdout;
}

/** Where the SSR variant of the server `t` takes `catalogFor` from: the module `gco-i18n sync` writes. */
const SYNCED_IMPORT = "from '../catalog.ts'";

/** What an SSR build's bundle-input gate prints when it passes on a Tier 0 frontend, and for each class it refuses. */
const GATE_READ = /bundle-inputs: (\d+) inputs read from \.astro\/bundle-inputs\.json, (\d+) refused/;
const GATE_NAMES_LEAN =
  'names "@galanov-and-co/i18n/workers/lean": the FormatJS classes are refused as inputs';
const GATE_REFUSES_CLASS = "is a FormatJS class, and no language this Worker ships loads format data";
const GATE_CALL = " && pnpm i18n:bundle-inputs";
const BUILD_SCRIPTS = ["build", "build:staging", "build:production"] as const;

async function scriptsOf(cwd: string): Promise<Record<string, string>> {
  const pkg = JSON.parse(await readFile(path.join(cwd, "package.json"), "utf-8")) as {
    scripts: Record<string, string>;
  };
  return pkg.scripts;
}

/**
 * The scripts under `dir` that carry a FormatJS formatter class: each of the
 * four has the static `__addLocaleData`, which `@galanov-and-co/i18n/workers`
 * calls with a language's format data.
 */
async function formatJsCarriers(dir: string): Promise<string[]> {
  const scripts = (await readdir(dir, { recursive: true })).filter((file) => /\.m?js$/.test(file));
  expect(scripts.length, `no script under ${dir}`).toBeGreaterThan(0);
  const carriers: string[] = [];
  for (const file of scripts) {
    if ((await readFile(path.join(dir, file), "utf-8")).includes("__addLocaleData")) carriers.push(file);
  }
  return carriers;
}

function localeIndex(
  frontendRoot: string,
  frontend: string,
  locale: string,
): string {
  // A multi-frontend project has both a non-root Astro base and a matching
  // outDir, so Astro emits `dist/<frontend>/<locale>/index.html`.
  return path.join(frontendRoot, "dist", frontend, locale, "index.html");
}

/**
 * The sitemap names each indexed language's page under the frontend's base,
 * and `x-default` is the English one. The head names none: hreflang lives in
 * the sitemap only, which the shipped head build test pins per page.
 */
async function assertSitemapAlternates(
  frontendRoot: string,
  frontend: string,
): Promise<void> {
  const sitemap = await readFile(
    path.join(frontendRoot, "dist", frontend, "sitemap-0.xml"),
    "utf-8",
  );
  const links = sitemap.match(/<xhtml:link\b[^>]*>/g) ?? [];
  expect(links.length, `${frontend}: the sitemap carries no alternates`).toBeGreaterThan(0);
  for (const locale of CHECKED_LOCALES) {
    expect(
      links.some(
        (link) =>
          link.includes(`hreflang="${locale}"`) &&
          link.includes(`/${frontend}/${locale}/`),
      ),
      `${frontend}: sitemap has no ${locale} alternate under /${frontend}/`,
    ).toBe(true);
  }
  expect(
    links.some(
      (link) =>
        link.includes('hreflang="x-default"') &&
        link.includes(`/${frontend}/${I18N.defaultLocale}/`),
    ),
    `${frontend}: sitemap has no x-default alternate`,
  ).toBe(true);
}

interface ScanResult {
  exitCode: number;
  output: string;
  /** The `pseudo-scan` summary's file count, or 0 when it printed none. */
  files: number;
}

/**
 * What `.github/actions/pseudo-scan` runs for a frontend: a production-env
 * `wrangler deploy --dry-run` at debug level into a fresh directory, then
 * `gco-i18n pseudo-scan` over its log and its upload form (`--outfile`).
 * The dry run must succeed; the scan's exit is the result.
 */
async function pseudoScan(cwd: string, scratch: string): Promise<ScanResult> {
  const out = await mkdtemp(path.join(scratch, "pseudo-scan-"));
  const log = path.join(out, "wrangler.log");
  const dry = await runCommand(
    "pnpm",
    [
      "exec", "wrangler", "deploy", "--dry-run", "--env", "production",
      "--outdir", path.join(out, "outdir"), "--outfile", path.join(out, "upload.form"),
    ],
    {
      cwd,
      timeout: 5 * 60_000,
      env: { WRANGLER_LOG: "debug", WRANGLER_SEND_METRICS: "false" },
      unsetEnv: isTestRunnerEnv,
    },
  );
  await writeFile(log, dry.output, "utf-8");
  expect(dry.exitCode, `wrangler deploy --dry-run in ${cwd}:\n${dry.output.slice(-3000)}`).toBe(0);
  const scan = await runCommand(
    "pnpm",
    ["exec", "gco-i18n", "pseudo-scan", "--wrangler-log", log, "--upload-form", path.join(out, "upload.form")],
    { cwd, timeout: 5 * 60_000 },
  );
  const files = /pseudo-scan: .*?: (\d+) files/.exec(scan.output);
  return { exitCode: scan.exitCode, output: scan.output, files: files ? Number(files[1]) : 0 };
}

/** `build:production` without vitest's variables, which Astro would read as its own (`isTestRunnerEnv`). */
async function buildProduction(cwd: string): Promise<void> {
  await rm(path.join(cwd, "dist"), { recursive: true, force: true });
  const timeout = 12 * 60_000;
  const result = await runCommand("pnpm", ["run", "build:production"], { cwd, timeout, unsetEnv: isTestRunnerEnv });
  if (result.exitCode !== 0) throw new Error(commandFailureMessage(`${cwd} build:production`, result, timeout));
}

describe("run — two-frontend i18n build artifacts [Phase 8 / run]", () => {
  let scaffold: GeneratedScaffold;

  beforeAll(async () => {
    if (gate.skip) return;
    scaffold = await generateViaCreate(getScenario("multi-frontend"), {
      generateLockfile: true,
      i18n: I18N,
    });
    await install(scaffold);
    // The pseudo-filled fixture: whatever this scaffold's set or fixture keys leave untranslated is filled, since a
    // tree short of a key fails its build closed.
    const fill = await pseudoFill(scaffold.projectDir, scaffold.scenarioDir);
    console.log(`[run-i18n-frontend-runtime] pseudo-filled: ${fill.calls} fake calls, ${fill.written} catalogs written`);
  }, 30 * 60_000);

  afterAll(async () => {
    if (!gate.skip && scaffold) await cleanupDir(scaffold.scenarioDir);
  });

  it.skipIf(gate.skip)(
    `two-frontend build artifacts, static → SSR → static round-trip, and the omitted-language routing negative (${gate.reason})`,
    async () => {
      for (const frontend of FRONTENDS)
        await build(scaffold.projectDir, frontend);

      for (const frontend of FRONTENDS) {
        const root = frontendPath(scaffold, frontend);
        expect(
          existsSync(path.join(root, "public", "index.html")),
          `${frontend}: static root stub shadows locale negotiation`,
        ).toBe(false);
        expect(
          existsSync(path.join(root, "dist", frontend, "index.html")),
          `${frontend}: build emitted a root document`,
        ).toBe(false);
        for (const locale of CHECKED_LOCALES) {
          const index = localeIndex(root, frontend, locale);
          expect(
            existsSync(index),
            `${frontend}: missing emitted ${locale} route at ${index}`,
          ).toBe(true);
          // It is a built page in its language, not merely an empty directory.
          expect(
            await readFile(index, "utf-8"),
            `${frontend}/${locale} index is not a ${locale} page`,
          ).toContain(`<html lang="${locale}"`);
        }
        await assertSitemapAlternates(root, frontend);
        await runOrThrow(root, "pnpm", ["run", "seo:check"], `${frontend} SEO`);
      }
      await runOrThrow(
        frontendPath(scaffold, "main"),
        "pnpm",
        ["run", "a11y"],
        "two-frontend accessibility",
      );
      // Normalize the generated project through its declared static-mode
      // command before taking the baseline. The scaffold starts in static
      // source shape, but mode-owned artifacts such as `wrangler.toml` are
      // materialized by this command.
      for (const frontend of FRONTENDS) {
        const cwd = frontendPath(scaffold, frontend);
        await runOrThrow(
          cwd,
          "pnpm",
          ["run", "mode:static"],
          `${frontend} initial mode:static`,
        );
        const wrangler = await readFile(path.join(cwd, "wrangler.toml"), "utf-8");
        expect(wrangler).toContain('main = "src/locale-router.ts"');
        expect(wrangler).toContain('binding = "ASSETS"');
        expect(wrangler).toContain(
          `run_worker_first = ["/${frontend}", "/${frontend}/"]`,
        );
        // The env `routes` carry `/*` by design; the Worker-first list must not.
        expect(
          wrangler.split("\n").find((line) => line.startsWith("run_worker_first")),
        ).not.toContain("*");
        expect(wrangler).not.toContain("{{");
        await build(scaffold.projectDir, frontend);
      }
      // The generated project intentionally starts without git.  Establishing
      // a throwaway index baseline means the worktree diff measures
      // mode-managed files, not every file the scaffold initially emitted.
      await runOrThrow(scaffold.projectDir, "git", ["init"], "git init");
      await runOrThrow(
        scaffold.projectDir,
        "git",
        ["add", "-A"],
        "git add baseline",
      );
      for (const frontend of FRONTENDS) {
        const cwd = frontendPath(scaffold, frontend);
        await runOrThrow(
          cwd,
          "pnpm",
          ["run", "mode:ssr"],
          `${frontend} mode:ssr`,
        );
        const ssrWrangler = await readFile(path.join(cwd, "wrangler.toml"), "utf-8");
        expect(ssrWrangler).toContain(
          `run_worker_first = ["/${frontend}", "/${frontend}/"]`,
        );
        expect(ssrWrangler).not.toContain("{{");
        // SSR mode makes a Worker script, so the switch has every build run
        // the bundle-input gate, and the doctor's rule for a frontend on the
        // Cloudflare adapter is satisfied.
        const ssrScripts = await scriptsOf(cwd);
        for (const name of BUILD_SCRIPTS) {
          expect(ssrScripts[name], `${frontend}: ${name} does not end with the gate in SSR mode`).toMatch(
            /&& pnpm i18n:bundle-inputs$/,
          );
        }
        expect(ssrScripts["i18n:bundle-inputs"]).toBe(
          "gco-i18n bundle-inputs --root ../.. --record .astro/bundle-inputs.json",
        );
        const doctor = await runCommand("pnpm", ["exec", "gco-doctor", "--rule", "i18n"], {
          cwd: scaffold.projectDir,
          timeout: 2 * 60_000,
        });
        expect(doctor.output, `${frontend}: gco-doctor --rule i18n in SSR mode`).not.toContain("bundle-input gate");
        expect(doctor.exitCode, `${frontend}: gco-doctor --rule i18n in SSR mode:\n${doctor.output}`).toBe(0);
        const ssrBuild = await build(scaffold.projectDir, frontend);
        // The Worker is Astro's: the build's Worker bundle step leaves it alone (`scripts/worker-bundle.ts`).
        expect(ssrBuild, `${frontend}: the SSR build ran the Worker bundle step`).toContain("worker:bundle: SSR mode");
        expect(existsSync(path.join(cwd, "dist/_worker")), `${frontend}: the SSR build wrote dist/_worker/`).toBe(false);
        // No Tier 0 language loads format data in workerd: sync names the lean
        // `catalogFor`, the gate read the server script's inputs and refused
        // none, and the server script carries no FormatJS class.
        expect(await readFile(path.join(cwd, "src/i18n/catalog.ts"), "utf-8")).toContain(
          "from '@galanov-and-co/i18n/workers/lean';",
        );
        const read = GATE_READ.exec(ssrBuild);
        expect(read, `${frontend}: the SSR build did not run the gate:\n${ssrBuild.slice(-2000)}`).not.toBeNull();
        expect(Number(read?.[1]), `${frontend}: the gate read an empty record`).toBeGreaterThan(0);
        expect(read?.[2]).toBe("0");
        expect(ssrBuild).toContain(GATE_NAMES_LEAN);
        const server = path.join(cwd, "dist", frontend, "server");
        expect(
          await formatJsCarriers(server),
          `${frontend}: the SSR server script carries FormatJS classes`,
        ).toEqual([]);
        if (frontend === "main") {
          // The negative, in place and undone before the drift check below:
          // `catalogFor` from the package itself brings the classes back, and
          // the gate refuses the build, naming each of the four.
          const variant = path.join(cwd, "src/i18n/server-t/ssr-workers.ts");
          const source = await readFile(variant, "utf-8");
          expect(source).toContain(SYNCED_IMPORT);
          await writeFile(variant, source.replace(SYNCED_IMPORT, "from '@galanov-and-co/i18n/workers'"), "utf-8");
          try {
            const refused = await tryBuild(scaffold.projectDir, frontend);
            expect(
              await formatJsCarriers(server),
              "catalogFor from the package: the server script still carries no FormatJS class",
            ).not.toEqual([]);
            expect(refused.exitCode, `catalogFor from the package: the build passed:\n${refused.output.slice(-2000)}`).not.toBe(0);
            for (const formatter of ["datetimeformat", "listformat", "numberformat", "relativetimeformat"]) {
              expect(
                refused.output.split("\n").filter(
                  (line) => line.includes(`/@formatjs/intl-${formatter}/`) && line.includes(GATE_REFUSES_CLASS),
                ),
                `the gate did not refuse @formatjs/intl-${formatter}:\n${refused.output.slice(-3000)}`,
              ).not.toEqual([]);
            }
            expect(refused.output).toContain(GATE_NAMES_LEAN);
          } finally {
            await writeFile(variant, source, "utf-8");
          }
        }
        await runOrThrow(
          cwd,
          "pnpm",
          ["run", "mode:static"],
          `${frontend} mode:static`,
        );
        // A static build makes no Worker script: the switch takes the gate out.
        const staticScripts = await scriptsOf(cwd);
        expect(Object.keys(staticScripts)).not.toContain("i18n:bundle-inputs");
        for (const name of BUILD_SCRIPTS) expect(staticScripts[name]).not.toContain(GATE_CALL);
        expect(await build(scaffold.projectDir, frontend)).not.toMatch(GATE_READ);
        // Back in static mode, the build bundles the locale router again.
        expect(existsSync(path.join(cwd, "dist/_worker/index.js")), `${frontend}: the static build wrote no Worker bundle`).toBe(true);
      }

      const changed = await runOrThrow(
        scaffold.projectDir,
        "git",
        ["diff", "--name-only"],
        "git diff",
      );
      const untracked = await runOrThrow(
        scaffold.projectDir,
        "git",
        ["ls-files", "--others", "--exclude-standard"],
        "git untracked files",
      );
      const diffDetail = await runOrThrow(
        scaffold.projectDir,
        "git",
        ["diff", "--", ...changed.trim().split("\n").filter(Boolean)],
        "git mode round-trip diff",
      );
      expect(
        `${changed}${untracked}`,
        `mode round-trip left managed-file drift:\n${changed}${untracked}\n${diffDetail}`,
      ).toBe("");
      // The structural routing negative, on the spec rather than on a rendered
      // module: `pnpm build` runs `gco-i18n sync` first, which rewrites
      // `src/i18n/locales.ts` from `.gco.spec.json`, so an edit to the module
      // would be undone before Astro read it. Omitting `de` in the spec must
      // remove its static route while `en` still proves the build ran.
      await withMutatedCopy(
        scaffold.projectDir,
        async (projectDir) => {
          const specPath = path.join(projectDir, ".gco.spec.json");
          const spec = JSON.parse(await readFile(specPath, "utf-8")) as {
            i18n?: Record<string, unknown>;
          };
          expect(spec.i18n, "the copy's spec does not declare the block it was made with").toMatchObject(I18N);
          spec.i18n = { ...I18N, omit: ["de"] };
          await writeFile(specPath, `${JSON.stringify(spec, null, 2)}\n`, "utf-8");
          for (const frontend of FRONTENDS) {
            await build(projectDir, frontend);
            const root = path.join(projectDir, frontendDir(frontend));
            expect(existsSync(localeIndex(root, frontend, "en"))).toBe(true);
            expect(
              existsSync(localeIndex(root, frontend, "de")),
              `${frontend}: an omitted language still produced a static /de/ route`,
            ).toBe(false);
          }
        },
        { label: "omitted-language-routing-negative", excludeNodeModules: false },
      );
    },
    75 * 60_000,
  );

  // ─── The Worker actually STARTS, and its 302 keeps the query ────────────
  //
  // Its OWN `it`, and it pays for its own mode round-trip rather than
  // inheriting the case above. Appended to that case, these assertions sat
  // behind the hydration leg — a known pre-existing red (gco-devkit#311) — and
  // so never executed at all: the whole suite stayed green with the
  // `removeStaleModeArtifacts` call deleted from the production script.
  it.skipIf(gate.skip)(
    `the static-mode Worker boots after an SSR round-trip and keeps the query string on its 302 (${gate.reason})`,
    async () => {
      const cwd = frontendPath(scaffold, "main");

      // The round-trip is not scene-setting: SSR mode writes
      // `.wrangler/deploy/config.json`, a redirect to `dist/server/`, and
      // gco-devkit#497 is that switching back to static left it behind — so
      // `wrangler dev` refuses on a path the static build never produces.
      // Booting only from a fresh static scaffold would never provoke it.
      await runOrThrow(cwd, "pnpm", ["run", "mode:ssr"], "main mode:ssr");
      await build(scaffold.projectDir, "main");
      await runOrThrow(cwd, "pnpm", ["run", "mode:static"], "main mode:static");
      await build(scaffold.projectDir, "main");

      // Every other row in this file is a build-time artifact assertion, and
      // that is exactly the blind spot gco-devkit#197 lived in: a static-mode
      // scaffold whose entry module exports a constant passes `astro build`,
      // `tsc`, `quality:local` and `astro preview` — preview serves assets and
      // runs no Worker — and dies on deploy with the site root down. This row
      // boots the real runtime.
      //
      // `main` is the right frontend to boot: its component root is `/main/`,
      // so a router wired to a hardcoded `/` fails here, while the same probe
      // on a sole-frontend scaffold would pass.
      const booted = await bootWorker({
        cwd,
        requestPath: "/main/?utm_source=x&gclid=abc",
      });
      // Non-vacuity: the readiness line for THIS probe's port was observed, so
      // a run that never started a Worker — or reached someone else's — is red
      // rather than silently green.
      expect(
        booted.started,
        `wrangler dev did not start the static-mode Worker:\n${booted.output.slice(-3000)}`,
      ).toBe(true);
      expect(booted.response?.status).toBe(302);
      // Whole header values, not substrings. The query string is the subject of
      // gco-devkit#230: the negotiated redirect built `Location` from origin,
      // component root and locale only, so every attribution and deep-link
      // parameter was dropped at the site root.
      expect(booted.response?.headers["location"]).toBe(
        `http://127.0.0.1:${booted.port}/main/en/?utm_source=x&gclid=abc`,
      );
      expect(booted.response?.headers["cache-control"]).toBe("no-store");
      expect(booted.response?.headers["vary"]).toBe("Accept-Language, Cookie");

      // negative — the negative. Put a named non-handler export back on the
      // entry module and the SAME boot must fail, with workerd's own words.
      // Asserting the message and not merely "did not start" is what stops an
      // unrelated breakage (a missing dist, a busy port) standing in for the
      // defect this row exists to provoke.
      await withMutatedCopy(
        scaffold.projectDir,
        async (projectDir) => {
          const copy = path.join(projectDir, frontendDir("main"));
          const mutatedBoot = await bootWorker({
            cwd: copy,
            requestPath: "/main/",
          });
          // Control: the copy boots BEFORE the mutation. Without it a copy that
          // cannot boot for any reason at all would satisfy the assertion below.
          expect(
            mutatedBoot.started,
            `the unmutated copy did not boot, so the negative proves nothing:\n${mutatedBoot.output.slice(-3000)}`,
          ).toBe(true);

          await mutations.mutateFrontendWorkerEntryNamedExport(
            projectDir,
            "main",
          );
          const broken = await bootWorker({ cwd: copy });
          expect(
            broken.started,
            `a named non-handler export on the Worker entry still started:\n${broken.output.slice(-3000)}`,
          ).toBe(false);
          expect(
            broken.output,
            `boot failed for some other reason:\n${broken.output.slice(-3000)}`,
          ).toContain(mutations.WORKER_ENTRY_NON_HANDLER_REFUSAL);
        },
        { label: "worker-entry-export-negative", excludeNodeModules: false },
      );
    },
    75 * 60_000,
  );
  // ─── The production upload leaves the pseudo-locales behind ─────────────
  //
  // Under a base the static build emits under `dist/<name>/`, but wrangler
  // reads `.assetsignore` only at the root of `dist/`; the template's
  // `assetsIgnoreAtAssetsRoot` moves it there (PD-114). The SSR build lists
  // every `public/` file in its manifest, which `pseudo-scan` passes only
  // because the same dry run ignored those files (PD-115). Both modes, both
  // frontends, through the CI action's own commands.
  it.skipIf(gate.skip)(
    `each frontend's static and SSR production dry runs pass pseudo-scan, and a static .assetsignore left under dist/<name>/ fails it (${gate.reason})`,
    async () => {
      for (const frontend of FRONTENDS) {
        const cwd = frontendPath(scaffold, frontend);
        for (const mode of ["static", "ssr"] as const) {
          await runOrThrow(cwd, "pnpm", ["run", `mode:${mode}`], `${frontend} mode:${mode}`);
          await buildProduction(cwd);
          // The pseudo-locale catalog is in the build, so the scan has something to leave out.
          const built = await readdir(path.join(cwd, "dist"), { recursive: true });
          expect(
            built.filter((file) => file.endsWith(path.join("_i18n", "en-XA.json"))),
            `${frontend} ${mode}: no pseudo-locale catalog under dist/`,
          ).toHaveLength(1);
          const scan = await pseudoScan(cwd, scaffold.scenarioDir);
          expect(scan.exitCode, `${frontend} ${mode} pseudo-scan:\n${scan.output.slice(-3000)}`).toBe(0);
          expect(scan.files, `${frontend} ${mode}: the scan read no files`).toBeGreaterThan(0);
        }
        // The negative, on the static build: the file where Astro left it.
        await runOrThrow(cwd, "pnpm", ["run", "mode:static"], `${frontend} mode:static`);
        await buildProduction(cwd);
        await rename(path.join(cwd, "dist", ".assetsignore"), path.join(cwd, "dist", frontend, ".assetsignore"));
        const leaked = await pseudoScan(cwd, scaffold.scenarioDir);
        expect(leaked.exitCode, `${frontend}: a static .assetsignore under dist/${frontend}/ passed:\n${leaked.output.slice(-3000)}`).toBe(1);
        expect(leaked.output).toContain("en-XA");
        await buildProduction(cwd);
      }
    },
    60 * 60_000,
  );
});

