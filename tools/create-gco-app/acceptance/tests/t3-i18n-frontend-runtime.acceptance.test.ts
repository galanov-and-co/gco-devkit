/**
 * The T3 i18n artifact cases. **TWO scaffolds, each exceptional in a different
 * way**, and neither is one of the shared global scaffolds — those stay
 * read-only and single-MARKET (`['en', 'en-XA']`, the scaffolder's own default),
 * so mutating one would violate the harness contract.
 *
 *  1. **Two-locale, two-frontend** (`multi-frontend`, `['en','de']`) — Phase 8's
 *     case. It keeps its built `dist/` directories alive for assertions added by
 *     Phases 9 and 10, and it owns hydration, the static → SSR → static
 *     round-trip, and the structural routing negative.
 *  2. **Pseudo-declaring, sole frontend** (`frontend-only`,
 *     `['en','de','en-XA']`) — the locale-filtering case. It is a separate
 *     scaffold rather than a third locale on the first because the two ask
 *     different questions: the case above is about a non-root `base` across two
 *     frontends, and this one is about what a crawler, a reader and a negotiator
 *     see on a project that declares a pseudo-locale. Folding them together
 *     would make every assertion here conditional on a `/main/` prefix it does
 *     not need.
 *
 * Each pays its own install. That is the cost of the second shape, and it is
 * why there are exactly two here and not one per question.
 */

import { existsSync } from "node:fs";
import { mkdir, readFile, rm, writeFile } from "node:fs/promises";
import path from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import {
  bootWorker,
  cleanupDir,
  freeLoopbackPort,
  frontendDir,
  generateViaCreate,
  getScenario,
  commandFailureMessage,
  mutations,
  requireTier,
  runCommand,
  Tier,
  withMutatedCopy,
  type CommandResult,
  type GeneratedScaffold,
} from "../harness/index.js";

const gate = requireTier(Tier.T3);
const I18N = { defaultLocale: "en", locales: ["en", "de"] };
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
      `two-locale scaffold install failed:\n${result.output.slice(-3000)}`,
    );
  }
}

