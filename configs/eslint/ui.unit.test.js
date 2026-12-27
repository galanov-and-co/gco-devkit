/**
 * Each rule of the website and UI library configurations reports its planted mistake, goes quiet once it is switched
 * off, and leaves the good examples alone, next to a project's own rules.
 */
import { ESLint } from 'eslint';
import assert from 'node:assert/strict';
import path from 'node:path';
import { describe, test } from 'node:test';

import { i18nRestrictedSyntax } from './index.js';
import { createUiLibraryConfig, createWebsiteUiConfig } from './ui.js';

const approvedPackages = ['cally'];
const configs = {
  page: createWebsiteUiConfig({
    uiLibrary: '@packages/ui-library',
    approvedPackages,
    nonUiPackages: ['astro-seo'],
  }),
  library: createUiLibraryConfig({ approvedPackages }),
};

async function lint(config, code, name) {
  const eslint = new ESLint({
    cwd: import.meta.dirname,
    overrideConfigFile: true,
    overrideConfig: config,
  });
  const [result] = await eslint.lintText(code, {
    filePath: path.join(import.meta.dirname, 'src', name),
  });
  return result.messages;
}

const list = (messages) =>
  messages.map(({ ruleId, line, message }) => `${ruleId ?? ''}:${line} ${message}`);

const NATIVE = 'gco-ui/no-native-controls';
const PAGE_IMPORT = 'gco-ui/website-imports';
const LIBRARY_IMPORT = 'gco-ui/library-imports';
const INLINE = 'gco-ui/no-inline-styles';
const GLOBAL = 'gco-ui/no-global-styles';
const script = (code) => `<script lang="ts">\n${code}\n</script>\n`;

