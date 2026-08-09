/**
 * The `i18n` rule: does it actually fire on each drift class it claims to catch?
 *
 * Every derived surface here is reconciled against `.gco.spec.json`'s `i18n`
 * block. A test that only asserted "a consistent project passes" would be
 * satisfied by a rule that never reports anything, so each of the three
 * surfaces gets a seeded mismatch AND a consistent counterpart — the pair is
 * what distinguishes a working rule from an inert one.
 */

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { i18nRule } from '../src/rules/i18n.js';
import { rules } from '../src/runner.js';
import { readManifest } from '../src/manifest.js';
import type { Component, I18nConfig, ProjectManifest } from '../src/manifest.js';

let tmpRoot: string;

beforeEach(() => {
  tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'gco-i18n-'));
});

afterEach(() => {
  fs.rmSync(tmpRoot, { recursive: true, force: true });
});

const FRONTEND: Component = { name: 'main', type: 'frontend', path: 'frontend/main' };
const MOBILE: Component = { name: 'app', type: 'mobile', path: 'mobile/app' };

function manifestWith(i18n: I18nConfig, components: Component[]): ProjectManifest {
  return {
    name: 'demo',
    spec: { org: 'galanov-and-co', domain: 'demo.dev', i18n, components, databases: [] },
  };
}

/**
 * Write a real `.gco.spec.json`, so a test can walk the path the user does:
 * hand-edit the file → `readManifest` → the rule. Assertions that build the
 * manifest object directly skip `readManifest`, which is where a silent repair
 * can make a rule branch unreachable while its unit test still passes.
 */
function writeSpec(i18n: unknown, components: Component[] = []): void {
  fs.writeFileSync(
    path.join(tmpRoot, '.gco.spec.json'),
    JSON.stringify(
      {
        name: 'demo',
        org: 'galanov-and-co',
        domain: 'demo.dev',
        i18n,
        components,
        databases: [],
      },
      null,
      2,
    ),
  );
}

function writeComponentFile(component: Component, name: string, body: string): void {
  const dir = path.join(tmpRoot, component.path);
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, name), body);
}

function writeCatalogs(component: Component, tags: string[]): void {
  const dir = path.join(tmpRoot, component.path, 'messages');
  fs.mkdirSync(dir, { recursive: true });
  for (const tag of tags) {
    fs.writeFileSync(path.join(dir, `${tag}.json`), '{}\n');
  }
}

/** An astro.config.ts wired for the given locales. */
function astroConfig(defaultLocale: string, locales: string[]): string {
  return `
import { defineConfig } from 'astro/config';

export default defineConfig({
  site: 'https://demo.dev',
  i18n: {
    defaultLocale: '${defaultLocale}',
    locales: [${locales.map((l) => `'${l}'`).join(', ')}],
    routing: { prefixDefaultLocale: true },
  },
  integrations: [],
});
`;
}

/** The Phase 8 generated Astro config, whose values are imported constants. */
function generatedAstroConfig(): string {
  return `
import { defineConfig } from 'astro/config';
import { DEFAULT_LOCALE, LOCALES } from './src/i18n/locales.ts';

export default defineConfig({
  i18n: {
    defaultLocale: DEFAULT_LOCALE,
    locales: [...LOCALES],
    routing: { prefixDefaultLocale: true, fallbackType: 'rewrite' },
  },
});
`;
}

function writeLocaleModule(defaultLocale: string, locales: string[]): void {
  const file = path.join(tmpRoot, FRONTEND.path, 'src/i18n/locales.ts');
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(
    file,
    `export const DEFAULT_LOCALE = '${defaultLocale}';\nexport const LOCALES = [${locales
      .map((locale) => `'${locale}'`)
      .join(', ')}] as const;\n`,
  );
}

/** An app.config.ts wired with the expo-localization plugin. */
function appConfig(locales: string[]): string {
  return `
const config = {
  name: 'app',
  plugins: [
    'expo-router',
    ['expo-splash-screen', { image: './assets/splash-icon.png' }],
    ['expo-localization', { supportedLocales: [${locales.map((l) => `'${l}'`).join(', ')}], supportsRTL: true }],
  ],
};
export default config;
`;
}

// ─── The consistent baseline ──────────────────────────────────────────────────

