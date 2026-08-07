/**
 * The T3 i18n artifact cases. **TWO scaffolds, each exceptional in a different
 * way**, and neither is one of the shared global scaffolds — those stay
 * read-only and single-locale, so mutating one would violate the harness
 * contract.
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

// ─── The pseudo-locale, on rendered output ────────────────────────────────────

/** A frontend-only project declaring a market locale AND the pseudo-locale. */
const PSEUDO_I18N = { defaultLocale: "en", locales: ["en", "de", "en-XA"] };
const PSEUDO_TAG = "en-XA";
const PSEUDO_FRONTEND = "main";

/**
 * A vitest file seeded INTO the generated project that drives both negotiator
 * entry points through their real wiring.
 *
 * Written into the project rather than asserted from here, and that is the
 * whole design: `negotiate-locale.ts` is a pure function taking a `locales`
 * argument, so unit-testing it proves nothing about which list the CALLERS
 * pass. `src/locale-router.ts` and `src/middleware.ts` are the two callers —
 * one per deployment mode — and each is imported here as the deployment imports
 * it, so the argument under test is the one that actually ships.
 *
 * **Every negative is paired with a positive control in the same run.** "No
 * pseudo redirect" is an absence assertion: it passes just as happily against a
 * router that threw, a middleware that returned nothing, or a header the
 * harness dropped in transit. So `Accept-Language: de` must still resolve to
 * `/de/`, and a legitimate `de` cookie must still be honoured. A run that
 * negotiated NOTHING fails instead of passing.
 */