/** [mistake, rule, config, file name, code, words of the message] */
const mistakes = [
  [
    'approved package on a page',
    PAGE_IMPORT,
    'page',
    'a.astro',
    "---\nimport 'cally';\n---\n",
    'Use a component from @packages/ui-library',
  ],
  [
    'headless component on a page',
    PAGE_IMPORT,
    'page',
    'a.svelte',
    script("import '@galanov-and-co/headless-components/menu';"),
    'Use a component',
  ],
  [
    'approved package in a page script',
    PAGE_IMPORT,
    'page',
    'a.astro',
    "<script>\nimport 'cally';\n</script>\n",
    'Use a component',
  ],
  [
    'approved package loaded later',
    PAGE_IMPORT,
    'page',
    'a.ts',
    "export const load = () => import('cally');\n",
    'Use a component',
  ],
  [
    'whole UI library',
    PAGE_IMPORT,
    'page',
    'a.ts',
    "export { Button } from '@packages/ui-library';\n",
    'from its own file',
  ],
  [
    'component package that is on no list',
    PAGE_IMPORT,
    'page',
    'a.svelte',
    script("import { Dialog } from 'bits-ui';"),
    'nonUiPackages',
  ],
  [
    'package styles',
    PAGE_IMPORT,
    'page',
    'a.astro',
    "---\nimport 'swiper/css';\n---\n",
    'nonUiPackages',
  ],
  [
    'package on no list in a page script',
    PAGE_IMPORT,
    'page',
    'a.astro',
    "<script>\nimport 'swiper';\n</script>\n",
    'nonUiPackages',
  ],
  [
    'library component by its path',
    PAGE_IMPORT,
    'page',
    'a.astro',
    "---\nimport Button from '../../../packages/ui-library/src/button/Button.astro';\n---\n\n<Button />\n",
    'by its package name',
  ],
  [
    'path that leaves the package in a script',
    PAGE_IMPORT,
    'page',
    'a.ts',
    "import '../../stylelint/website.js';\n",
    'by its package name',
  ],
  [
    'plain style sheet',
    PAGE_IMPORT,
    'page',
    'a.astro',
    "---\nimport './page.css';\n---\n",
    'own <style>',
  ],
  [
    'address of a plain style sheet',
    PAGE_IMPORT,
    'page',
    'a.ts',
    "import font from './font.css?url';\n",
    'own <style>',
  ],
  [
    'package styles in a script',
    PAGE_IMPORT,
    'page',
    'a.ts',
    "import 'swiper/css';\n",
    'nonUiPackages',
  ],
  [
    'package style sheet in a script',
    PAGE_IMPORT,
    'page',
    'a.ts',
    "import 'cookie-banner/dist/index.css?url';\n",
    'nonUiPackages',
  ],
  [
    'plain style sheet by an alias',
    PAGE_IMPORT,
    'page',
    'a.ts',
    "import '@/styles/page.css';\n",
    'own <style>',
  ],
  [
    'index file of the UI library',
    PAGE_IMPORT,
    'page',
    'a.ts',
    "import { Button } from '@packages/ui-library/index.js';\n",
    'from its own file',
  ],
  [
    'library component exported again',
    PAGE_IMPORT,
    'page',
    'a.ts',
    "export { default as Button } from '@packages/ui-library/button';\n",
    'where it is used',
  ],
  [
    'is:inline',
    GLOBAL,
    'page',
    'a.astro',
    '<style is:inline>\n  button {\n    display: none;\n  }\n</style>\n',
    'Remove is:inline',
  ],
  [
    'style as text',
    INLINE,
    'page',
    'a.astro',
    '<p style="color: red">Hi</p>\n',
    'custom properties',
  ],
  [
    'style as an object',
    INLINE,
    'page',
    'a.astro',
    "<p style={{ color: 'red' }}>Hi</p>\n",
    'custom properties',
  ],
  [
    'style as a template',
    INLINE,
    'page',
    'a.astro',
    '<p style={`--row: ${1}; color: red`}>Hi</p>\n',
    'custom properties',
  ],
  [
    'style behind a condition',
    INLINE,
    'page',
    'a.svelte',
    '<p style={1 ? "color: red" : undefined}>Hi</p>\n',
    'custom properties',
  ],
  [
    'style text in Svelte',
    INLINE,
    'page',
    'a.svelte',
    '<p style="--row: {1}; color: red">Hi</p>\n',
    'custom properties',
  ],
  [
    'style: in Svelte',
    INLINE,
    'page',
    'a.svelte',
    '<p style:color="red">Hi</p>\n',
    'custom properties',
  ],
  [
    'style in the library',
    INLINE,
    'library',
    'a.astro',
    '<p style="color: red">Hi</p>\n',
    'custom properties',
  ],
  [
    'button in Astro',
    NATIVE,
    'page',
    'a.astro',
    '<button type="button">Save</button>\n',
    'Use the button component',
  ],
  [
    'field in Svelte',
    NATIVE,
    'page',
    'a.svelte',
    '<input type="email" />\n',
    'Use the field component',
  ],
  ['select', NATIVE, 'page', 'a.svelte', '<select><option>1</option></select>\n', 'field'],
  ['textarea', NATIVE, 'page', 'a.astro', '<textarea></textarea>\n', 'field'],
  ['dialog', NATIVE, 'page', 'a.astro', '<dialog>Hi</dialog>\n', 'Use the dialog component'],
  [
    'is:global',
    'gco-ui/no-global-styles',
    'page',
    'a.astro',
    '<style is:global></style>\n',
    'Remove is:global',
  ],
  [
    'picture without a text on a page',
    'astro/jsx-a11y/alt-text',
    'page',
    'a.astro',
    '<img src="a.png" />\n',
  ],
  [
    'link that leads nowhere',
    'astro/jsx-a11y/anchor-is-valid',
    'page',
    'a.astro',
    '<a href="#">Languages</a>\n',
  ],
  [
    'picture without a text in the library',
    'astro/jsx-a11y/alt-text',
    'library',
    'a.astro',
    '<img src="a.png" />\n',
  ],
  [
    'file of the project',
    LIBRARY_IMPORT,
    'library',
    'a.astro',
    "---\nimport '../../website/copy';\n---\n",
    'Pass in what the component needs',
  ],
  [
    'project alias',
    LIBRARY_IMPORT,
    'library',
    'a.ts',
    "import '@/lib/session';\n",
    'Pass in what the component needs',
  ],
  [
    'package that is not approved',
    LIBRARY_IMPORT,
    'library',
    'a.svelte',
    script("import 'bits-ui';"),
    'approvedPackages',
  ],
  [
    'exception in Astro without a reason',
    '@eslint-community/eslint-comments/require-description',
    'page',
    'a.astro',
    `{/* eslint-disable-next-line ${NATIVE} */}\n<button>Save</button>\n`,
  ],
  [
    'exception in Svelte without a reason',
    'gco-ui/describe-markup-exceptions',
    'page',
    'a.svelte',
    `<!-- eslint-disable-next-line ${NATIVE} -->\n<button>Save</button>\n`,
    'Give the reason',
  ],
  [
    'box that only a mouse can click, page',
    'svelte/valid-compile',
    'page',
    'a.svelte',
    '<div role="button" tabindex="0" onclick={() => {}}>Hi</div>\n',
    'a11y_click_events_have_key_events',
  ],
  [
    'box that only a mouse can click, library',
    'svelte/valid-compile',
    'library',
    'a.svelte',
    '<div role="button" tabindex="0" onclick={() => {}}>Hi</div>\n',
    'a11y_click_events_have_key_events',
  ],
];