describe('i18n rule — a consistent project', () => {
  it('passes when every surface matches the declaration', async () => {
    const i18n: I18nConfig = { defaultLocale: 'en', locales: ['en', 'de'] };
    writeComponentFile(FRONTEND, 'astro.config.ts', astroConfig('en', ['en', 'de']));
    writeCatalogs(FRONTEND, ['en', 'de']);
    writeComponentFile(MOBILE, 'app.config.ts', appConfig(['en', 'de']));
    writeCatalogs(MOBILE, ['en', 'de']);

    const results = await i18nRule.run(tmpRoot, manifestWith(i18n, [FRONTEND, MOBILE]));
    expect(results).toEqual([]);
  });

  it('passes a PRE-CONTRACT single-locale project whose surfaces are not yet wired', async () => {
    // `['en']` is not what a scaffold emits — that is the row below. It is what a
    // manifest written before the pseudo-locale carries, and what `readI18n`
    // back-fills when a manifest has no `i18n` block at all, so flagging its
    // unwired surfaces would fail projects that predate the machinery.
    const i18n: I18nConfig = { defaultLocale: 'en', locales: ['en'] };
    writeComponentFile(FRONTEND, 'astro.config.ts', 'export default {};\n');

    const results = await i18nRule.run(tmpRoot, manifestWith(i18n, [FRONTEND]));
    expect(results).toEqual([]);
  });

  it('passes a project declaring the SCAFFOLD default whose surfaces are not yet wired', async () => {
    // `['en', 'en-XA']` is what a fresh scaffold emits, so this is the same
    // not-yet-wired state as the test above and must report the same nothing.
    // Without it every fresh scaffold's first doctor run names every unwired
    // surface — loud about nothing.
    const i18n: I18nConfig = { defaultLocale: 'en', locales: ['en', 'en-XA'] };
    writeComponentFile(FRONTEND, 'astro.config.ts', 'export default {};\n');
    writeComponentFile(MOBILE, 'app.config.ts', 'export default {};\n');

    const results = await i18nRule.run(tmpRoot, manifestWith(i18n, [FRONTEND, MOBILE]));
    expect(results).toEqual([]);
  });

  it('reports an unwired surface once a MARKET locale joins the scaffold default', async () => {
    // The carve-out's upper bound, in the direction 6.3 widens it: recognizing
    // `['en', 'en-XA']` must not turn into recognizing "anything that starts
    // with the default". A declared market locale is a project that has decided
    // to ship one, and an unwired surface is then actionable.
    const i18n: I18nConfig = { defaultLocale: 'en', locales: ['en', 'de', 'en-XA'] };
    writeComponentFile(FRONTEND, 'astro.config.ts', 'export default {};\n');

    const results = await i18nRule.run(tmpRoot, manifestWith(i18n, [FRONTEND]));
    expect(results.map((r) => r.message)).toContain(
      'astro.config.ts i18n declares no locales, but this surface must carry en, de, en-XA',
    );
  });

  it('does NOT recognize the scaffold default in the wrong order', async () => {
    // The carve-out is order-sensitive, sharing `checkPseudoLocaleBounds`'
    // ordering bound: `['en-XA', 'en']` is a declaration §1 REJECTS, so
    // suppressing unwired reports on it would go quiet on a manifest the doctor
    // faults two lines later. Both facts are asserted — the bound fires AND the
    // suppression does not.
    const i18n: I18nConfig = { defaultLocale: 'en', locales: ['en-XA', 'en'] };
    writeComponentFile(FRONTEND, 'astro.config.ts', 'export default {};\n');

    const results = await i18nRule.run(tmpRoot, manifestWith(i18n, [FRONTEND]));
    const messages = results.map((r) => r.message);
    expect(messages).toContain(
      'astro.config.ts i18n declares no locales, but this surface must carry en-XA, en',
    );
    expect(messages.some((m) => m.includes('before the default locale'))).toBe(true);
  });

  it('reports a single NON-DEFAULT locale whose surfaces are not wired', async () => {
    // The case that pins the carve-out's boundary. The test above passes under
    // both a `locales.length === 1` predicate and a deep-equals-DEFAULT_I18N
    // one, so on its own it does not distinguish them. This one does: the
    // templates emit English pages, `lang`, and routing, so a project declaring
    // only `de` with nothing wired serves the wrong language on every route.
    // That is a misconfiguration the user can act on, not a not-yet-wired state.
    const i18n: I18nConfig = { defaultLocale: 'de', locales: ['de'] };
    writeComponentFile(FRONTEND, 'astro.config.ts', 'export default {};\n');

    const results = await i18nRule.run(tmpRoot, manifestWith(i18n, [FRONTEND]));
    expect(results.map((r) => r.message)).toContain(
      'astro.config.ts i18n declares no locales, but this surface must carry de',
    );
  });

  it('reports a surface whose defaultLocale contradicts the manifest even with no locales array', async () => {
    // `readAstroLocales` yields `locales: null` whenever the i18n block carries
    // no `locales` array — even when it does carry a `defaultLocale`. Returning
    // early on that left a present-but-contradicting default unmentioned.
    const i18n: I18nConfig = { defaultLocale: 'de', locales: ['de'] };
    writeComponentFile(
      FRONTEND,
      'astro.config.ts',
      "export default { i18n: { defaultLocale: 'en', routing: { prefixDefaultLocale: true } } };\n",
    );

    const results = await i18nRule.run(tmpRoot, manifestWith(i18n, [FRONTEND]));
    expect(results.map((r) => r.message)).toContain(
      'astro.config.ts i18n defaults to "en" but .gco.spec.json declares "de"',
    );
  });

  it('ignores components that carry no locale surface (worker, go)', async () => {
    const i18n: I18nConfig = { defaultLocale: 'en', locales: ['en', 'de'] };
    const components: Component[] = [
      { name: 'api', type: 'worker', path: 'edge/workers/api' },
      { name: 'api', type: 'go', path: 'server/api' },
    ];

    const results = await i18nRule.run(tmpRoot, manifestWith(i18n, components));
    expect(results).toEqual([]);
  });
});