function negotiationProbe(): string {
  return [
    "import { describe, expect, it } from 'vitest';",
    "",
    "import { LOCALE_COOKIE_NAME } from '../i18n/locale-preference.ts';",
    "import { LOCALES, USER_FACING_LOCALES } from '../i18n/locales.ts';",
    "import router from '../locale-router.ts';",
    "",
    "const ROOT = 'https://example.com/';",
    "const env = { ASSETS: { fetch: async () => new Response('asset') } };",
    "",
    "/** The static Worker entry point, driven exactly as the deployment drives it. */",
    "async function workerNegotiate(headers: Record<string, string>): Promise<string | null> {",
    "  const response = await router.fetch(new Request(ROOT, { headers }), env);",
    "  return response.headers.get('Location');",
    "}",
    "",
    "/** The SSR entry point. A deployment runs ONE of the two, never both. */",
    "async function ssrNegotiate(headers: Record<string, string>): Promise<string | null> {",
    "  const { onRequest } = await import('../middleware.ts');",
    "  const context = {",
    "    isPrerendered: false,",
    "    request: new Request(ROOT, { headers }),",
    "    url: new URL(ROOT),",
    "    originPathname: '/',",
    "  };",
    "  const handler = onRequest as unknown as (",
    "    c: unknown,",
    "    n: () => unknown,",
    "  ) => Promise<Response>;",
    "  const result = await handler(context, () => new Response('next'));",
    "  return result.headers.get('Location');",
    "}",
    "",
    "const ENTRY_POINTS = [",
    "  ['static Worker', workerNegotiate],",
    "  ['SSR middleware', ssrNegotiate],",
    "] as const;",
    "",
    "describe.each(ENTRY_POINTS)('%s locale negotiation', (_label, negotiate) => {",
    "  // POSITIVE CONTROLS FIRST, and they are not decoration. Every assertion",
    "  // below them is an ABSENCE assertion, and an absence assertion passes just",
    "  // as happily against a router that threw, a middleware that returned",
    "  // nothing, or a header the harness dropped in transit. These two must",
    "  // succeed in the same run, so a run that negotiated NOTHING fails.",
    "  it('POSITIVE CONTROL: still negotiates a market from Accept-Language', async () => {",
    "    expect(await negotiate({ 'Accept-Language': 'de' })).toBe('https://example.com/de/');",
    "  });",
    "",
    "  it('POSITIVE CONTROL: still honours a legitimate stored preference', async () => {",
    "    expect(await negotiate({ Cookie: `${LOCALE_COOKIE_NAME}=de` })).toBe(",
    "      'https://example.com/de/',",
    "    );",
    "  });",
    "",
    "  it('does not resolve an explicit Accept-Language pseudo-locale', async () => {",
    "    // The one header case that reaches the pseudo-locale on a conforming",
    "    // project: an EXACT canonical match. A visitor is unlikely to send it by",
    "    // accident but it is trivially reachable, and it lands them on mangled",
    "    // bracketed copy, on a page that is noindex and therefore invisible to",
    "    // every SEO gate.",
    "    const location = await negotiate({ 'Accept-Language': 'en-XA' });",
    "    expect(location).not.toContain('en-XA');",
    "    expect(location).toBe('https://example.com/en/');",
    "  });",
    "",
    "  it('does not honour a pseudo-locale cookie', async () => {",
    "    // Sharper than the header: `core/rules/i18n.md` §8 makes a stored",
    "    // preference PERMANENT, so a pseudo-locale cookie accepted once is",
    "    // accepted forever.",
    "    const location = await negotiate({ Cookie: `${LOCALE_COOKIE_NAME}=en-XA` });",
    "    expect(location).not.toContain('en-XA');",
    "    expect(location).toBe('https://example.com/en/');",
    "  });",
    "",
    "  it('rejects the cookie even when a pseudo Accept-Language agrees with it', async () => {",
    "    expect(",
    "      await negotiate({",
    "        Cookie: `${LOCALE_COOKIE_NAME}=en-XA`,",
    "        'Accept-Language': 'en-XA',",
    "      }),",
    "    ).toBe('https://example.com/en/');",
    "  });",
    "",
    "  it('still resolves an en-US header to en, not to the pseudo-locale', async () => {",
    "    // Negotiation does not stop at an exact match: it falls back to the FIRST",
    "    // language-subtag match in DECLARATION ORDER. `en` preceding `en-XA` is",
    "    // what makes this safe, and that ordering is a bound, not an incidental.",
    "    expect(await negotiate({ 'Accept-Language': 'en-US' })).toBe('https://example.com/en/');",
    "  });",
    "});",
    "",
    "describe('the two exported views', () => {",
    "  it('declares the pseudo-locale and narrows it out of the user-facing view', () => {",
    "    // The denominator for every assertion above. Without it, a build whose",
    "    // pseudo-locale silently failed to be declared at all would satisfy the",
    "    // whole file — having nothing to negotiate is not the same as refusing.",
    "    expect([...LOCALES]).toContain('en-XA');",
    "    expect([...USER_FACING_LOCALES]).not.toContain('en-XA');",
    "  });",
    "});",
    "",
  ].join("\n");
}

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
    "import { LOCALES, USER_FACING_LOCALES } from '@/i18n/locales.ts';",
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
    "    render(LocaleSwitcher);",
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
    "    render(LocaleSwitcher);",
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
async function assertPseudoBuildArtifacts(frontendRoot: string): Promise<void> {
  const outputRoot = path.join(frontendRoot, "dist");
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
  //     pseudo page's own. `core/rules/i18n.md` §3.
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

describe("T3 — a declared pseudo-locale is filtered from every rendered surface [T3]", () => {
  let scaffold: GeneratedScaffold;

  beforeAll(async () => {
    if (gate.skip) return;
    scaffold = await generateViaCreate(getScenario("frontend-only"), {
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
      //    is exactly why the leak sweep cannot cover it.
      const probeDir = path.join(root, "src", "t3-negotiation");
      await mkdir(probeDir, { recursive: true });
      await writeFile(
        path.join(probeDir, "pseudo-negotiation.unit.test.ts"),
        negotiationProbe(),
        "utf-8",
      );
      // `astro:middleware` is a VIRTUAL module: outside an Astro build Vite
      // cannot resolve the specifier at all, so import analysis fails before
      // any mock could run — `vi.mock` is the wrong instrument here and an
      // alias is the right one. `defineMiddleware` is an identity wrapper, so
      // the stub replaces nothing under test: the argument this probe exists to
      // check is the `locales` list the middleware hands the negotiator, and
      // that code is imported exactly as it ships.
      await writeFile(
        path.join(probeDir, "astro-middleware-stub.ts"),
        "export const defineMiddleware = <T>(handler: T): T => handler;\n",
        "utf-8",
      );
      // The switcher's must-stay-full argument, proven on a RENDERED component
      // rather than on source text: stand the reader on `/en-XA/guide/`, click
      // `de`, and read the navigation target the handler actually computed.
      await writeFile(
        path.join(probeDir, "pseudo-switcher.unit.test.ts"),
        switcherProbe(),
        "utf-8",
      );
      const probeConfig = path.join(root, "vitest.t3-negotiation.config.ts");
      await writeFile(
        probeConfig,
        [
          "import path from 'node:path';",
          "import { defineConfig, mergeConfig } from 'vitest/config';",
          "",
          "import base from './vitest.unit.config.ts';",
          "",
          "export default mergeConfig(",
          "  base,",
          "  defineConfig({",
          "    test: {",
          "      coverage: { enabled: false },",
          "      alias: {",
          "        'astro:middleware': path.resolve(",
          "          import.meta.dirname,",
          "          'src/t3-negotiation/astro-middleware-stub.ts',",
          "        ),",
          "      },",
          "    },",
          "  }),",
          ");",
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
            "src/t3-negotiation/pseudo-negotiation.unit.test.ts",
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
      await assertPseudoBuildArtifacts(root);

      // 3. `seo:check` green. This is what makes the noindex/alternates pair
      //    atomic rather than ordered: narrowed alternates while the pseudo
      //    page is still indexable reddens hreflang reciprocity on the DEFAULT
      //    page, because the reciprocity validator skips noindex documents and
      //    its findings are issues, not warnings.
      await runOrThrow(root, "pnpm", ["run", "seo:check"], "pseudo-locale SEO validation");
    },
    45 * 60_000,
  );
});
