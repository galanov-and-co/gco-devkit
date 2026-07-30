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

  it('passes a single-locale project whose surfaces are not yet wired', async () => {
    // The scaffold's own starting state: the machinery emits these configs, and
    // flagging their absence would fail every fresh scaffold.
    const i18n: I18nConfig = { defaultLocale: 'en', locales: ['en'] };
    writeComponentFile(FRONTEND, 'astro.config.ts', 'export default {};\n');

    const results = await i18nRule.run(tmpRoot, manifestWith(i18n, [FRONTEND]));
    expect(results).toEqual([]);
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
      'astro.config.ts i18n declares no locales, but .gco.spec.json declares de',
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
  it('fires when supportedLocales is missing a declared locale', async () => {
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

  it('fires when supportedLocales carries an undeclared locale', async () => {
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