// ─── Surface 1: astro.config.ts ───────────────────────────────────────────────

describe('i18n rule — astro.config.ts drift', () => {
  it('resolves the generated imported locale constants without a false error', async () => {
    const i18n: I18nConfig = { defaultLocale: 'en', locales: ['en', 'de'] };
    writeComponentFile(FRONTEND, 'astro.config.ts', generatedAstroConfig());
    writeLocaleModule('en', ['en', 'de']);
    writeCatalogs(FRONTEND, ['en', 'de']);

    const results = await i18nRule.run(tmpRoot, manifestWith(i18n, [FRONTEND]));
    expect(results).toEqual([]);
  });

  it('fires when the generated locale constant loses a declared locale', async () => {
    const i18n: I18nConfig = { defaultLocale: 'en', locales: ['en', 'de'] };
    writeComponentFile(FRONTEND, 'astro.config.ts', generatedAstroConfig());
    writeLocaleModule('en', ['de']);
    writeCatalogs(FRONTEND, ['en', 'de']);

    const results = await i18nRule.run(tmpRoot, manifestWith(i18n, [FRONTEND]));
    const astro = results.filter((result) => result.file === 'astro.config.ts');
    expect(astro).toHaveLength(1);
    expect(astro[0]?.message).toContain('missing declared locale(s): en');
  });

  it('fires when the generated default-locale constant contradicts the manifest', async () => {
    const i18n: I18nConfig = { defaultLocale: 'en', locales: ['en', 'de'] };
    writeComponentFile(FRONTEND, 'astro.config.ts', generatedAstroConfig());
    writeLocaleModule('de', ['en', 'de']);
    writeCatalogs(FRONTEND, ['en', 'de']);

    const results = await i18nRule.run(tmpRoot, manifestWith(i18n, [FRONTEND]));
    const astro = results.filter((result) => result.file === 'astro.config.ts');
    expect(astro).toHaveLength(1);
    expect(astro[0]?.message).toContain('defaults to "de" but .gco.spec.json declares "en"');
  });

  it('fires when a declared locale is missing from the Astro locale list', async () => {
    const i18n: I18nConfig = { defaultLocale: 'en', locales: ['en', 'de'] };
    writeComponentFile(FRONTEND, 'astro.config.ts', astroConfig('en', ['en']));
    writeCatalogs(FRONTEND, ['en', 'de']);

    const results = await i18nRule.run(tmpRoot, manifestWith(i18n, [FRONTEND]));
    const astro = results.filter((r) => r.file === 'astro.config.ts');
    expect(astro).toHaveLength(1);
    expect(astro[0]?.message).toContain('missing declared locale(s): de');
    expect(astro[0]?.resource).toBe('frontend/main');
  });

  it('fires when Astro declares a locale the manifest does not', async () => {
    const i18n: I18nConfig = { defaultLocale: 'en', locales: ['en'] };
    writeComponentFile(FRONTEND, 'astro.config.ts', astroConfig('en', ['en', 'fr']));
    writeCatalogs(FRONTEND, ['en']);

    const results = await i18nRule.run(tmpRoot, manifestWith(i18n, [FRONTEND]));
    const astro = results.filter((r) => r.file === 'astro.config.ts');
    expect(astro).toHaveLength(1);
    expect(astro[0]?.message).toContain('undeclared locale(s): fr');
  });

  it('fires when the Astro default disagrees with the declared default', async () => {
    const i18n: I18nConfig = { defaultLocale: 'de', locales: ['en', 'de'] };
    writeComponentFile(FRONTEND, 'astro.config.ts', astroConfig('en', ['en', 'de']));
    writeCatalogs(FRONTEND, ['en', 'de']);

    const results = await i18nRule.run(tmpRoot, manifestWith(i18n, [FRONTEND]));
    const astro = results.filter((r) => r.file === 'astro.config.ts');
    expect(astro).toHaveLength(1);
    expect(astro[0]?.message).toContain('defaults to "en" but .gco.spec.json declares "de"');
  });

  // The DoD case: a locale added to the manifest, astro.config.ts untouched.
  it('fires when a multi-locale project leaves astro.config.ts unwired', async () => {
    const i18n: I18nConfig = { defaultLocale: 'en', locales: ['en', 'de'] };
    writeComponentFile(FRONTEND, 'astro.config.ts', 'export default {};\n');
    writeCatalogs(FRONTEND, ['en', 'de']);

    const results = await i18nRule.run(tmpRoot, manifestWith(i18n, [FRONTEND]));
    const astro = results.filter((r) => r.file === 'astro.config.ts');
    expect(astro).toHaveLength(1);
    expect(astro[0]?.message).toContain('declares no locales');
    expect(astro[0]?.message).toContain('en, de');
  });

  // Brace counting, not a lazy regex: `routing: { … }` nested inside the i18n
  // block ends a `[\s\S]*?` match early and the locale list is never seen.
  it('reads the locale list past a nested object in the i18n block', async () => {
    const i18n: I18nConfig = { defaultLocale: 'en', locales: ['en', 'de'] };
    const config = `
export default defineConfig({
  i18n: {
    routing: { prefixDefaultLocale: true, redirectToDefaultLocale: false },
    defaultLocale: 'en',
    locales: ['en', 'de'],
  },
});
`;
    writeComponentFile(FRONTEND, 'astro.config.ts', config);
    writeCatalogs(FRONTEND, ['en', 'de']);

    const results = await i18nRule.run(tmpRoot, manifestWith(i18n, [FRONTEND]));
    expect(results).toEqual([]);
  });
});

