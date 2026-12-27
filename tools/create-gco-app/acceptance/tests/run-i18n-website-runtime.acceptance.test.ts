/**
 * The run i18n runtime cases of a two-website project (`multi-website`, Tier 0:
 * `en`, `de` and the rest of Tier 0). Its own scaffold, not a shared one: it
 * switches modes, commits a git baseline and rebuilds in place.
 *
 * What it owns is the non-root `base`: every website serves under `/<name>/`
 * and emits under `dist/<name>/`, so it checks that each language's page is
 * emitted there, that the sitemap's alternates carry the prefix, that the
 * static → SSR → static round-trip leaves no managed-file drift, that a
 * language the spec omits loses its route, that the static-mode Worker
 * boots and redirects, and that each website's production upload, static and
 * SSR, leaves the pseudo-locale pages and catalogs behind: the CI
 * `pseudo-scan` action's dry run and scan, run here.
 *
 * It is also the Tier 0 SSR build: `gco-i18n sync` writes `src/i18n/catalog.ts`
 * re-exporting `catalogFor` from `@galanov-and-co/i18n/workers`, so each SSR
 * server script carries the FormatJS classes. `pnpm mode:ssr` puts the
 * bundle-input gate (`gco-i18n bundle-inputs`, on the inputs the build records)
 * after the build, which `gco-doctor` asks of a website on the Cloudflare
 * adapter, and `pnpm mode:static` takes it out again. A build tool imported
 * into the server script is refused by the gate, which is the negative.
 *
 * What it no longer owns, and where that went:
 *  - hydration probes and the catalog-parity guard: the template ships no
 *    client message runtime (an island takes its strings as props from
 *    `serverT`), and catalog completeness is `gco-i18n check` and
 *    `scripts/i18n/assert-build.ts`, which `run-website-checks` runs;
 *  - head hreflang alternates: the head names no other language now
 *    (`tests/build/head.build.test.ts`, run by `run-website-checks`);
 *  - the pseudo-locale scaffold (negotiation, switcher, noindex, sitemap,
 *    leak sweep, string coverage): negotiation is `@galanov-and-co/i18n/routing`,
 *    tested there, and its wiring ships as `src/locale-router.unit.test.ts` and
 *    `src/middleware.unit.test.ts` (the unit suite), noindex as the head build test, the sitemap filter in
 *    `seo:check`, and the sweeps moved to `gco-i18n check` and the CI's
 *    `enable-pseudo-scan`. The switcher is gone.
 */
import { LANGUAGES } from "@galanov-and-co/i18n/registry";
import { existsSync } from "node:fs";
import { mkdtemp, readdir, readFile, rename, rm, writeFile } from "node:fs/promises";
import path from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import {
  bootWorker,
  cleanupDir,
  websiteDir,
  generateViaCreate,
  getScenario,
  commandFailureMessage,
  isTestRunnerEnv,
  mutations,
  readPage,
  requireTier,
  runCommand,
  runVitestJson,
  SCAFFOLD_COPY_ALLOWANCE_MS,
  Tier,
  vitestTestStatuses,
  withMutatedCopy,
  type CommandResult,
  type GeneratedScaffold,
} from "../harness/index.js";
import { pseudoFill } from "../harness/pseudo-fill.js";

const gate = requireTier(Tier.Run);
const I18N = { defaultLocale: "en", maxTier: 0 };
/** Two of the Tier 0 languages the scaffold ships, read on every built website. */
const CHECKED_LOCALES = ["en", "de"] as const;
const WEBSITES = ["main", "admin"] as const;

function websitePath(scaffold: GeneratedScaffold, name: string): string {
  return path.join(scaffold.projectDir, websiteDir(name));
}

async function install(scaffold: GeneratedScaffold): Promise<void> {
  const result = await runCommand("pnpm", ["install", "--frozen-lockfile"], {
    cwd: scaffold.projectDir,
    timeout: 20 * 60_000,
  });
  if (result.exitCode !== 0) {
    throw new Error(
      `two-website scaffold install failed:\n${result.output.slice(-3000)}`,
    );
  }
}