describe('planted mistakes', () => {
  for (const [name, rule, config, file, code, words = ''] of mistakes) {
    test(name, async () => {
      const messages = await lint(configs[config], code, file);
      assert.deepEqual(
        messages.map((m) => m.ruleId),
        [rule],
        list(messages).join('\n'),
      );
      assert.ok(messages[0].message.includes(words), messages[0].message);

      const without = [...configs[config], { files: ['**/*'], rules: { [rule]: 'off' } }];
      assert.deepEqual(list(await lint(without, code, file)), []);
    });
  }

  for (const [file, code] of [
    ['a.astro', `{/* eslint-disable-next-line ${NATIVE} -- old */}\n<p>Hi</p>\n`],
    ['a.svelte', `<!-- eslint-disable-next-line ${NATIVE} -- old -->\n<p>Hi</p>\n`],
  ]) {
    test(`exception no longer needed in ${file}`, async () => {
      const messages = await lint(configs.page, code, file);
      assert.equal(messages.length, 1, list(messages).join('\n'));
      assert.match(messages[0].message, /unused/i);
    });
  }
});

describe('good files', () => {
  for (const [name, config, file, code] of [
    [
      'Astro page',
      'page',
      'a.astro',
      `---\nimport Button from '@packages/ui-library/button';\nimport '@packages/ui-library/styles.css';\nimport { SEO } from 'astro-seo';\nimport 'astro:assets';\nimport 'node:path';\nimport 'virtual:own';\nimport '#pkg';\nimport styles from './page.module.css';\nimport font from '@packages/ui-library/font.css?url';\nimport { env } from 'cloudflare:workers';\nimport type { Post } from 'some-cms';\nimport { t } from '@/lib/i18n';\n---\n\n<style is:inline>@layer reset, tokens, vendor, components, pages;</style>\n<SEO class={styles.a} />\n<p style="--row: 1" /><p style={{ '--row': 1 }} /><p style={\`--row: \${t('a')}\`} /><p style={t('a')} />\n<form>\n  <input type="hidden" name="id" value="1" />\n  <Button>{t('save')}</Button>\n  {/* eslint-disable-next-line ${NATIVE} -- the payment provider replaces it */}\n  <button type="button">Pay</button>\n</form>\n<pre tabindex="0" role="region" aria-label="Code">x</pre>\n<a data-next hidden></a>\n<a role="link" aria-disabled="true">Next</a>\n<style></style>\n`,
    ],
    [
      'script',
      'page',
      'a.ts',
      "import 'nanostores';\nimport 'astro-seo/index.css';\nimport font from '@packages/ui-library/font.css?url';\nimport type { Button } from '@packages/ui-library';\nimport './b';\nexport type { Props } from '@packages/ui-library/button';\n",
    ],
    [
      'Svelte page',
      'page',
      'a.svelte',
      `${script("import Menu from '@packages/ui-library/menu';\nlet n: number = $state(1);")}\n<Menu label={n} />\n<p style:--row={n}></p>\n<p style="--row: {n}"></p>\n<p style={\`--row: \${n}\`}></p>\n<input type="hidden" value={n} />\n<!-- eslint-disable-next-line ${NATIVE} -- the payment provider replaces it -->\n<button>Pay</button>\n`,
    ],
    [
      'Astro component',
      'library',
      'button/Button.astro',
      "---\nimport { getImage } from 'astro:assets';\nimport 'cally';\nimport '@galanov-and-co/headless-components/menu';\nimport styles from './button.module.css';\nimport '../styles/base.css';\n---\n\n<button autofocus class={styles.button}><slot /></button>\n",
    ],
    [
      'Svelte component',
      'library',
      'button/Button.svelte',
      `${script("import { onMount } from 'svelte';\nonMount(() => {});")}\n<!-- svelte-ignore a11y_autofocus -- the search box is the page -->\n<input autofocus />\n`,
    ],
    ['story', 'library', 'button/button.stories.ts', "import '@storybook/svelte-vite';\n"],
  ]) {
    test(name, async () => {
      assert.deepEqual(list(await lint(configs[config], code, file)), []);
    });
  }
});

test("a project's own restricted syntax keeps working beside it", async () => {
  const own = {
    files: ['**/*.ts'],
    rules: { 'no-restricted-syntax': ['error', ...i18nRestrictedSyntax] },
  };
  const messages = await lint(
    [own, ...configs.page],
    "import 'cally';\n'a'.localeCompare('b');\n",
    'a.ts',
  );
  assert.deepEqual(
    messages.map((m) => m.ruleId),
    [PAGE_IMPORT, 'no-restricted-syntax'],
  );
});

test('the name of the UI library is required', () => {
  assert.throws(() => createWebsiteUiConfig({}), /uiLibrary/);
});