// ─── Surface 2: Expo supportedLocales ─────────────────────────────────────────

describe('i18n rule — Expo supportedLocales drift', () => {
  it('fires when supportedLocales is missing a user-facing locale', async () => {
    const i18n: I18nConfig = { defaultLocale: 'en', locales: ['en', 'de'] };
    writeComponentFile(MOBILE, 'app.config.ts', appConfig(['en']));
    writeCatalogs(MOBILE, ['en', 'de']);

    const results = await i18nRule.run(tmpRoot, manifestWith(i18n, [MOBILE]));
    const expo = results.filter((r) => r.file === 'app.config.ts');
    expect(expo).toHaveLength(1);
    expect(expo[0]?.message).toContain('supportedLocales');
    expect(expo[0]?.message).toContain('missing declared locale(s): de');
    expect(expo[0]?.resource).toBe('mobile/app');
  });

  it('fires when supportedLocales carries a locale the manifest never declared', async () => {
    const i18n: I18nConfig = { defaultLocale: 'en', locales: ['en'] };
    writeComponentFile(MOBILE, 'app.config.ts', appConfig(['en', 'ja']));
    writeCatalogs(MOBILE, ['en']);

    const results = await i18nRule.run(tmpRoot, manifestWith(i18n, [MOBILE]));
    const expo = results.filter((r) => r.file === 'app.config.ts');
    expect(expo).toHaveLength(1);
    expect(expo[0]?.message).toContain('undeclared locale(s): ja');
  });

  it('fires when a multi-locale project has no expo-localization plugin', async () => {
    const i18n: I18nConfig = { defaultLocale: 'en', locales: ['en', 'de'] };
    writeComponentFile(
      MOBILE,
      'app.config.ts',
      `const config = { plugins: ['expo-router'] };\nexport default config;\n`,
    );
    writeCatalogs(MOBILE, ['en', 'de']);

    const results = await i18nRule.run(tmpRoot, manifestWith(i18n, [MOBILE]));
    const expo = results.filter((r) => r.file === 'app.config.ts');
    expect(expo).toHaveLength(1);
    expect(expo[0]?.message).toContain('declares no locales');
  });
});

// ─── Surface 3: the catalog directory ─────────────────────────────────────────

