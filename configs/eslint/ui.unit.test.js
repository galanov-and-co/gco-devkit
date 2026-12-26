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
  page: createWebsiteUiConfig({ uiLibrary: '@packages/ui-library', approvedPackages }),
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
      `---\nimport Button from '@packages/ui-library/button';\nimport { t } from '@/lib/i18n';\n---\n\n<form>\n  <input type="hidden" name="id" value="1" />\n  <Button>{t('save')}</Button>\n  {/* eslint-disable-next-line ${NATIVE} -- the payment provider replaces it */}\n  <button type="button">Pay</button>\n</form>\n<pre tabindex="0" role="region" aria-label="Code">x</pre>\n<a data-next hidden></a>\n<a role="link" aria-disabled="true">Next</a>\n<style></style>\n`,
    ],
    [
      'Svelte page',
      'page',
      'a.svelte',
      `${script("import Menu from '@packages/ui-library/menu';\nlet n: number = $state(1);")}\n<Menu label={n} />\n<input type="hidden" value={n} />\n<!-- eslint-disable-next-line ${NATIVE} -- the payment provider replaces it -->\n<button>Pay</button>\n`,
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
      script("import { onMount } from 'svelte';\nonMount(() => {});"),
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
