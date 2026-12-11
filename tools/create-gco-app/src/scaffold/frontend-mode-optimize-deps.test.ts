/**
 * Where the website template declares vite's `ssr.optimizeDeps` (gco-devkit#552).
 *
 * The SSR-environment include lives in the SSR Workers mode fragment and
 * nowhere else:
 *
 *  - In the shared `astro.config.ts` it reaches static mode too, where, from
 *    Astro 7.3.3 alongside `@astrojs/svelte`, `astro dev` answers every page
 *    with 500. Only the run rows (`run-frontend-modes`, the e2e smoke) run
 *    `astro dev`, and CI runs no acceptance tier, so this file is the PR gate.
 *  - In `modes/ssr-workers.ts` it pre-bundles what the workerd dev server
 *    would otherwise discover mid-request; that file says which and why.
 *  - `modes/static.ts` declares no `ssr` key at all.
 *
 * The rendered sources are read as TypeScript syntax trees, not grepped: the
 * comments around these blocks name `ssr.optimizeDeps` themselves. A key the
 * walker cannot read (shorthand `{ ssr }`, a key computed from an expression)
 * fails the test instead of passing it; `['ssr']` is read as `ssr`. `astro.config.ts` renders
 * differently for one and for two websites, so it is read in both shapes.
 */

import { readdirSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import ts from 'typescript';
import { describe, expect, it } from 'vitest';
import { renderTemplate } from '../engine/template.js';
import { fixtureContext } from '../engine/template-fixture.js';

const WEBSITE_TEMPLATE_DIR = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  '../../templates/components/website',
);

const soleWebsite = {
  ...fixtureContext,
  componentName: 'main',
  componentPath: 'website/main',
  components: [{ name: 'main', type: 'website' as const, path: 'website/main' }],
  hasComponentType: { website: true },
};

const twoWebsites = {
  ...soleWebsite,
  components: [
    { name: 'main', type: 'website' as const, path: 'website/main' },
    { name: 'admin', type: 'website' as const, path: 'website/admin' },
  ],
};

const SHAPES = [
  ['one website', soleWebsite],
  ['two websites', twoWebsites],
] as const;

async function render(relative: string, context = soleWebsite): Promise<ts.SourceFile> {
  const source = await renderTemplate(path.join(WEBSITE_TEMPLATE_DIR, relative), context);
  return ts.createSourceFile(relative, source, ts.ScriptTarget.Latest, true, ts.ScriptKind.TS);
}

function propertyName(node: ts.PropertyAssignment): string | undefined {
  if (ts.isIdentifier(node.name) || ts.isStringLiteral(node.name)) return node.name.text;
  if (ts.isComputedPropertyName(node.name) && ts.isStringLiteralLike(node.name.expression)) {
    return node.name.expression.text;
  }
  return undefined;
}

/** Every `name: { … }` property assignment in the file, at any depth. */
function objectProperties(file: ts.SourceFile, name: string): ts.ObjectLiteralExpression[] {
  const found: ts.ObjectLiteralExpression[] = [];
  const visit = (node: ts.Node): void => {
    expect(
      ts.isShorthandPropertyAssignment(node) && node.name.text === name,
      `${file.fileName}: shorthand \`{ ${name} }\` hides its value from this test; write \`${name}: { … }\``,
    ).toBe(false);
    // `['ssr']` is read as `ssr` (`propertyName`); a key computed from an
    // expression could be `ssr` and cannot be read, so it fails.
    expect(
      ts.isPropertyAssignment(node) &&
        ts.isComputedPropertyName(node.name) &&
        !ts.isStringLiteralLike(node.name.expression),
      `${file.fileName}: computed key \`${ts.isPropertyAssignment(node) ? node.name.getText() : ''}\` hides its name from this test`,
    ).toBe(false);
    if (ts.isPropertyAssignment(node) && propertyName(node) === name) {
      expect(
        ts.isObjectLiteralExpression(node.initializer),
        `${file.fileName}: \`${name}\` is not an object literal`,
      ).toBe(true);
      found.push(node.initializer as ts.ObjectLiteralExpression);
    }
    ts.forEachChild(node, visit);
  };
  visit(file);
  return found;
}