describe('i18n rule — catalog directory drift', () => {
  it('fires when a declared locale has no catalog file', async () => {
    const i18n: I18nConfig = { defaultLocale: 'en', locales: ['en', 'de'] };
    writeComponentFile(FRONTEND, 'astro.config.ts', astroConfig('en', ['en', 'de']));
    writeCatalogs(FRONTEND, ['en']);

    const results = await i18nRule.run(tmpRoot, manifestWith(i18n, [FRONTEND]));
    const catalogs = results.filter((r) => r.file === 'messages/');
    expect(catalogs).toHaveLength(1);
    expect(catalogs[0]?.message).toContain('missing declared locale(s): de');
  });

  it('fires on an orphan catalog for an undeclared locale', async () => {
    const i18n: I18nConfig = { defaultLocale: 'en', locales: ['en'] };
    writeComponentFile(FRONTEND, 'astro.config.ts', astroConfig('en', ['en']));
    writeCatalogs(FRONTEND, ['en', 'es']);

    const results = await i18nRule.run(tmpRoot, manifestWith(i18n, [FRONTEND]));
    const catalogs = results.filter((r) => r.file === 'messages/');
    expect(catalogs).toHaveLength(1);
    expect(catalogs[0]?.message).toContain('undeclared locale(s): es');
  });

  it('checks the mobile catalog directory too', async () => {
    const i18n: I18nConfig = { defaultLocale: 'en', locales: ['en', 'de'] };
    writeComponentFile(MOBILE, 'app.config.ts', appConfig(['en', 'de']));
    writeCatalogs(MOBILE, ['en']);

    const results = await i18nRule.run(tmpRoot, manifestWith(i18n, [MOBILE]));
    const catalogs = results.filter((r) => r.file === 'messages/');
    expect(catalogs).toHaveLength(1);
    expect(catalogs[0]?.resource).toBe('mobile/app');
  });

  it('fires when a multi-locale project has no catalog directory at all', async () => {
    const i18n: I18nConfig = { defaultLocale: 'en', locales: ['en', 'de'] };
    writeComponentFile(FRONTEND, 'astro.config.ts', astroConfig('en', ['en', 'de']));

    const results = await i18nRule.run(tmpRoot, manifestWith(i18n, [FRONTEND]));
    const catalogs = results.filter((r) => r.file === 'messages/');
    expect(catalogs).toHaveLength(1);
    expect(catalogs[0]?.message).toContain('declares no locales');
  });
});

// ─── The pseudo-locale exemption, per surface ─────────────────────────────────

/**
 * `portfolio/rules/i18n.md` §1's one sanctioned divergence: the mobile surfaces
 * reconcile against the USER-FACING view, everything else against the whole
 * declared list.
 *
 * Every case here is a PAIR, and the pairing is the point. An exemption is a
 * check being switched off, so a suite that only asserted "the exempted case is
 * silent" would be satisfied by a rule that had stopped comparing the surface at
 * all. Each exemption therefore gets its inversion — the state the exemption
 * must still report — and the shared catalog surface additionally gets a
 * positive frontend case, because that call site serves both component types and
 * is the one place this can silently spend a guarantee it does not own.
 */