async function build(scaffoldDir: string, frontend: string): Promise<void> {
  const cwd = path.join(scaffoldDir, frontendDir(frontend));
  // Astro's `outDir` is cacheable. Clear it so a removed locale's route is
  // evidence from this build, not an artifact a previous build left behind.
  await rm(path.join(cwd, "dist"), { recursive: true, force: true });
  const result = await runCommand("pnpm", ["run", "build"], {
    cwd,
    timeout: 8 * 60_000,
  });
  if (result.exitCode !== 0) {
    throw new Error(
      `${frontend} two-locale build failed:\n${result.output.slice(-3000)}`,
    );
  }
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

/**
 * Add a deliberately ephemeral page carrying one Svelte and one React island.
 *
 * The starter intentionally ships only its small Svelte reference island, so
 * this belongs to the two-locale T3 fixture rather than to the product
 * template. Both probes ask Paraglide for the locale during every render. The
 * browser proof below therefore catches the particular non-root-base failure
 * that static HTML cannot: the server can render `/main/de/` correctly while
 * the hydrated client falls back to `en` because its URL pattern misses `main`.
 */
async function seedHydrationProbes(scaffold: GeneratedScaffold): Promise<void> {
  for (const frontend of FRONTENDS) {
    const root = frontendPath(scaffold, frontend);
    const probeDir = path.join(root, "src", "modules", "t3-locale-probe");
    const pagesDir = path.join(root, "src", "pages", "en");
    await mkdir(probeDir, { recursive: true });

    await writeFile(
      path.join(probeDir, "SvelteLocaleProbe.svelte"),
      [
        '<script lang="ts">',
        "  import { ParaglideMessage } from '@inlang/paraglide-js-svelte';",
        "  import { onMount } from 'svelte';",
        "  import { m } from '@/paraglide/messages.js';",
        "  import { getLocale } from '@/paraglide/runtime.js';",
        "",
        "  let hydrated = $state(false);",
        "  let renders = $state(0);",
        "",
        "  onMount(() => {",
        "    hydrated = true;",
        "  });",
        "</script>",
        "",
        "<button",
        '  type="button"',
        '  data-testid="svelte-locale-probe"',
        "  data-hydrated={hydrated ? 'true' : 'false'}",
        "  data-locale={getLocale()}",
        "  data-renders={renders}",
        "  onclick={() => (renders += 1)}",
        ">",
        "  <ParaglideMessage message={m['home.markupExample']}>",
        "    {#snippet strong({ children })}",
        "      <strong>{@render children?.()}</strong>",
        "    {/snippet}",
        "  </ParaglideMessage>: {renders}",
        "</button>",
        "",
      ].join("\n"),
      "utf-8",
    );

    await writeFile(
      path.join(probeDir, "ReactLocaleProbe.tsx"),
      [
        "import { useEffect, useState } from 'react';",
        "",
        "import { MarkupMessageExample } from '@/i18n/markup-message.react.tsx';",
        "import { getLocale } from '@/paraglide/runtime.js';",
        "",
        "export function ReactLocaleProbe() {",
        "  const [hydrated, setHydrated] = useState(false);",
        "  const [renders, setRenders] = useState(0);",
        "",
        "  useEffect(() => {",
        "    setHydrated(true);",
        "  }, []);",
        "",
        "  return (",
        "    <button",
        '      type="button"',
        '      data-testid="react-locale-probe"',
        "      data-hydrated={hydrated ? 'true' : 'false'}",
        "      data-locale={getLocale()}",
        "      data-renders={renders}",
        "      onClick={() => setRenders((count) => count + 1)}",
        "    >",
        "      <MarkupMessageExample />: {renders}",
        "    </button>",
        "  );",
        "}",
        "",
      ].join("\n"),
      "utf-8",
    );

    await writeFile(
      path.join(pagesDir, "_hydration-probe.meta.ts"),
      [
        "import type { PageMeta } from '@/utils/og-image-options.ts';",
        "",
        "export const meta = {",
        "  title: 'hydration probe',",
        "  description: 'Ephemeral T3 locale hydration probe.',",
        "} satisfies PageMeta;",
        "",
      ].join("\n"),
      "utf-8",
    );
    await writeFile(
      path.join(pagesDir, "hydration-probe.astro"),
      [
        "---",
        "import BaseLayout from '../../layouts/BaseLayout.astro';",
        "import { ReactLocaleProbe } from '@/modules/t3-locale-probe/ReactLocaleProbe.tsx';",
        "import SvelteLocaleProbe from '@/modules/t3-locale-probe/SvelteLocaleProbe.svelte';",
        "import { meta } from './_hydration-probe.meta.ts';",
        "---",
        "",
        "<BaseLayout title={meta.title} description={meta.description}>",
        "  <main>",
        "    <SvelteLocaleProbe client:load />",
        "    <ReactLocaleProbe client:load />",
        "  </main>",
        "</BaseLayout>",
        "",
      ].join("\n"),
      "utf-8",
    );

    await runOrThrow(
      root,
      "pnpm",
      ["run", "i18n:compile"],
      `${frontend} compile hydration catalog`,
    );
  }
}

async function assertCatalogParityGuard(
  scaffold: GeneratedScaffold,
): Promise<void> {
  const command = [
    "exec",
    "vitest",
    "run",
    "--config",
    "vitest.unit.config.ts",
    "src/i18n/catalog-parity.unit.test.ts",
  ];

  for (const frontend of FRONTENDS) {
    const root = frontendPath(scaffold, frontend);
    const catalogPath = path.join(root, "messages", "de.json");
    const source = await readFile(catalogPath, "utf-8");
    const catalog = JSON.parse(source) as Record<string, unknown>;

    const positive = await runCommand("pnpm", command, { cwd: root });
    expect(
      positive.exitCode,
      `${frontend}: complete catalogs failed parity:\n${positive.output.slice(-3000)}`,
    ).toBe(0);

    const missing = { ...catalog };
    delete missing["home.counterLabel"];
    await writeFile(catalogPath, `${JSON.stringify(missing, null, 2)}\n`, "utf-8");
    const missingResult = await runCommand("pnpm", command, { cwd: root });
    expect(
      missingResult.exitCode,
      `${frontend}: missing translation key did not fail catalog parity`,
    ).not.toBe(0);

    const orphan = { ...catalog, "t3.orphan": "must fail parity" };
    await writeFile(catalogPath, `${JSON.stringify(orphan, null, 2)}\n`, "utf-8");
    const orphanResult = await runCommand("pnpm", command, { cwd: root });
    expect(
      orphanResult.exitCode,
      `${frontend}: orphan translation key did not fail catalog parity`,
    ).not.toBe(0);

    await writeFile(catalogPath, source, "utf-8");
  }
}

/**
 * Browser-level hydration proof for both renderer integrations. The fixture is
 * written into each generated frontend because `astro preview` must use the
 * frontend's own base-aware config and built `dist/<frontend>/` output.
 */
async function assertSecondLocaleHydrates(
  scaffold: GeneratedScaffold,
): Promise<void> {
  // The capability matrix's browser probe is container-oriented for VRT. This
  // proof launches host Playwright, so provision its matching Chromium first.
  await runOrThrow(
    frontendPath(scaffold, "main"),
    "pnpm",
    ["exec", "playwright", "install", "chromium"],
    "install Chromium for second-locale hydration",
  );
  for (const frontend of FRONTENDS) {
    const cwd = frontendPath(scaffold, frontend);
    const probeDir = path.join(cwd, ".t3-i18n-hydration");
    // A port free now, not a fixed one: a fixed port that an earlier run left
    // held makes Astro bind the next port while Playwright waits on this one
    // (gco-devkit#308).
    const port = await freeLoopbackPort();
    await mkdir(probeDir, { recursive: true });
    await writeFile(
      path.join(probeDir, "locale-hydration.spec.ts"),
      [
        "import { expect, test } from '@playwright/test';",
        "",
        "test('both islands keep the second locale through hydration and rerender', async ({ page }) => {",
        "  const consoleErrors: string[] = [];",
        "  page.on('console', (message) => {",
        "    if (message.type() === 'error') consoleErrors.push(message.text());",
        "  });",
        "",
        "  await page.goto('/" + frontend + "/de/hydration-probe/');",
        "  const probes = ['svelte-locale-probe', 'react-locale-probe'];",
        "  for (const probe of probes) {",
        "    const locator = page.getByTestId(probe);",
        "    await expect(locator).toHaveAttribute('data-hydrated', 'true');",
        "    await expect(locator).toHaveAttribute('data-locale', 'de');",
        "    await expect(locator).toHaveAttribute('data-renders', '0');",
        "    await expect(locator.locator('strong')).toHaveCount(1);",
        "    await locator.click();",
        "    await expect(locator).toHaveAttribute('data-renders', '1');",
        "    await expect(locator).toHaveAttribute('data-locale', 'de');",
        "    await expect(locator.locator('strong')).toHaveCount(1);",
        "  }",
        "",
        "  const hydrationErrors = consoleErrors.filter((message) =>",
        "    /hydration|hydrate|react error #418/i.test(message),",
        "  );",
        "  expect(hydrationErrors, `hydration emitted console errors: ${hydrationErrors.join('\\n')}`).toEqual([]);",
        "});",
        "",
      ].join("\n"),
      "utf-8",
    );
    await writeFile(
      path.join(probeDir, "playwright.config.ts"),
      [
        "import { defineConfig } from '@playwright/test';",
        "",
        `const port = ${port};`,
        "export default defineConfig({",
        "  testDir: '.',",
        "  timeout: 120_000,",
        "  workers: 1,",
        "  use: { baseURL: `http://127.0.0.1:${port}` },",
        "  webServer: {",
        "    cwd: '..',",
        // `--ignore-lock` keeps `astro preview` in the foreground. Without it,
        // Astro ≥7.2 run under a detected agent (`CLAUDECODE`, via am-i-vibing)
        // forks a daemon and exits 0, which Playwright reports as "exited
        // early" and which outlives the run (gco-devkit#311, #308).
        "    command: `pnpm exec astro preview --ignore-lock --host 127.0.0.1 --port ${port}`,",
        "    url: `http://127.0.0.1:${port}/" + frontend + "/en/`,",
        "    reuseExistingServer: false,",
        // Astro's own output, so a failed start says why.
        "    stdout: 'pipe',",
        "    stderr: 'pipe',",
        "    timeout: 120_000,",
        "  },",
        "});",
        "",
      ].join("\n"),
      "utf-8",
    );
    await runOrThrow(
      cwd,
      "pnpm",
      [
        "exec",
        "playwright",
        "test",
        "--config=.t3-i18n-hydration/playwright.config.ts",
      ],
      `${frontend} second-locale hydration (port ${port})`,
    );
  }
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

async function assertLocaleSeoArtifacts(
  frontendRoot: string,
  frontend: string,
): Promise<void> {
  const outputRoot = path.join(frontendRoot, "dist", frontend);
  const sitemap = await readFile(path.join(outputRoot, "sitemap-0.xml"), "utf-8");

  for (const locale of I18N.locales) {
    expect(
      sitemap,
      `${frontend}: sitemap has no ${locale} hreflang alternate`,
    ).toContain(`hreflang="${locale}"`);
  }

  for (const locale of I18N.locales) {
    const html = await readFile(localeIndex(frontendRoot, frontend, locale), "utf-8");
    const alternateTags = html.match(/<link\b[^>]*\brel="alternate"[^>]*>/g) ?? [];
    for (const alternate of I18N.locales) {
      expect(
        alternateTags.some(
          (tag) =>
            tag.includes(`hreflang="${alternate}"`) &&
            tag.includes(`/${frontend}/${alternate}/`),
        ),
        `${frontend}/${locale}: head has no ${alternate} alternate; found ${alternateTags.join(' | ') || 'none'}`,
      ).toBe(true);
    }
    expect(
      alternateTags.some(
        (tag) =>
          tag.includes('hreflang="x-default"') &&
          tag.includes(`/${frontend}/${I18N.defaultLocale}/`),
      ),
      `${frontend}/${locale}: head has no x-default alternate; found ${alternateTags.join(' | ') || 'none'}`,
    ).toBe(true);
  }
}

describe("T3 — shared two-locale frontend build artifacts [Phase 8 / T3]", () => {
  let scaffold: GeneratedScaffold;

  beforeAll(async () => {
    if (gate.skip) return;
    scaffold = await generateViaCreate(getScenario("multi-frontend"), {
      generateLockfile: true,
      i18n: I18N,
    });
    await install(scaffold);
  }, 30 * 60_000);

  afterAll(async () => {
    if (!gate.skip && scaffold) await cleanupDir(scaffold.scenarioDir);
  });

  it.skipIf(gate.skip)(
    `shared two-locale build artifacts, hydration, static → SSR → static round-trip, and structural routing negative (${gate.reason})`,
    async () => {
      await seedHydrationProbes(scaffold);
      await assertCatalogParityGuard(scaffold);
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
          `${frontend}: build emitted a root document after the stub was removed`,
        ).toBe(false);
        for (const locale of I18N.locales) {
          const index = localeIndex(root, frontend, locale);
          expect(
            existsSync(index),
            `${frontend}: missing emitted ${locale} route at ${index}`,
          ).toBe(true);
          // It is a built page, not merely an empty directory left by a tool.
          expect(
            (await readFile(index, "utf-8")).length,
            `${frontend}/${locale} index is empty`,
          ).toBeGreaterThan(0);
        }
        await assertLocaleSeoArtifacts(root, frontend);
        await runOrThrow(root, "pnpm", ["run", "seo:check"], `${frontend} SEO without root stub`);
      }
      await runOrThrow(
        frontendPath(scaffold, "main"),
        "pnpm",
        ["run", "a11y"],
        "two-locale frontend accessibility",
      );
      await assertSecondLocaleHydrates(scaffold);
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
        await build(scaffold.projectDir, frontend);
        await runOrThrow(
          cwd,
          "pnpm",
          ["run", "mode:static"],
          `${frontend} mode:static`,
        );
        await build(scaffold.projectDir, frontend);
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
      await withMutatedCopy(
        scaffold.projectDir,
        async (projectDir) => {
          for (const frontend of FRONTENDS) {
            const locales = path.join(
              projectDir,
              frontendDir(frontend),
              "src",
              "i18n",
              "locales.ts",
            );
            const source = await readFile(locales, "utf-8");
            // The exact rendered declaration makes this a structural routing
            // negative, not a copy assertion. Astro config derives its list
            // from this module, so removing `de` must remove that static route
            // while `en` still proves the build ran.
            const mutated = source.replace(
              "export const LOCALES = ['en', 'de'] as const;",
              "export const LOCALES = ['en'] as const;",
            );
            expect(
              mutated,
              `${frontend}: locale mutation did not match rendered source`,
            ).not.toBe(source);
            await writeFile(locales, mutated, "utf-8");
            const astroConfig = path.join(
              projectDir,
              frontendDir(frontend),
              "astro.config.ts",
            );
            const configSource = await readFile(astroConfig, "utf-8");
            const configMutated = configSource.replace("      de: 'en',\n", "");
            expect(
              configMutated,
              `${frontend}: fallback mutation did not match rendered config`,
            ).not.toBe(configSource);
            await writeFile(astroConfig, configMutated, "utf-8");
            await build(projectDir, frontend);
            const root = path.join(projectDir, frontendDir(frontend));
            expect(existsSync(localeIndex(root, frontend, "en"))).toBe(true);
            expect(
              existsSync(localeIndex(root, frontend, "de")),
              `${frontend}: removed locale still produced a static /de/ route`,
            ).toBe(false);
          }
        },
        { label: "two-locale-routing-negative", excludeNodeModules: false },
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

      // Phase 3 — the negative. Put a named non-handler export back on the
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
});

// ─── The pseudo-locale, on rendered output ────────────────────────────────────

/** A frontend-only project declaring a market locale AND the pseudo-locale. */
const PSEUDO_I18N = { defaultLocale: "en", locales: ["en", "de", "en-XA"] };
const PSEUDO_TAG = "en-XA";
const PSEUDO_FRONTEND = "main";

/**
 * The pseudo row runs on the MULTI-FRONTEND scenario, deliberately.
 *
 * The two variables that matter here are "declares a pseudo-locale" and "has two
 * or more frontends", and they had never been crossed: this row scaffolded
 * `frontend-only`, and the two-frontend coverage elsewhere declared no
 * pseudo-locale. Everything passed, and the leak sweep was nevertheless broken
 * on every multi-frontend declaring project — reading the locale from path
 * segment 0, which is the Astro `base` there, so it saw zero pseudo documents,
 * failed permanently, and reported the pseudo page's own `lang` as a leak.
 *
 * Crossing them is the test that would have caught it. It also costs one extra
 * frontend's install, which is why it is stated here rather than left to look
 * like an arbitrary scenario choice.
 */
const PSEUDO_SCENARIO = "multi-frontend";

/** Where that scenario emits this frontend's build, relative to `dist/`. */
const PSEUDO_OUTPUT_PREFIX = PSEUDO_FRONTEND;

/**
 * WHERE THE NEGOTIATION ASSERTIONS LIVE — read this before looking for them here.
 *
 * They are no longer seeded into the project by this file. They SHIP in it:
 * `src/i18n/pseudo-negotiation.unit.test.ts` is part of the frontend template, so
 * every scaffolded project runs them in its own unit suite, on its own CI. This
 * row runs that shipped file rather than a copy of it, which is strictly stronger
 * — a copy could pass here while the shipped one was broken or absent.
 *
 * What it asserts is unchanged and is stated there: both entry points
 * (`src/locale-router.ts` for the static Worker, `src/middleware.ts` for SSR),
 * driven as the deployment drives them, with every negative paired with a
 * positive control in the same run, so a run that negotiated NOTHING fails
 * instead of passing.
 */
const SHIPPED_NEGOTIATION_TEST = 'src/i18n/pseudo-negotiation.unit.test.ts';

/**
 * A vitest file seeded INTO the generated project that RENDERS the real
 * switcher on a pseudo-locale page and clicks it.
 *
 * This is the `swapLocaleInPath` must-stay-full argument, proven by OUTPUT
 * rather than by reading the source. The failure it guards is silent: that
 * guard validates only the TARGET locale, so omitting the CURRENT page's locale
 * from the list returns `/de/en-XA/about/` — a wrong URL, not an exception, and
 * the component's own try/catch cannot see it.
 *
 * A reader reaches `/en-XA/` by URL, never by the switcher (the switcher does
 * not offer it), which is exactly why this case needs constructing rather than
 * waiting to be hit.
 *
 * WHAT THIS DOES AND DOES NOT PROVE: it renders the real component in jsdom and
 * observes the navigation target the click handler computes. It is the rendered
 * component's actual output, not a source-text assertion — but it is not a real
 * browser, so it proves the URL arithmetic, not the navigation.
 */
function switcherProbe(): string {
  return [
    "import { render, screen, fireEvent } from '@testing-library/svelte';",
    "import { beforeEach, describe, expect, it, vi } from 'vitest';",
    "",
    "import LocaleSwitcher from '@/modules/locale-switcher/components/LocaleSwitcher.svelte';",
    "import { localeChoices } from '@/i18n/locale-choices.ts';",
    "import { LOCALES, USER_FACING_LOCALES } from '@/i18n/locales.ts';",
    "",
    "// What the home page passes the island (decisions.md PD-99).",
    "const choices = localeChoices(USER_FACING_LOCALES);",
    "",
    "const assign = vi.fn();",
    "",
    "beforeEach(() => {",
    "  assign.mockClear();",
    "  // Stand the reader on the PSEUDO page — reachable by URL only.",
    "  Object.defineProperty(window, 'location', {",
    "    configurable: true,",
    "    value: { pathname: '/en-XA/guide/', search: '', hash: '', assign },",
    "  });",
    "});",
    "",
    "describe('swapping locale FROM a pseudo-locale page', () => {",
    "  it('produces a single-prefix URL, not a double-prefixed one', () => {",
    "    render(LocaleSwitcher, { props: { choices } });",
    "    const de = screen",
    "      .getAllByRole('link')",
    "      .find((link) => link.getAttribute('hreflang') === 'de');",
    "    expect(de, 'the switcher offers no de link to click').toBeDefined();",
    "",
    "    fireEvent.click(de!);",
    "",
    "    expect(assign).toHaveBeenCalledTimes(1);",
    "    const target = assign.mock.calls[0]?.[0] as string;",
    "    // The defect, named: the old prefix was not recognised, so it was not",
    "    // replaced, and both segments survive.",
    "    expect(target, 'double-prefixed — swapLocaleInPath was given the narrow list').not.toContain(",
    "      '/de/en-XA/',",
    "    );",
    "    expect(target).toBe('/de/guide/');",
    "  });",
    "",
    "  it('offers no pseudo-locale to swap TO', () => {",
    "    // The companion: the argument that DOES narrow. Both are in one file so",
    "    // a change that collapsed them onto one export fails here.",
    "    render(LocaleSwitcher, { props: { choices } });",
    "    const offered = screen.getAllByRole('link').map((l) => l.getAttribute('hreflang'));",
    "",
    "    expect(offered).toEqual([...USER_FACING_LOCALES]);",
    "    expect([...LOCALES]).toContain('en-XA');",
    "  });",
    "});",
    "",
  ].join("\n");
}

/**
 * Assert every rendered-page property the pseudo-locale filtering owes, on the
 * BUILT dist rather than on configuration.
 */
async function assertPseudoBuildArtifacts(
  frontendRoot: string,
  outputPrefix: string,
): Promise<void> {
  // `base` and `outDir` move in lockstep (`astro.config.ts`), so a project with
  // two or more frontends emits `dist/<name>/…`, not `dist/…`. Taking the
  // prefix as an ARGUMENT rather than assuming `dist/` is what lets this row run
  // on the multi-frontend scenario — and that shape is the one that found the
  // leak sweep reading the wrong path segment.
  const outputRoot = path.join(frontendRoot, "dist", outputPrefix);
  const read = async (...parts: string[]): Promise<string> =>
    readFile(path.join(outputRoot, ...parts), "utf-8");

  // (a) The route exists and is a real page. The pseudo-locale is an ORDINARY
  //     DECLARED LOCALE; nothing here removes its route.
  const pseudoHtml = await read(PSEUDO_TAG, "index.html");
  expect(pseudoHtml.length, "pseudo route emitted an empty document").toBeGreaterThan(0);

  // (b) STEP 18's POSITIVE PROOF. `project.inlang/settings.json` stays on the
  //     full declared list, and narrowing it raises no error at all — Paraglide
  //     would simply compile no pseudo messages, and every assertion in this
  //     function would then hold against an empty catalog. So prove the catalog
  //     is non-empty by finding transformed copy on the page: the bracket
  //     delimiters the generator wraps every value in.
  const catalog = JSON.parse(
    await readFile(path.join(frontendRoot, "messages", `${PSEUDO_TAG}.json`), "utf-8"),
  ) as Record<string, unknown>;
  const catalogValues = Object.entries(catalog)
    .filter(([key]) => !key.startsWith("$"))
    .map(([, value]) => value)
    .filter((value): value is string => typeof value === "string");
  expect(catalogValues.length, "the pseudo catalog is empty").toBeGreaterThan(0);

  const onPage = catalogValues.filter((value) => pseudoHtml.includes(value));
  expect(
    onPage.length,
    "no pseudo catalog value reached the rendered page — the catalog compiled to nothing",
  ).toBeGreaterThan(0);

  // (c) `noindex` on the pseudo page, and NOT on a market page. Both halves:
  //     a layout that marked every page noindex would pass the first alone.
  expect(pseudoHtml).toMatch(/<meta[^>]+name="robots"[^>]+content="noindex,nofollow"/);
  for (const market of ["en", "de"]) {
    const html = await read(market, "index.html");
    expect(html, `${market} must stay indexable`).toMatch(
      /<meta[^>]+name="robots"[^>]+content="index,follow"/,
    );
  }

  // (d) No hreflang set names the pseudo-locale — on ANY page, including the
  //     pseudo page's own. `portfolio/rules/i18n.md` §3.
  for (const locale of [...PSEUDO_I18N.locales]) {
    const html = await read(locale, "index.html");
    const alternates = html.match(/<link\b[^>]*\brel="alternate"[^>]*>/g) ?? [];
    expect(
      alternates.filter((tag) => tag.includes(`hreflang="${PSEUDO_TAG}"`)),
      `${locale}: an hreflang alternate names the pseudo-locale`,
    ).toEqual([]);
    expect(alternates.length, `${locale}: no alternates emitted at all`).toBeGreaterThan(0);

    // (e) The `path:` argument stayed FULL. Narrow it and `stripLocalePrefix`
    //     stops recognising the pseudo route's own prefix, so every alternate
    //     ON THAT PAGE is emitted double-prefixed — `/en/en-XA/` — silently.
    //     This is the only place that failure is visible.
    for (const tag of PSEUDO_I18N.locales) {
      expect(
        alternates.filter((alternate) => alternate.includes(`/${tag}/${PSEUDO_TAG}/`)),
        `${locale}: a double-prefixed alternate — the stripLocalePrefix argument was narrowed`,
      ).toEqual([]);
    }
  }

  // (f) The generated sitemap XML — not the configuration. Removing the entry
  //     from the integration's `i18n.locales` map strips ALTERNATES only and
  //     leaves the `<loc>`; the `filter` option is what excludes the route.
  const sitemapFiles = ["sitemap-0.xml", "sitemap-index.xml"];
  for (const file of sitemapFiles) {
    const xml = await read(file);
    expect(xml, `${file} names the pseudo-locale`).not.toContain(PSEUDO_TAG);
  }
  // Denominator: the sitemap is not empty of everything.
  const sitemap = await read("sitemap-0.xml");
  for (const market of ["en", "de"]) {
    expect(sitemap, `sitemap lost the ${market} route`).toContain(`/${market}/`);
  }
}

/**
 * Run the string-coverage sweep on the built tree and assert its REPORT, with
 * every denominator the sweep prints.
 *
 * The exit code alone is worth little here: a clean sweep, a no-op and an SSR
 * skip all exit 0, and only the message tells them apart. The counts are the
 * part that would change if the sweep started reading the wrong path segment,
 * grading the wrong documents, or carrying an allowlist entry that has stopped
 * matching.
 *
 * The report's shape is parsed rather than substring-matched, so an assertion
 * here cannot pass against a line that no longer carries the number it claims
 * to be about.
 */
async function assertStringCoverageClean(frontendRoot: string): Promise<void> {
  const report = await runOrThrow(
    frontendRoot,
    "pnpm",
    ["run", "i18n:string-coverage"],
    "pseudo-locale string coverage on the built dist",
  );
  expect(report).toContain("every user-facing string is catalog-sourced or allowlisted");

  const shape =
    /(\d+) covered locus\(es\) \((\d+) text, (\d+) attribute, (\d+) title, (\d+) meta, (\d+) json-ld\) across (\d+) pseudo document\(s\) of (\d+) swept; (\d+) bracketed, (\d+) allowlisted \((\d+)\/(\d+) entries live, (\d+) inapplicable at (\d+) user-facing locale\(s\)\); (\d+) <meta content> seen \((\d+) copy-bearing, (\d+) machine\)/;
  const matched = shape.exec(report);
  expect(
    matched,
    `the sweep's report line no longer carries its counts:\n${report}`,
  ).not.toBeNull();
  // Read positionally through a typed accessor rather than by destructuring: an
  // element read out of a matched group is `string | undefined` to the compiler,
  // and defaulting one to a number would let a shape change pass as a count.
  const group = (index: number): number => Number(matched![index]);
  const loci = group(1);
  const text = group(2);
  const attribute = group(3);
  const title = group(4);
  const meta = group(5);
  const jsonLd = group(6);
  const pseudoDocuments = group(7);
  const swept = group(8);
  const bracketed = group(9);
  const allowlisted = group(10);
  const entriesLive = group(11);
  const entriesDeclared = group(12);
  const entriesInapplicable = group(13);
  const userFacingLocales = group(14);
  const metasSeen = group(15);
  const metasCopy = group(16);
  const metasMachine = group(17);

  // The multi-frontend output layout, pinned. `base` and `outDir` move in
  // lockstep, so the pseudo document is `dist/main/en-XA/index.html` and the
  // locale is the segment AFTER the base — exactly one document, not zero and
  // not two.
  expect(pseudoDocuments, `expected exactly 1 pseudo document:\n${report}`).toBe(1);
  expect(swept, "the pseudo document is the ONLY document swept").toBeGreaterThan(pseudoDocuments);

  // Denominators. Each kind is reported separately so a zero in one is visible;
  // the sum is asserted because five counts that do not add up to the total
  // mean the classification lost a locus somewhere.
  expect(loci, `nothing was graded:\n${report}`).toBeGreaterThan(0);
  expect(text + attribute + title + meta + jsonLd).toBe(loci);
  // ALL FIVE kinds carry a floor, `attribute` included. Omitting it left the one
  // locus kind `devkit-user-facing-attributes.unit.test.ts` exists to protect
  // ungraded here, and it is not legitimately zero on this scenario: the pseudo
  // page carries exactly ONE, measured. It is `LocaleSwitcher`'s `aria-label`,
  // established by mutation rather than by inspection — renaming that attribute
  // in the template takes this count from 1 to 0 and reddens this line. The
  // switcher mounts because this project declares two USER-FACING locales, so
  // this floor is a property of THIS scenario; do not carry it to a scaffold
  // that mounts no switcher without measuring that scaffold.
  for (const [kind, count] of [
    ["text", text],
    ["attribute", attribute],
    ["title", title],
    ["meta", meta],
    ["json-ld", jsonLd],
  ] as const) {
    expect(count, `${kind} loci: the scaffold's pseudo page yields some\n${report}`).toBeGreaterThan(
      0,
    );
  }

  // The self-proof's numerator: some locus really did come back from the
  // catalog wearing its provenance tag.
  expect(bracketed, `no locus is bracket-delimited:\n${report}`).toBeGreaterThan(0);
  expect(bracketed).toBeLessThanOrEqual(loci);
  expect(allowlisted).toBeLessThanOrEqual(loci);

  // THE DEAD-ENTRY CHECK, observed on a real page rather than trusted. The
  // allowlist's liveness rule is STRICT: a template change that stops emitting
  // `og:site_name`, or drops a JSON-LD field, kills an entry and turns every
  // consumer's CI red. This row is where devkit finds that out first, and the
  // equality is what makes it visible as a NUMBER rather than only as an exit
  // code — `runOrThrow` would throw, but the failure message would name the
  // command rather than the count.
  expect(
    entriesDeclared,
    "the allowlist is empty, so its liveness rule asserts nothing",
  ).toBeGreaterThan(0);
  expect(
    entriesLive,
    `${entriesDeclared - entriesLive} allowlist entry/entries matched nothing:\n${report}`,
  ).toBe(entriesDeclared);

  // THE PRECONDITION ESCAPE, pinned SHUT on this scenario. An allowlist entry
  // may declare a structural precondition and is then neither live nor dead
  // while it is unmet — the escape a single-market project needs, because it
  // mounts no switcher and therefore emits no endonym for the endonym entry to
  // match. This project declares TWO user-facing locales, so every precondition
  // IS met and the escape must be carrying nothing: `0 inapplicable`, with the
  // equality above then meaning what it says. Without this the escape could
  // silently widen and `entriesLive === entriesDeclared` would still pass.
  expect(userFacingLocales, `this scenario declares two user-facing locales:\n${report}`).toBe(2);
  expect(
    entriesInapplicable,
    `every precondition is met at ${userFacingLocales} user-facing locales, so no entry may be excused:\n${report}`,
  ).toBe(0);

  // The `<meta>` completeness alarm's own denominators.
  expect(metasSeen, `no <meta content> was classified:\n${report}`).toBeGreaterThan(0);
  expect(metasCopy + metasMachine).toBe(metasSeen);
  expect(metasCopy, "no copy-bearing <meta> was found").toBeGreaterThan(0);
}

/**
 * Run `body` with the project manifest declaring NO pseudo-locale, then restore
 * it byte-for-byte.
 *
 * In place rather than on a copy: this scaffold is scenario-local and installed
 * (a `withMutatedCopy` here would clone a `node_modules` tree to change two
 * bytes), and the manifest is restored in a `finally` regardless of outcome.
 */
async function withoutPseudoDeclaration(
  scaffold: GeneratedScaffold,
  body: () => Promise<void>,
): Promise<void> {
  const manifest = path.join(scaffold.projectDir, ".gco.spec.json");
  const original = await readFile(manifest, "utf-8");
  const parsed = JSON.parse(original) as { i18n: { locales: string[] } };
  // Denominator on the mutation: it must actually have removed something, or
  // the "no pseudo-locale declared" branch below is reached for free.
  expect(parsed.i18n.locales, "the manifest never declared the pseudo-locale").toContain(
    PSEUDO_TAG,
  );
  parsed.i18n.locales = parsed.i18n.locales.filter((tag) => tag !== PSEUDO_TAG);

  try {
    await writeFile(manifest, `${JSON.stringify(parsed, null, 2)}\n`, "utf-8");
    await body();
  } finally {
    await writeFile(manifest, original, "utf-8");
  }
  expect(await readFile(manifest, "utf-8"), "the manifest was not restored").toBe(original);
}

/**
 * The sweep's EXIT 1, proven by writing a user-facing literal into a PAGE
 * SOURCE, rebuilding, and reading the report.
 *
 * The source seed is the whole point, and it is what an earlier revision seeding
 * `dist/` directly could not give. A string that never reached the catalog
 * originates in an `.astro` page, not in built output, so the chain this gate
 * exists for is: literal in source → survives `astro build` → lands in the
 * pseudo document Astro's `i18n.fallback` generates → parsed → classified →
 * missed by the allowlist → reported with its location → exit 1. Seeding `dist/`
 * proved everything from "parsed" rightwards and asserted nothing about the two
 * steps before it — including that the pseudo route, which is a FALLBACK
 * rendering of the default-locale page rather than an authored one, carries an
 * authored literal at all.
 *
 * It is also what makes the sweep and `local/no-hardcoded-user-string` provably
 * independent instruments (plan 5.6): eslint is not run here, so the sweep
 * catches this literal on its own.
 *
 * COST, measured rather than assumed: exactly ONE extra `astro build`. The
 * source is restored in a `finally` and the restore is asserted byte-for-byte;
 * `dist/` is then REMOVED rather than rebuilt, so this row pays for one build
 * and not two, and a step added after it fails loudly on a missing build instead
 * of quietly grading output carrying the probe.
 */
async function assertStringCoverageReportsAHardcodedSourceString(
  scaffoldDir: string,
  frontendRoot: string,
): Promise<void> {
  const page = path.join(
    frontendRoot,
    "src",
    "pages",
    PSEUDO_I18N.defaultLocale,
    "index.astro",
  );
  const original = await readFile(page, "utf-8");
  // Letters outside any bracket run, so the rendered text node carries copy the
  // pseudo transform never touched — the exact shape of a string an author
  // typed into markup instead of the catalog.
  const hardcoded = "Beta preview copy that never reached the catalog";
  const seeded = original.replace(
    "  </main>",
    `    <p data-t3-string-coverage-probe>${hardcoded}</p>\n  </main>`,
  );
  expect(
    seeded,
    "the probe did not land — the page source no longer closes with `  </main>`",
  ).not.toBe(original);

  const document = path.join(
    frontendRoot,
    "dist",
    PSEUDO_OUTPUT_PREFIX,
    PSEUDO_TAG,
    "index.html",
  );
  let result: CommandResult;
  let builtDocument: string;
  const startedAt = Date.now();
  try {
    await writeFile(page, seeded, "utf-8");
    await build(scaffoldDir, PSEUDO_FRONTEND);
    builtDocument = await readFile(document, "utf-8");
    result = await runCommand("pnpm", ["run", "i18n:string-coverage"], {
      cwd: frontendRoot,
      timeout: 12 * 60_000,
    });
  } finally {
    await writeFile(page, original, "utf-8");
  }
  // The DoD box this row satisfies is conditional on the extra build being
  // affordable, so the cost is printed rather than argued about.
  console.log(
    `[t3-string-coverage] source seed + rebuild + sweep: ${Math.round((Date.now() - startedAt) / 1000)}s`,
  );
  expect(await readFile(page, "utf-8"), "the page source was not restored").toBe(original);
  await rm(path.join(frontendRoot, "dist"), { recursive: true, force: true });

  // THE STEP THE dist SEED COULD NOT MAKE: the literal survived the build and
  // reached the pseudo route, which is generated by fallback rather than
  // authored. Asserted before the report, so a failure here reads as "the
  // literal never arrived" rather than as "the sweep missed it".
  expect(
    builtDocument,
    "the seeded literal did not survive `astro build` into the pseudo document",
  ).toContain(hardcoded);

  // EXIT 1 — a finding — and not exit 2, which is the sweep unable to answer.
  expect(
    result.exitCode,
    `the sweep did not FAIL on an uncatalogued string:\n${result.output.slice(-3000)}`,
  ).toBe(1);
  expect(result.output).toContain("[uncovered]");
  expect(result.output).toContain(hardcoded);
  // Reported with its exact location: the file, and a locator for the element.
  expect(result.output).toContain(`${PSEUDO_OUTPUT_PREFIX}/${PSEUDO_TAG}/index.html`);
  expect(result.output).toMatch(/\bp \(#\d+\) #text=/);
  // Exactly one finding: the probe. More would mean the seeding disturbed
  // something else, and the run would be evidence about the wrong thing.
  // Anchored against a preceding digit — `toContain("1 finding(s)")` also
  // passes on `11 finding(s)`, which is the opposite of what it claims.
  expect(result.output, `expected exactly 1 finding:\n${result.output.slice(-3000)}`).toMatch(
    /(?<!\d)1 finding\(s\)/u,
  );
}

describe("T3 — a declared pseudo-locale is filtered from every rendered surface [T3]", () => {
  let scaffold: GeneratedScaffold;

  beforeAll(async () => {
    if (gate.skip) return;
    scaffold = await generateViaCreate(getScenario(PSEUDO_SCENARIO), {
      generateLockfile: true,
      i18n: PSEUDO_I18N,
    });
    await install(scaffold);
  }, 30 * 60_000);

  afterAll(async () => {
    if (!gate.skip && scaffold) await cleanupDir(scaffold.scenarioDir);
  });

  it.skipIf(gate.skip)(
    `negotiation at both entry points, rendered-page exclusions, and the pseudo catalog's non-empty compile (${gate.reason})`,
    async () => {
      const root = frontendPath(scaffold, PSEUDO_FRONTEND);

      // 1. Negotiation, before anything is built — it needs no artifact, which
      //    is exactly why the leak sweep cannot cover it. The assertions SHIP in
      //    the template (see `SHIPPED_NEGOTIATION_TEST` above); this runs them
      //    in a real installed project rather than a copy of them.
      //
      //    The `astro:middleware` alias they need lives in the project's own
      //    `tests/helpers/vitest-helpers.ts`, so it is exercised here too — a
      //    probe-local alias would have hidden a broken one.
      const probeDir = path.join(root, "src", "t3-negotiation");
      await mkdir(probeDir, { recursive: true });
      // The switcher's must-stay-full argument, proven on a RENDERED component
      // rather than on source text: stand the reader on `/en-XA/guide/`, click
      // `de`, and read the navigation target the handler actually computed.
      await writeFile(
        path.join(probeDir, "pseudo-switcher.unit.test.ts"),
        switcherProbe(),
        "utf-8",
      );
      // Coverage off, and nothing else: the base config is otherwise the one the
      // project's own `pnpm test:unit` uses, so a run here cannot pass on a
      // configuration the project does not have.
      const probeConfig = path.join(root, "vitest.t3-negotiation.config.ts");
      await writeFile(
        probeConfig,
        [
          "import { defineConfig, mergeConfig } from 'vitest/config';",
          "",
          "import base from './vitest.unit.config.ts';",
          "",
          "export default mergeConfig(base, defineConfig({ test: { coverage: { enabled: false } } }));",
          "",
        ].join("\n"),
        "utf-8",
      );
      try {
        await runOrThrow(
          root,
          "pnpm",
          [
            "exec",
            "vitest",
            "run",
            "--config=vitest.t3-negotiation.config.ts",
            SHIPPED_NEGOTIATION_TEST,
            "src/t3-negotiation/pseudo-switcher.unit.test.ts",
          ],
          "pseudo-locale negotiation at both entry points, and the switcher's locale swap",
        );
      } finally {
        await rm(probeDir, { recursive: true, force: true });
        await rm(probeConfig, { force: true });
      }

      // 2. Rendered output.
      await build(scaffold.projectDir, PSEUDO_FRONTEND);
      await assertPseudoBuildArtifacts(root, PSEUDO_OUTPUT_PREFIX);

      // 3. `seo:check` green. This is what makes the noindex/alternates pair
      //    atomic rather than ordered: narrowed alternates while the pseudo
      //    page is still indexable reddens hreflang reciprocity on the DEFAULT
      //    page, because the reciprocity validator skips noindex documents and
      //    its findings are issues, not warnings.
      await runOrThrow(root, "pnpm", ["run", "seo:check"], "pseudo-locale SEO validation");

      // 4. The LEAK SWEEP, against the build made just above.
      //
      // This is the only place in either repository where the sweep runs over a
      // real `astro build` rather than a hand-built fixture tree. Its unit tests
      // construct documents by hand precisely so they can construct leaks that
      // today's template cannot emit; that leaves the complementary risk — a
      // template that stops emitting what the sweep reads, or a sweep that
      // cannot parse what Astro actually writes — covered by nothing else.
      //
      // Its stdout is asserted, not just its exit code: a clean sweep and a
      // no-op both exit 0, and only the message tells them apart. The sweep's
      // own positive precondition makes the "no-op" case a failure here anyway,
      // but the assertion says so at THIS level rather than relying on it.
      //
      // The `of which 1 pseudo` clause is asserted as DEFENCE IN DEPTH, and the
      // reason is worth stating precisely because the obvious one is wrong: it
      // is NOT that "no leak" could otherwise be printed for a build with no
      // pseudo document. It could not — zero pseudo documents makes the sweep's
      // own precondition return `unproven`, `runOrThrow` throws on the non-zero
      // exit, and the clean line is never printed at all.
      //
      // What it actually buys: this row is the only place the multi-frontend
      // output layout (`dist/main/en-XA/`) is exercised end to end, and the
      // count is the one part of the clean line that would change if the sweep
      // started finding the pseudo route somewhere unexpected — two pseudo
      // documents, or one found under a base it should not have matched. It
      // pins the number, not the existence.
      const sweep = await runOrThrow(
        root,
        "pnpm",
        ["run", "i18n:leak-sweep"],
        "pseudo-locale leak sweep on the built dist",
      );
      expect(sweep).toContain(`no leak of "${PSEUDO_TAG}"`);
      expect(
        sweep,
        "the sweep's pseudo-document COUNT changed: expected exactly 1 under the Astro base",
      ).toContain("of which 1 pseudo");

      // 5. The STRING-COVERAGE SWEEP, against the same build.
      //
      // Same argument as the leak sweep above, and it applies harder: until
      // this row existed, `scripts/i18n/string-coverage-cli.ts` was executed by
      // NO test in either repository. Deleting its `process.exitCode = 1` left
      // every gate green — verbatim the defect Phase 2 already paid for once.
      // Its unit tests build documents by hand; nothing ran the CLI, nothing
      // ran `scanPseudoDocuments` over real Astro output, and nothing exercised
      // the allowlist's dead-entry check against a real page.
      //
      // MULTI-FRONTEND × PSEUDO-DECLARING is the pair this must run on, for the
      // reason `PSEUDO_SCENARIO` states at length: the CLI reads the locale from
      // the segment AFTER `COMPONENT_ROOT`, and its own comment records that
      // reading segment 0 instead "finds zero pseudo documents and the
      // self-proof fails permanently — a real defect the leak sweep shipped
      // once". That failure is not asserted separately below because it cannot
      // be: zero pseudo documents makes the sweep `unproven`, the CLI exits 1,
      // and `runOrThrow` throws. The `1 pseudo document(s)` assertion pins the
      // count on the way through.
      await assertStringCoverageClean(root);

      // 6. The SCRIPT-LEVEL NO-OP — 5.8's SECOND layer, EXECUTED rather than
      //    asserted. The first layer is the workflow guard, which
      //    `devkit-pseudo-ci-guards.unit.test.ts` executes; that guard runs the
      //    script or does not, and says nothing about what the script does when
      //    it IS run on a project declaring no pseudo-locale.
      await withoutPseudoDeclaration(scaffold, async () => {
        const noop = await runOrThrow(
          root,
          "pnpm",
          ["run", "i18n:string-coverage"],
          "string coverage on a project that declares no pseudo-locale",
        );
        expect(noop).toContain("no-op: .gco.spec.json declares no pseudo-locale");
        // The REASON names the declaration it read, which is what makes a
        // no-op distinguishable from a clean sweep in a CI log.
        expect(noop).toContain(
          `i18n.locales = [${PSEUDO_I18N.locales.filter((tag) => tag !== PSEUDO_TAG).join(", ")}]`,
        );
        // Positive control on the negative: a no-op grades nothing, so it must
        // print no verdict at all. Without this, "contains no-op" would still
        // pass for a run that ALSO swept and reported.
        expect(noop, "the no-op branch graded something").not.toContain("covered locus(es)");
      });

      // 7. The NEGATIVE — the sweep shown FAILING on this path, not only
      //    passing. Everything above it is an absence assertion plus an exit
      //    code, and every one of them survives `process.exitCode = 1` being
      //    deleted from the CLI.
      //
      //    LAST, and it must stay last: it rebuilds with a seeded page source
      //    and then removes `dist/` instead of rebuilding it a second time.
      await assertStringCoverageReportsAHardcodedSourceString(scaffold.projectDir, root);
    },
    45 * 60_000,
  );
});