/**
 * `pnpm run build` in a website. `asUser` drops the variables this test
 * worker adds to the environment, as a build whose Worker serves pages must:
 * under them an SSR build reads its catalogs outside its base (`isTestRunnerEnv`).
 */
async function tryBuild(scaffoldDir: string, website: string, asUser = false): Promise<CommandResult> {
  const cwd = path.join(scaffoldDir, websiteDir(website));
  // Astro's `outDir` is cacheable. Clear it so a removed locale's route is
  // evidence from this build, not an artifact a previous build left behind.
  await rm(path.join(cwd, "dist"), { recursive: true, force: true });
  return runCommand("pnpm", ["run", "build"], {
    cwd,
    timeout: 8 * 60_000,
    ...(asUser ? { unsetEnv: isTestRunnerEnv } : {}),
  });
}

/** `pnpm run build`, which must pass; its output. */
async function build(scaffoldDir: string, website: string, asUser = false): Promise<string> {
  const result = await tryBuild(scaffoldDir, website, asUser);
  if (result.exitCode !== 0) {
    throw new Error(
      `${website} build failed:\n${result.output.slice(-3000)}`,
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

/** Where an SSR build writes its Build Output, whatever Astro's `outDir`, and the Worker in it. */
const BUILD_OUTPUT_ROOT = ".cloudflare/output/v1";
const BUILD_OUTPUT_WORKER = `${BUILD_OUTPUT_ROOT}/workers/default`;

/** What an SSR build's bundle-input gate prints once it read the inputs. */
const GATE_READ = /bundle-inputs: (\d+) inputs read from \.astro\/bundle-inputs\.json, (\d+) refused/;
const GATE_CALL = " && pnpm i18n:bundle-inputs";
/** What the gate prints for each module of a build tool it refuses. */
const GATE_REFUSES_TOOL = "is a build tool (vite, rolldown)";
/** A page's frontmatter lines that bring vite into the server bundle, as a page minifying an inline script does. */
const VITE_IMPORT =
  "import { minifySync } from 'vite';\nconst minified = minifySync('inline.js', 'let a = 1;', {}).code;\nvoid minified;\n";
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
  websiteRoot: string,
  website: string,
  locale: string,
): string {
  // A multi-website project has both a non-root Astro base and a matching
  // outDir, so Astro emits `dist/<website>/<locale>/index.html`.
  return path.join(websiteRoot, "dist", website, locale, "index.html");
}

/**
 * The sitemap names each indexed language's page under the website's base,
 * and `x-default` is the English one. The head names none: hreflang lives in
 * the sitemap only, which the shipped head build test pins per page.
 */
async function assertSitemapAlternates(
  websiteRoot: string,
  website: string,
): Promise<void> {
  const sitemap = await readFile(
    path.join(websiteRoot, "dist", website, "sitemap-0.xml"),
    "utf-8",
  );
  const links = sitemap.match(/<xhtml:link\b[^>]*>/g) ?? [];
  expect(links.length, `${website}: the sitemap carries no alternates`).toBeGreaterThan(0);
  for (const locale of CHECKED_LOCALES) {
    expect(
      links.some(
        (link) =>
          link.includes(`hreflang="${locale}"`) &&
          link.includes(`/${website}/${locale}/`),
      ),
      `${website}: sitemap has no ${locale} alternate under /${website}/`,
    ).toBe(true);
  }
  expect(
    links.some(
      (link) =>
        link.includes('hreflang="x-default"') &&
        link.includes(`/${website}/${I18N.defaultLocale}/`),
    ),
    `${website}: sitemap has no x-default alternate`,
  ).toBe(true);
}

/** A build's sitemap index and its first sitemap file, from the directory holding them. */
async function readSitemapFiles(dir: string): Promise<{ index: string; first: string }> {
  return {
    index: await readFile(path.join(dir, "sitemap-index.xml"), "utf-8"),
    first: await readFile(path.join(dir, "sitemap-0.xml"), "utf-8"),
  };
}

interface ScanResult {
  exitCode: number;
  output: string;
  /** The `pseudo-scan` summary's file count, or 0 when it printed none. */
  files: number;
}

/**
 * What `.github/actions/pseudo-scan` runs for a website. A static one: a production-env
 * `wrangler deploy --dry-run` at debug level into a fresh directory, then
 * `gco-i18n pseudo-scan` over its log and its upload form (`--outfile`); the dry run must succeed.
 * An SSR one: `gco-i18n pseudo-scan --build-output` over the Build Output its build left, what
 * `cf deploy --prebuilt` uploads. The scan's exit is the result.
 */
async function pseudoScan(cwd: string, scratch: string): Promise<ScanResult> {
  if (existsSync(path.join(cwd, "cloudflare.config.ts"))) {
    const scan = await runCommand(
      "pnpm",
      ["exec", "gco-i18n", "pseudo-scan", "--build-output", path.join(cwd, BUILD_OUTPUT_ROOT)],
      { cwd, timeout: 5 * 60_000 },
    );
    const files = /pseudo-scan: .*?: (\d+) files/.exec(scan.output);
    return { exitCode: scan.exitCode, output: scan.output, files: files ? Number(files[1]) : 0 };
  }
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
  await rm(path.join(cwd, BUILD_OUTPUT_ROOT), { recursive: true, force: true });
  const timeout = 12 * 60_000;
  const result = await runCommand("pnpm", ["run", "build:production"], { cwd, timeout, unsetEnv: isTestRunnerEnv });
  if (result.exitCode !== 0) throw new Error(commandFailureMessage(`${cwd} build:production`, result, timeout));
}

describe("run — two-website i18n build artifacts [run]", () => {
  let scaffold: GeneratedScaffold;

  beforeAll(async () => {
    if (gate.skip) return;
    scaffold = await generateViaCreate(getScenario("multi-website"), {
      generateLockfile: true,
      i18n: I18N,
    });
    await install(scaffold);
    // The pseudo-filled fixture: whatever this scaffold's set or fixture keys leave untranslated is filled, since a
    // tree short of a key fails its build closed.
    const fill = await pseudoFill(scaffold.projectDir, scaffold.scenarioDir);
    console.log(`[run-i18n-website-runtime] pseudo-filled: ${fill.calls} fake calls, ${fill.written} catalogs written`);
  }, 30 * 60_000);

  afterAll(async () => {
    if (!gate.skip && scaffold) await cleanupDir(scaffold.scenarioDir);
  });

  it.skipIf(gate.skip)(
    `two-website build artifacts, static → SSR → static round-trip, and the omitted-language routing negative (${gate.reason})`,
    async () => {
      for (const website of WEBSITES)
        await build(scaffold.projectDir, website);
      const staticSitemaps = new Map<string, { index: string; first: string }>();

      for (const website of WEBSITES) {
        const root = websitePath(scaffold, website);
        expect(
          existsSync(path.join(root, "public", "index.html")),
          `${website}: static root stub shadows locale negotiation`,
        ).toBe(false);
        expect(
          existsSync(path.join(root, "dist", website, "index.html")),
          `${website}: build emitted a root document`,
        ).toBe(false);
        for (const locale of CHECKED_LOCALES) {
          const index = localeIndex(root, website, locale);
          expect(
            existsSync(index),
            `${website}: missing emitted ${locale} route at ${index}`,
          ).toBe(true);
          // It is a built page in its language, not merely an empty directory.
          expect(
            await readFile(index, "utf-8"),
            `${website}/${locale} index is not a ${locale} page`,
          ).toContain(`<html lang="${locale}"`);
        }
        await assertSitemapAlternates(root, website);
        await runOrThrow(root, "pnpm", ["run", "seo:check"], `${website} SEO`);
      }
      // Normalize the generated project through its declared static-mode
      // command before taking the baseline. The scaffold starts in static
      // source shape, but mode-owned artifacts such as `wrangler.toml` are
      // materialized by this command.
      for (const website of WEBSITES) {
        const cwd = websitePath(scaffold, website);
        await runOrThrow(
          cwd,
          "pnpm",
          ["run", "mode:static"],
          `${website} initial mode:static`,
        );
        const wrangler = await readFile(path.join(cwd, "wrangler.toml"), "utf-8");
        expect(wrangler).toContain('main = "src/locale-router.ts"');
        expect(wrangler).toContain('binding = "ASSETS"');
        expect(wrangler).toContain(
          `run_worker_first = ["/${website}", "/${website}/"]`,
        );
        // The env `routes` carry `/*` by design; the Worker-first list must not.
        expect(
          wrangler.split("\n").find((line) => line.startsWith("run_worker_first")),
        ).not.toContain("*");
        expect(wrangler).not.toContain("{{");
        await build(scaffold.projectDir, website);
        staticSitemaps.set(website, await readSitemapFiles(path.join(cwd, "dist", website)));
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
      for (const website of WEBSITES) {
        const cwd = websitePath(scaffold, website);
        await runOrThrow(
          cwd,
          "pnpm",
          ["run", "mode:ssr"],
          `${website} mode:ssr`,
        );
        expect(existsSync(path.join(cwd, "wrangler.toml")), `${website}: mode:ssr left wrangler.toml`).toBe(false);
        const ssrConfig = await readFile(path.join(cwd, "cloudflare.config.ts"), "utf-8");
        expect(ssrConfig).toContain(`const base = '/${website}';`);
        expect(ssrConfig).toContain("assets: { runWorkerFirst: [base, `${base}/`] },");
        expect(ssrConfig).not.toContain("{{");
        // SSR mode makes a Worker script, so the switch has every build run
        // the bundle-input gate, and the doctor's rule for a website on the
        // Cloudflare adapter is satisfied.
        const ssrScripts = await scriptsOf(cwd);
        // SSR mode releases one build per environment (gco-devkit#739).
        expect(ssrScripts["build:release"], `${website}: mode:ssr wrote no build:release`).toBe("tsx scripts/build-release.ts");
        for (const name of BUILD_SCRIPTS) {
          expect(ssrScripts[name], `${website}: ${name} does not end with the gate in SSR mode`).toMatch(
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
        expect(doctor.output, `${website}: gco-doctor --rule i18n in SSR mode`).not.toContain("bundle-input gate");
        expect(doctor.exitCode, `${website}: gco-doctor --rule i18n in SSR mode:\n${doctor.output}`).toBe(0);
        const ssrBuild = await build(scaffold.projectDir, website);
        // The Worker is Astro's: the build's Worker bundle step leaves it alone (`scripts/worker-bundle.ts`).
        expect(ssrBuild, `${website}: the SSR build ran the Worker bundle step`).toContain("worker:bundle: SSR mode");
        expect(existsSync(path.join(cwd, "dist/_worker")), `${website}: the SSR build wrote dist/_worker/`).toBe(false);
        // Sync names `./workers`, the gate read the server script's inputs and
        // refused none, and the server script carries the FormatJS classes.
        expect(await readFile(path.join(cwd, "src/i18n/catalog.ts"), "utf-8")).toContain(
          "from '@galanov-and-co/i18n/workers';",
        );
        const read = GATE_READ.exec(ssrBuild);
        expect(read, `${website}: the SSR build did not run the gate:\n${ssrBuild.slice(-2000)}`).not.toBeNull();
        expect(Number(read?.[1]), `${website}: the gate read an empty record`).toBeGreaterThan(0);
        expect(read?.[2]).toBe("0");
        // The Worker the deploy uploads: the Build Output's bundle.
        const server = path.join(cwd, BUILD_OUTPUT_WORKER, "bundle");
        expect(
          await formatJsCarriers(server),
          `${website}: the SSR server script carries no FormatJS class`,
        ).not.toEqual([]);
        // The sitemap under SSR: the build prerenders no page, so `scripts/server-pages.ts` lists each language's
        // page for it. It is the static build's, byte for byte, at the client assets' root.
        expect(
          await readSitemapFiles(path.join(cwd, BUILD_OUTPUT_WORKER, "assets", website)),
          `${website}: the SSR build's sitemap is not the static build's`,
        ).toEqual(staticSitemaps.get(website));
        if (website === "main") {
          // The negative for a build tool in the server bundle: `vite` imported by a page puts vite and rolldown
          // into it, whose native binding workerd cannot load, so every page answered 500. The gate refuses them.
          const page = path.join(cwd, "src/pages/[locale]/index.astro");
          const original = await readFile(page, "utf-8");
          expect(original.startsWith("---\n"), "the home page has no frontmatter to import into").toBe(true);
          await writeFile(page, original.replace("---\n", `---\n${VITE_IMPORT}`), "utf-8");
          try {
            const refused = await tryBuild(scaffold.projectDir, website);
            expect(refused.exitCode, `vite in a page: the build passed:\n${refused.output.slice(-2000)}`).not.toBe(0);
            for (const tool of ["/node_modules/vite/", "/node_modules/rolldown/"]) {
              expect(
                refused.output.split("\n").filter((line) => line.includes(tool) && line.includes(GATE_REFUSES_TOOL)),
                `the gate did not refuse ${tool}:\n${refused.output.slice(-3000)}`,
              ).not.toEqual([]);
            }
          } finally {
            await writeFile(page, original, "utf-8");
          }
        }
        await runOrThrow(
          cwd,
          "pnpm",
          ["run", "mode:static"],
          `${website} mode:static`,
        );
        // A static build makes no Worker script: the switch takes the gate out.
        const staticScripts = await scriptsOf(cwd);
        expect(Object.keys(staticScripts)).not.toContain("i18n:bundle-inputs");
        // A static release builds with `build`: Upload runs build:release whenever it is declared, and it refuses a
        // static build, so the switch back takes it out.
        expect(Object.keys(staticScripts), `${website}: mode:static kept build:release`).not.toContain("build:release");
        for (const name of BUILD_SCRIPTS) expect(staticScripts[name]).not.toContain(GATE_CALL);
        expect(await build(scaffold.projectDir, website)).not.toMatch(GATE_READ);
        // Back in static mode, the build bundles the locale router again.
        expect(existsSync(path.join(cwd, "dist/_worker/index.js")), `${website}: the static build wrote no Worker bundle`).toBe(true);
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
          for (const website of WEBSITES) {
            await build(projectDir, website);
            const root = path.join(projectDir, websiteDir(website));
            expect(existsSync(localeIndex(root, website, "en"))).toBe(true);
            expect(
              existsSync(localeIndex(root, website, "de")),
              `${website}: an omitted language still produced a static /de/ route`,
            ).toBe(false);
          }
        },
        { label: "omitted-language-routing-negative" },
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
      const cwd = websitePath(scaffold, "main");

      // The round-trip is not scene-setting: an SSR build once wrote
      // `.wrangler/deploy/config.json`, a redirect to `dist/server/`, and
      // gco-devkit#497 is that switching back to static left it behind — so
      // `wrangler dev` refused on a path the static build never produces. Its
      // Build Output under `.cloudflare/` must not reach the static Worker either.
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
      // `main` is the right website to boot: its component root is `/main/`,
      // so a router wired to a hardcoded `/` fails here, while the same probe
      // on a sole-website scaffold would pass.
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

      // The assets answer an address with no page behind it, each language with its own page.
      const nowhere = await bootWorker({ cwd, requestPath: "/main/de/nowhere/" });
      expect(nowhere.response?.status, nowhere.output.slice(-3000)).toBe(404);
      expect(readPage(nowhere.response?.body ?? "").lang).toBe("de");

      // The negative phase. Put a named non-handler export back on the
      // entry module and the SAME boot must fail, with workerd's own words.
      // Asserting the message and not merely "did not start" is what stops an
      // unrelated breakage (a missing dist, a busy port) standing in for the
      // defect this row exists to provoke.
      await withMutatedCopy(
        scaffold.projectDir,
        async (projectDir) => {
          const copy = path.join(projectDir, websiteDir("main"));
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

          await mutations.mutateWebsiteWorkerEntryNamedExport(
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
        { label: "worker-entry-export-negative" },
      );
    },
    75 * 60_000,
  );
  // ─── A product that ships English and the pseudo-locales only ──────────
  //
  // `maxTier: 0` with every other Tier 0 language in `omit` is a shape the
  // spec admits, and `gco-i18n sync` writes `USER_FACING_LOCALES = ['en']`
  // for it. The website's own tests that need a second language register
  // their English-only case instead (gco-devkit#1987): the unit tests type-check,
  // lint and pass, and the built pages' picker is checked on the right-to-left
  // pseudo-locale where the website ships no right-to-left language. Both
  // modes: SSR checks a pseudo-locale's picker rendered alone, static on its
  // built page. The multilingual cases are `run-website-checks`', whose shared
  // scaffolds ship `ar`.
  it.skipIf(gate.skip)(
    `an English-only spec passes the website's own type check, lint, unit and built-output tests, static and SSR (${gate.reason})`,
    async () => {
      await withMutatedCopy(
        scaffold.projectDir,
        async (projectDir) => {
          const omitted = LANGUAGES.filter(
            (language) => language.tier === 0 && language.code !== I18N.defaultLocale,
          ).map((language) => language.code);
          expect(omitted.length, "no Tier 0 language to omit").toBeGreaterThan(0);
          const specPath = path.join(projectDir, ".gco.spec.json");
          const spec = JSON.parse(await readFile(specPath, "utf-8")) as {
            i18n?: Record<string, unknown>;
          };
          spec.i18n = { ...I18N, omit: omitted };
          await writeFile(specPath, `${JSON.stringify(spec, null, 2)}\n`, "utf-8");
          await runOrThrow(projectDir, "pnpm", ["exec", "gco-i18n", "sync"], "English-only gco-i18n sync");
          // The omitted languages' catalogs are orphans now, which `gco-i18n check` names.
          for (const tag of omitted) await rm(path.join(projectDir, "i18n", `${tag}.json`), { force: true });
          await runOrThrow(projectDir, "pnpm", ["exec", "gco-i18n", "check"], "English-only gco-i18n check");
          const cwd = path.join(projectDir, websiteDir("main"));
          expect(
            await readFile(path.join(cwd, "src", "i18n", "locales.ts"), "utf-8"),
            "sync did not leave the website serving English alone",
          ).toContain("export const USER_FACING_LOCALES = ['en'] as const;");

          await runOrThrow(cwd, "pnpm", ["run", "mode:static"], "English-only mode:static");
          // A search of the `['en']` tuple for another language has the type `never`, which fails both.
          for (const script of ["lint:tsc", "lint:code"])
            await runOrThrow(cwd, "pnpm", ["run", script], `English-only ${script}`);
          // The default reporter beside the JSON one prints what a run that reports no test failed on.
          const unit = await runVitestJson(["run", "--coverage", "--config", "vitest.unit.config.ts", "--reporter=default"], {
            cwd,
            timeout: 10 * 60_000,
            unsetEnv: isTestRunnerEnv,
          });
          expect(
            unit.exitCode,
            `English-only test:unit:\n${unit.output.slice(-3000)}\n${unit.report.slice(-6000)}`,
          ).toBe(0);
          // The English-only case ran in place of the one needing a second language, and nothing was skipped.
          expect(vitestTestStatuses(unit, "src/locale-router.unit.test.ts")).toEqual({
            "redirects this website root to English whatever the request prefers, when it serves English alone":
              "passed",
            "never redirects to a pseudo-locale, stored or requested": "passed",
            "serves a localized deep link from the assets": "passed",
          });
          expect(vitestTestStatuses(unit, "src/i18n/offer.unit.test.ts")).toEqual({
            "reads the three strings of an offer file, and nothing else": "passed",
            "offers no line, and reads no strings, on a website that serves English alone": "passed",
            "reads each language once": "passed",
            "reads again after a read that failed or threw": "passed",
          });

          for (const mode of ["static", "ssr"] as const) {
            await runOrThrow(cwd, "pnpm", ["run", `mode:${mode}`], `English-only mode:${mode}`);
            await build(projectDir, "main", true);
            const built = await runVitestJson(["run", "--config", "vitest.build.config.ts", "--reporter=default"], {
              cwd,
              timeout: 12 * 60_000,
              unsetEnv: isTestRunnerEnv,
            });
            expect(
              built.exitCode,
              `English-only ${mode} test:build:\n${built.output.slice(-3000)}\n${built.report.slice(-6000)}`,
            ).toBe(0);
            const picker = vitestTestStatuses(built, "tests/build/language-picker.build.test.ts");
            expect(picker, `English-only ${mode}: the picker was not checked on the right-to-left pseudo-locale`).toMatchObject({
              "ships each language it is checked on": "passed",
              "renders the complete picker markup on the ar-XB home page": "passed",
              "links every row of the ar-XB home page to that row's language's home": "passed",
            });
            expect(
              Object.values(picker).filter((status) => status !== "passed" && status !== "skipped"),
              `English-only ${mode} picker tests`,
            ).toEqual([]);
          }
        },
        { label: "english-only-website-tests" },
      );
    },
    45 * 60_000 + SCAFFOLD_COPY_ALLOWANCE_MS,
  );

  // ─── The production upload leaves the pseudo-locales behind ─────────────
  //
  // Under a base the static build emits under `dist/<name>/`, but wrangler
  // reads `.assetsignore` only at the root of `dist/`; the template's
  // `assetsIgnoreAtAssetsRoot` moves it there. The SSR build lists
  // every `public/` file in its manifest, which `pseudo-scan` passes only
  // because the same dry run ignored those files. Both modes, both
  // websites, through the CI action's own commands.
  it.skipIf(gate.skip)(
    `each website's static and SSR production dry runs pass pseudo-scan, and a static .assetsignore left under dist/<name>/ fails it (${gate.reason})`,
    async () => {
      for (const website of WEBSITES) {
        const cwd = websitePath(scaffold, website);
        for (const mode of ["static", "ssr"] as const) {
          await runOrThrow(cwd, "pnpm", ["run", `mode:${mode}`], `${website} mode:${mode}`);
          await buildProduction(cwd);
          // The pseudo-locale catalog is in the build, so the scan has something to leave out.
          const output = mode === "ssr" ? BUILD_OUTPUT_ROOT : "dist";
          const built = await readdir(path.join(cwd, output), { recursive: true });
          expect(
            built.filter((file) => file.endsWith(path.join("_i18n", "en-XA.json"))),
            `${website} ${mode}: no pseudo-locale catalog under ${output}/`,
          ).toHaveLength(1);
          const scan = await pseudoScan(cwd, scaffold.scenarioDir);
          expect(scan.exitCode, `${website} ${mode} pseudo-scan:\n${scan.output.slice(-3000)}`).toBe(0);
          expect(scan.files, `${website} ${mode}: the scan read no files`).toBeGreaterThan(0);
        }
        // The negative, on the static build: the file where Astro left it.
        await runOrThrow(cwd, "pnpm", ["run", "mode:static"], `${website} mode:static`);
        await buildProduction(cwd);
        await rename(path.join(cwd, "dist", ".assetsignore"), path.join(cwd, "dist", website, ".assetsignore"));
        const leaked = await pseudoScan(cwd, scaffold.scenarioDir);
        expect(leaked.exitCode, `${website}: a static .assetsignore under dist/${website}/ passed:\n${leaked.output.slice(-3000)}`).toBe(1);
        expect(leaked.output).toContain("en-XA");
        await buildProduction(cwd);
      }
    },
    60 * 60_000,
  );
});