describe('i18n rule — the pseudo-locale exemption', () => {
  const PSEUDO: I18nConfig = { defaultLocale: 'en', locales: ['en', 'en-XA'] };

  it('keeps the FRONTEND catalog guarantee live on a pseudo-declaring project', async () => {
    // THE positive control for the shared `messages/` call site. A frontend
    // ships the pseudo catalog — it is what makes Paraglide compile the locale
    // at all — so a missing `en-XA.json` here is a real defect and must still be
    // named. If the mobile exemption were ever applied to the block rather than
    // branched on `component.type`, this test goes quiet, and nothing else
    // would report it.
    writeComponentFile(FRONTEND, 'astro.config.ts', astroConfig('en', ['en', 'en-XA']));
    writeCatalogs(FRONTEND, ['en']);

    const results = await i18nRule.run(tmpRoot, manifestWith(PSEUDO, [FRONTEND]));
    const catalogs = results.filter((r) => r.file === 'messages/');
    expect(catalogs).toHaveLength(1);
    expect(catalogs[0]?.message).toContain('missing declared locale(s): en-XA');
    expect(catalogs[0]?.resource).toBe('frontend/main');
  });

  it('keeps the Astro locale list on the FULL declared list', async () => {
    // Surface 1 is not exempted at all: routing carries every declared locale,
    // and `BaseLayout` throws on a route whose locale is absent from it.
    writeComponentFile(FRONTEND, 'astro.config.ts', astroConfig('en', ['en']));
    writeCatalogs(FRONTEND, ['en', 'en-XA']);

    const results = await i18nRule.run(tmpRoot, manifestWith(PSEUDO, [FRONTEND]));
    const astro = results.filter((r) => r.file === 'astro.config.ts');
    expect(astro).toHaveLength(1);
    expect(astro[0]?.message).toContain('missing declared locale(s): en-XA');
  });

  it('does not report a pseudo-locale absent from Expo supportedLocales', async () => {
    // The exemption itself: this absence is the wiring working.
    writeComponentFile(MOBILE, 'app.config.ts', appConfig(['en']));
    writeCatalogs(MOBILE, ['en']);

    const results = await i18nRule.run(tmpRoot, manifestWith(PSEUDO, [MOBILE]));
    expect(results).toEqual([]);
  });

  it('REPORTS a pseudo-locale that reached Expo supportedLocales', async () => {
    // The inversion, and the direction the rule was previously blind in: before
    // the narrowing this tag was genuinely declared, so the undeclared-locale
    // branch could not see it — and this list is what reaches
    // `CFBundleLocalizations` and the store listing.
    writeComponentFile(MOBILE, 'app.config.ts', appConfig(['en', 'en-XA']));
    writeCatalogs(MOBILE, ['en']);

    const results = await i18nRule.run(tmpRoot, manifestWith(PSEUDO, [MOBILE]));
    const expo = results.filter((r) => r.file === 'app.config.ts');
    expect(expo).toHaveLength(1);
    expect(expo[0]?.message).toContain('carries pseudo-locale(s) it must not: en-XA');
    // NOT the undeclared wording — it IS declared, and sending the reader to
    // `.gco.spec.json` to add it would be sending them to fix the wrong file.
    expect(expo[0]?.message).not.toContain('undeclared');
  });

  it('does not report a pseudo catalog missing from a MOBILE component', async () => {
    writeComponentFile(MOBILE, 'app.config.ts', appConfig(['en']));
    writeCatalogs(MOBILE, ['en']);

    const results = await i18nRule.run(tmpRoot, manifestWith(PSEUDO, [MOBILE]));
    expect(results.filter((r) => r.file === 'messages/')).toEqual([]);
  });

  it('REPORTS a pseudo catalog that reached a MOBILE component', async () => {
    // The static imports in `instance.ts` pull every catalog in `messages/`
    // into the production bundle, which is the whole reason mobile ships none.
    writeComponentFile(MOBILE, 'app.config.ts', appConfig(['en']));
    writeCatalogs(MOBILE, ['en', 'en-XA']);

    const results = await i18nRule.run(tmpRoot, manifestWith(PSEUDO, [MOBILE]));
    const catalogs = results.filter((r) => r.file === 'messages/');
    expect(catalogs).toHaveLength(1);
    expect(catalogs[0]?.message).toContain('carries pseudo-locale(s) it must not: en-XA');
  });

  it('still reports a missing MARKET locale on the exempted mobile surfaces', async () => {
    // The exemption narrows by exactly one tag and no more. A `de` missing from
    // `supportedLocales` and from the mobile catalog directory is still two
    // reports on a pseudo-declaring project.
    const i18n: I18nConfig = { defaultLocale: 'en', locales: ['en', 'de', 'en-XA'] };
    writeComponentFile(MOBILE, 'app.config.ts', appConfig(['en']));
    writeCatalogs(MOBILE, ['en']);

    const results = await i18nRule.run(tmpRoot, manifestWith(i18n, [MOBILE]));
    expect(results.map((r) => r.message)).toEqual([
      expect.stringContaining('supportedLocales is missing declared locale(s): de'),
      expect.stringContaining('catalog directory is missing declared locale(s): de'),
    ]);
  });

  it('passes a correctly wired full-stack pseudo-declaring project', async () => {
    // One project, both component types, both views of the same declaration —
    // the state a seeded scaffold is actually in.
    writeComponentFile(FRONTEND, 'astro.config.ts', astroConfig('en', ['en', 'en-XA']));
    writeCatalogs(FRONTEND, ['en', 'en-XA']);
    writeComponentFile(MOBILE, 'app.config.ts', appConfig(['en']));
    writeCatalogs(MOBILE, ['en']);

    const results = await i18nRule.run(tmpRoot, manifestWith(PSEUDO, [FRONTEND, MOBILE]));
    expect(results).toEqual([]);
  });
});

// ─── The declaration itself ───────────────────────────────────────────────────

