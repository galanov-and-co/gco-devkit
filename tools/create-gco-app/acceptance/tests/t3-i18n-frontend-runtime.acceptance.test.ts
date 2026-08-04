/**
 * Phase 8's ONE shared two-locale T3 artifact case.
 *
 * This is deliberately not a third global scaffold: it is the one exceptional
 * i18n shape and it keeps its built `dist/` directories alive for assertions
 * added by Phases 9 and 10.  The ordinary shared scaffolds stay read-only and
 * single-locale, so mutating one would violate the harness contract.
 */

import { existsSync } from "node:fs";
import { mkdir, readFile, rm, writeFile } from "node:fs/promises";
import path from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import {
  cleanupDir,
  frontendDir,
  generateViaCreate,
  getScenario,
  requireTier,
  runCommand,
  Tier,
  withMutatedCopy,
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
  const result = await runCommand(command, args, { cwd, timeout: 12 * 60_000 });
  if (result.exitCode !== 0) {
    throw new Error(`${label} failed:\n${result.output.slice(-3000)}`);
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
        "const port = 493" + (frontend === "main" ? "21" : "22") + ";",
        "export default defineConfig({",
        "  testDir: '.',",
        "  timeout: 120_000,",
        "  workers: 1,",
        "  use: { baseURL: `http://127.0.0.1:${port}` },",
        "  webServer: {",
        "    cwd: '..',",
        "    command: `pnpm exec astro preview --host 127.0.0.1 --port ${port}`,",
        "    url: `http://127.0.0.1:${port}/" + frontend + "/en/`,",
        "    reuseExistingServer: false,",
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
      `${frontend} second-locale hydration`,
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
        expect(wrangler).not.toContain("/*");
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
    55 * 60_000,
  );
});