function member(object: ts.ObjectLiteralExpression, name: string): ts.Expression | undefined {
  const property = object.properties.find(
    (p): p is ts.PropertyAssignment => ts.isPropertyAssignment(p) && propertyName(p) === name,
  );
  return property?.initializer;
}

/** The string elements of `ssr.optimizeDeps.<key>` (`include` unless named), one list per `ssr` block. */
function ssrOptimizeDeps(file: ts.SourceFile, key: 'include' | 'exclude' = 'include'): (string[] | undefined)[] {
  return objectProperties(file, 'ssr').map((ssr) => {
    const optimizeDeps = member(ssr, 'optimizeDeps');
    if (optimizeDeps === undefined) return undefined;
    expect(ts.isObjectLiteralExpression(optimizeDeps)).toBe(true);
    const list = member(optimizeDeps as ts.ObjectLiteralExpression, key);
    expect(list !== undefined && ts.isArrayLiteralExpression(list)).toBe(true);
    return (list as ts.ArrayLiteralExpression).elements.map((element) =>
      ts.isStringLiteral(element) ? element.text : element.getText(),
    );
  });
}

describe('website template: ssr.optimizeDeps lives in the SSR Workers fragment only [gco-devkit#552]', () => {
  it.each(SHAPES)('astro.config.ts (%s) declares no ssr.optimizeDeps, and still declares the client include', async (_shape, context) => {
    const config = await render('astro.config.ts.eta', context);
    expect(ssrOptimizeDeps(config)).toEqual(ssrOptimizeDeps(config).map(() => undefined));
    // Positive control: the walker finds an `optimizeDeps` block in this file.
    expect(objectProperties(config, 'optimizeDeps').map((o) => member(o, 'include')?.getText())).toEqual([
      "['astro-seo', '@galanov-and-co/i18n/picker', '@galanov-and-co/i18n/routing']",
    ]);
  });

  it('modes/ssr-workers.ts pre-bundles astro-seo and the i18n entry points the server code imports, and not resvg', async () => {
    const fragment = await render('src/config/modes/ssr-workers.ts');
    expect(ssrOptimizeDeps(fragment)).toEqual([
      [
        'astro-seo',
        '@galanov-and-co/i18n',
        '@galanov-and-co/i18n/picker',
        '@galanov-and-co/i18n/registry',
        '@galanov-and-co/i18n/routing',
        '@galanov-and-co/i18n/workers',
      ],
    ]);
    // The OG endpoint's native binding loads in Node at build only; pre-bundled for workerd it fails (gco-devkit#1858).
    expect(ssrOptimizeDeps(fragment, 'exclude')).toEqual([['@resvg/resvg-js']]);
  });

  it('the include names every @galanov-and-co/i18n entry point the sources SSR mode keeps import, and no other', async () => {
    // SSR mode leaves out each `static.ts` that sits beside an `ssr-workers.ts`: the mode switch re-exports one of the
    // pair (`modes/`, `server-t/`, `og/endpoints/`). Tests are not served. The walk errs toward red: it also demands
    // an entry point that only a static-only file outside such a pair imports (`src/locale-router.ts`, harmless
    // while `src/middleware.ts` imports the same one), one imported for its types alone, and one imported in the
    // client `<script>` of an `.astro` file.
    const src = path.join(WEBSITE_TEMPLATE_DIR, 'src');
    // `src/scripts/` holds client modules: only an `.astro` file's `<script>` loads them, never the server script, and
    // the client include's test below walks them.
    const kept = readdirSync(src, { recursive: true, encoding: 'utf-8', withFileTypes: true }).filter(
      (entry) =>
        entry.isFile() &&
        path.relative(src, entry.parentPath).split(path.sep)[0] !== 'scripts' &&
        !/\.test\.tsx?(\.eta)?$/.test(entry.name) &&
        !(entry.name === 'static.ts' && readdirSync(entry.parentPath).includes('ssr-workers.ts')),
    );
    const sources = kept.map((entry) => readFileSync(path.join(entry.parentPath, entry.name), 'utf-8'));
    const imported = new Set(
      sources.flatMap((source) =>
        [...source.matchAll(/\b(?:from|import)\s*\(?\s*'(@galanov-and-co\/i18n(?:\/[\w-]+)*)'/g)].map((match) => match[1] ?? ''),
      ),
    );
    expect(kept.some((entry) => entry.name === 'ssr-workers.ts'), 'the walk found no SSR variant').toBe(true);
    // `src/i18n/catalog.ts` is `gco-i18n sync`'s, never a template: it re-exports `catalogFor` from `/workers`, so the
    // source that imports it stands for that entry point. No source takes a value from it directly (`import type` is
    // erased).
    expect(sources.filter((source) => /\bfrom '(?:\.\.?\/)+catalog\.ts'/.test(source))).toHaveLength(1);
    expect(sources.filter((source) => /^import \{[^}]*\} from '@galanov-and-co\/i18n\/workers'/m.test(source))).toEqual([]);
    imported.add('@galanov-and-co/i18n/workers');
    // `@galanov-and-co/i18n/build` is the mode fragment's own import, for the plugin that records the server script's
    // inputs: Astro's config runs it in Node during the build, and workerd never loads it, so the include leaves it out.
    const buildEntry = '@galanov-and-co/i18n/build';
    expect(
      kept
        .filter((_entry, index) => sources[index]?.includes(`'${buildEntry}'`))
        .map((entry) => path.relative(src, path.join(entry.parentPath, entry.name))),
    ).toEqual(['config/modes/ssr-workers.ts']);
    imported.delete(buildEntry);
    const [include = []] = ssrOptimizeDeps(await render('src/config/modes/ssr-workers.ts'));
    expect(include.filter((name) => name.startsWith('@galanov-and-co/i18n')).sort()).toEqual([...imported].sort());
  });

  it('the client include names every package a client <script> of an .astro file imports', async () => {
    // Astro before 7.3 leaves `.astro` files out of the client environment's dependency scan, so a package only such
    // a script imports is discovered on the first visit to its page (measured on 7.2.8, which the template's `^7.0.0`
    // admits; 7.3.5 scans the script). The walk reads each script's own imports, not what a local module it imports
    // goes on to import, and errs toward red: a type-only import counts. A script that imports a local module (a
    // relative path) is read together with that module, one level deep, as the template's scripts import their
    // packages there.
    const src = path.join(WEBSITE_TEMPLATE_DIR, 'src');
    const specifiers = (code: string): string[] =>
      [...code.matchAll(/\b(?:from|import)\s*\(?\s*['"]([^'"]+)['"]/g)].map((match) => match[1] ?? '');
    const scripts = readdirSync(src, { recursive: true, encoding: 'utf-8', withFileTypes: true })
      .filter((entry) => entry.isFile() && /\.astro(\.eta)?$/.test(entry.name))
      .flatMap((entry) =>
        [...readFileSync(path.join(entry.parentPath, entry.name), 'utf-8').matchAll(/<script(?![^>]*\bis:inline\b)[^>]*>([\s\S]*?)<\/script>/g)].flatMap((match) => {
          const script = match[1] ?? '';
          const local = specifiers(script)
            .filter((name) => name.startsWith('.'))
            .map((name) => readFileSync(path.resolve(entry.parentPath, name), 'utf-8'));
          return [script, ...local];
        }),
      );
    expect(scripts, 'the walk found no client script').not.toEqual([]);
    const imported = scripts
      .flatMap(specifiers)
      .filter((name) => !/^(?:[./]|@\/|astro:)/.test(name));
    expect(imported, 'the walk found no package import').not.toEqual([]);
    for (const [, context] of SHAPES) {
      const [client] = objectProperties(await render('astro.config.ts.eta', context), 'optimizeDeps');
      const include = client === undefined ? undefined : member(client, 'include');
      expect(include !== undefined && ts.isArrayLiteralExpression(include)).toBe(true);
      const named = (include as ts.ArrayLiteralExpression).elements.map((element) => (ts.isStringLiteral(element) ? element.text : element.getText()));
      expect(imported.filter((name) => !named.includes(name))).toEqual([]);
    }
  });

  it('modes/static.ts declares no ssr key', async () => {
    const fragment = await render('src/config/modes/static.ts');
    expect(objectProperties(fragment, 'ssr')).toEqual([]);
    // Positive control: the walker finds the fragment's `vite` block.
    expect(objectProperties(fragment, 'vite')).toHaveLength(1);
  });
});