describe('i18n rule — declaration self-consistency', () => {
  it('fires when defaultLocale is not among locales', async () => {
    const i18n: I18nConfig = { defaultLocale: 'fr', locales: ['en', 'de'] };

    const results = await i18nRule.run(tmpRoot, manifestWith(i18n, []));
    expect(results).toHaveLength(1);
    expect(results[0]?.file).toBe('.gco.spec.json');
    expect(results[0]?.message).toContain('"fr" is not in i18n.locales');
  });

  it('fires on a duplicated locale', async () => {
    const i18n: I18nConfig = { defaultLocale: 'en', locales: ['en', 'de', 'en'] };

    const results = await i18nRule.run(tmpRoot, manifestWith(i18n, []));
    expect(results).toHaveLength(1);
    expect(results[0]?.message).toContain('lists "en" more than once');
  });

  it('fires on an empty locale list', async () => {
    const i18n: I18nConfig = { defaultLocale: 'en', locales: [] };

    const results = await i18nRule.run(tmpRoot, manifestWith(i18n, []));
    expect(results).toHaveLength(1);
    expect(results[0]?.message).toContain('i18n.locales is empty');
  });

  // The one above hands the rule a manifest OBJECT, so it proves the branch
  // works — not that anything can reach it. `readManifest` used to backfill an
  // empty `locales` to `[defaultLocale]`, which made the branch unreachable
  // through the CLI: a user who wrote `"locales": []` got "All checks passed",
  // exit 0. So the path is walked from the file the user actually edits.
  it('fires on an empty locale list read from a real .gco.spec.json', async () => {
    writeSpec({ defaultLocale: 'en', locales: [] });

    const results = await i18nRule.run(tmpRoot, await readManifest(tmpRoot));
    expect(results).toHaveLength(1);
    expect(results[0]?.message).toContain('i18n.locales is empty');
  });

  // A malformed declaration must not bury its own fix under one report per
  // surface, each naming an empty locale set.
  it('reports only the declaration when locales is empty, not every surface', async () => {
    writeComponentFile(FRONTEND, 'astro.config.ts', 'export default {};\n');
    writeSpec({ defaultLocale: 'en', locales: [] }, [FRONTEND]);

    const results = await i18nRule.run(tmpRoot, await readManifest(tmpRoot));
    expect(results).toHaveLength(1);
    expect(results[0]?.file).toBe('.gco.spec.json');
  });
});

// ─── Locale tag well-formedness ───────────────────────────────────────────────

// `create --locale` rejects all of these, but hand-editing `.gco.spec.json` is
// the path `add-a-locale` prescribes and the only one no CLI validation covers.
// Each case is read from a real spec file, because that is the path that was
// unguarded.
describe('i18n rule — declared tags are BCP 47', () => {
  it.each(['English', 'Deutsch', 'en_US', 'e', 'en-US-u-ca-buddhist'])(
    'fires on the malformed tag %j',
    async (tag) => {
      writeSpec({ defaultLocale: tag, locales: [tag] });

      const results = await i18nRule.run(tmpRoot, await readManifest(tmpRoot));
      const malformed = results.filter((r) =>
        r.message.includes('is not a well-formed BCP 47 locale tag'),
      );
      expect(malformed.length).toBeGreaterThan(0);
      expect(malformed[0]?.file).toBe('.gco.spec.json');
    },
  );

  // Every surface is reconciled by exact string equality, so a non-canonical
  // spelling otherwise surfaces as a missing locale AND an orphan catalog,
  // neither of which names the spelling.
  it('fires on a well-formed but non-canonical spelling', async () => {
    writeSpec({ defaultLocale: 'pt-br', locales: ['pt-br'] });

    const results = await i18nRule.run(tmpRoot, await readManifest(tmpRoot));
    const noncanonical = results.filter((r) =>
      r.message.includes('is not canonically spelled'),
    );
    expect(noncanonical.length).toBeGreaterThan(0);
    expect(noncanonical[0]?.message).toContain('"pt-BR"');
  });

  it('accepts the canonical spellings the CLI writes', async () => {
    writeSpec({ defaultLocale: 'pt-BR', locales: ['pt-BR', 'de-CH', 'zh-Hant-TW'] });

    const results = await i18nRule.run(tmpRoot, await readManifest(tmpRoot));
    expect(results).toEqual([]);
  });

  // A non-string entry used to be filtered out of the list entirely, so the
  // manifest read clean AND `gco add` wrote the user's block back without it.
  it('fires on a non-string entry rather than dropping it', async () => {
    fs.writeFileSync(
      path.join(tmpRoot, '.gco.spec.json'),
      JSON.stringify({
        name: 'demo',
        org: 'galanov-and-co',
        domain: 'demo.dev',
        i18n: { defaultLocale: 'en', locales: ['en', 42] },
        components: [],
        databases: [],
      }),
    );

    const results = await i18nRule.run(tmpRoot, await readManifest(tmpRoot));
    const malformed = results.filter((r) =>
      r.message.includes('is not a well-formed BCP 47 locale tag'),
    );
    expect(malformed).toHaveLength(1);
    expect(malformed[0]?.message).toContain('42');
  });
});

// ─── The pseudo-locale bounds ─────────────────────────────────────────────────

/**
 * `portfolio/rules/i18n.md` §1 PERMITS a pseudo-locale in `i18n.locales` and bounds
 * it. This tool is the only validator that reads a HAND-EDITED `.gco.spec.json`,
 * so every case here is written to a real spec file and read back through
 * `readManifest` — the path a user walks, and the one no CLI validation covers.
 * Asserting against a manifest object instead would prove the branch works while
 * saying nothing about whether anything can reach it.
 */
describe('i18n rule — the pseudo-locale bounds, on a hand-edited manifest', () => {
  const pseudoBounded = (results: { message: string }[]): string[] =>
    results.filter((r) => /pseudo-locale/i.test(r.message)).map((r) => r.message);

  it('accepts a well-formed en-XA declaration', async () => {
    writeSpec({ defaultLocale: 'en', locales: ['en', 'en-XA'] });

    const results = await i18nRule.run(tmpRoot, await readManifest(tmpRoot));
    expect(results).toEqual([]);
  });

  // The regression this must never become: a project scaffolded before the plan
  // declares no pseudo-locale, and the tightened bounds ship to it as a
  // published package on its next dependency bump.
  it('leaves a declaration with no pseudo-locale alone', async () => {
    writeSpec({ defaultLocale: 'en', locales: ['en', 'de', 'pt-BR'] });

    const results = await i18nRule.run(tmpRoot, await readManifest(tmpRoot));
    expect(results).toEqual([]);
  });

  it('fires on two pseudo-locales', async () => {
    writeSpec({ defaultLocale: 'en', locales: ['en', 'en-XA', 'de-XA'] });

    const results = await i18nRule.run(tmpRoot, await readManifest(tmpRoot));
    expect(pseudoBounded(results).join('\n')).toContain('at most one');
  });

  // The four tags the old acceptance encoding — `tag.endsWith('-xa')` — missed
  // outright. Each is a pseudo-locale by region range and none is declarable.
  it.each(['ar-XB', 'fr-QM', 'pt-AA', 'es-ZZ'])('fires on the unsanctioned %s', async (tag) => {
    writeSpec({ defaultLocale: 'en', locales: ['en', tag] });

    const results = await i18nRule.run(tmpRoot, await readManifest(tmpRoot));
    expect(pseudoBounded(results).join('\n')).toContain('region subtag');
  });

  it('fires on a non-en default declared alongside a pseudo-locale', async () => {
    writeSpec({ defaultLocale: 'de', locales: ['de', 'en-XA'] });

    const results = await i18nRule.run(tmpRoot, await readManifest(tmpRoot));
    expect(pseudoBounded(results).join('\n')).toContain('i18n.defaultLocale is "de"');
  });

  it('fires on a pseudo-locale as the default locale', async () => {
    writeSpec({ defaultLocale: 'en-XA', locales: ['en-XA', 'en'] });

    const results = await i18nRule.run(tmpRoot, await readManifest(tmpRoot));
    expect(pseudoBounded(results).join('\n')).toContain(
      'i18n.defaultLocale "en-XA" is a pseudo-locale',
    );
  });

  // Ordering, not the default-locale bound, is what keeps `Accept-Language:
  // en-US` off the pseudo-locale — negotiation takes the FIRST language-subtag
  // match in declaration order.
  it('fires on a pseudo-locale listed before the default', async () => {
    writeSpec({ defaultLocale: 'en', locales: ['en-XA', 'en'] });

    const results = await i18nRule.run(tmpRoot, await readManifest(tmpRoot));
    expect(pseudoBounded(results).join('\n')).toContain('before the default locale');
  });
});

// ─── Severity + registration ──────────────────────────────────────────────────

describe('i18n rule — wiring', () => {
  it('is registered in the runner exactly once', () => {
    expect(rules.filter((r) => r.name === 'i18n')).toHaveLength(1);
  });

  // Severity drives the exit code: `formatResults` treats an undefined severity
  // as 'error', and only errors make the CLI exit non-zero. A drift reported as
  // a warning would print and let the push through.
  it('reports drift at error severity so the CLI exits non-zero', async () => {
    const i18n: I18nConfig = { defaultLocale: 'en', locales: ['en', 'de'] };
    writeComponentFile(FRONTEND, 'astro.config.ts', astroConfig('en', ['en']));
    writeCatalogs(FRONTEND, ['en', 'de']);

    const results = await i18nRule.run(tmpRoot, manifestWith(i18n, [FRONTEND]));
    expect(results.length).toBeGreaterThan(0);
    expect(results.every((r) => (r.severity ?? 'error') === 'error')).toBe(true);
  });
});
