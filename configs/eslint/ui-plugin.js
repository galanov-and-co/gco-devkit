/** The rules behind `ui.js`. They have names of their own, so a project's restricted imports and syntax stay intact. */
import { existsSync, readFileSync } from 'node:fs';
import path from 'node:path';

const HEADLESS = '@galanov-and-co/headless-components';

/** @param {string} source @param {string[]} packages */
const isFrom = (source, packages) =>
  packages.some((name) => source === name || source.startsWith(`${name}/`));

/** Calls `check` with every imported or re-exported path, dynamic imports included. */
function onImport(check) {
  const visit = (node) => {
    if (typeof node.source?.value === 'string') check(node.source, node.source.value);
  };
  return {
    ImportDeclaration: visit,
    ExportNamedDeclaration: visit,
    ExportAllDeclaration: visit,
    ImportExpression: visit,
  };
}

/** The folder of the package a file belongs to. */
function packageRoot(file) {
  let folder = path.dirname(file);
  while (!existsSync(path.join(folder, 'package.json'))) {
    const parent = path.dirname(folder);
    if (parent === folder) return undefined;
    folder = parent;
  }
  return folder;
}

const strings = { type: 'array', items: { type: 'string' } };

const websiteImports = {
  meta: {
    type: 'problem',
    schema: [
      {
        type: 'object',
        properties: { uiLibrary: { type: 'string' }, approvedPackages: strings },
        required: ['uiLibrary', 'approvedPackages'],
        additionalProperties: false,
      },
    ],
    messages: {
      index: 'Import the component from its own file, such as {{uiLibrary}}/<component>.',
      package:
        'Use a component from {{uiLibrary}} instead of "{{source}}", and add it there first if it is missing.',
    },
  },
  create(context) {
    const { uiLibrary, approvedPackages } = context.options[0];
    return onImport((node, source) => {
      if (source === uiLibrary || source === `${uiLibrary}/index`) {
        context.report({ node, messageId: 'index', data: { uiLibrary } });
      } else if (isFrom(source, [HEADLESS, ...approvedPackages])) {
        context.report({ node, messageId: 'package', data: { uiLibrary, source } });
      }
    });
  },
};

const libraryImports = {
  meta: {
    type: 'problem',
    schema: [
      {
        type: 'object',
        properties: { approvedPackages: strings },
        required: ['approvedPackages'],
        additionalProperties: false,
      },
    ],
    messages: {
      outside:
        'Pass in what the component needs instead of importing "{{source}}": a UI library knows nothing of the project around it.',
      package:
        'Build this without "{{source}}", or get the package approved and add it to `approvedPackages`.',
    },
  },
  create(context) {
    const file = context.physicalFilename;
    const allowed = ['astro', 'svelte', HEADLESS, ...context.options[0].approvedPackages];
    return onImport((node, source) => {
      if (/^\.{1,2}(\/|$)/.test(source)) {
        const root = packageRoot(file);
        const target = path.resolve(path.dirname(file), source);
        if (root && target !== root && !target.startsWith(root + path.sep)) {
          context.report({ node, messageId: 'outside', data: { source } });
        }
      } else if (/^[/@~]\//.test(source)) {
        context.report({ node, messageId: 'outside', data: { source } });
      } else if (!source.startsWith('astro:') && !isFrom(source, allowed)) {
        context.report({ node, messageId: 'package', data: { source } });
      }
    });
  },
};

const NATIVE_CONTROLS = {
  button: 'button',
  input: 'field',
  select: 'field',
  textarea: 'field',
  dialog: 'dialog',
};

const noNativeControls = {
  meta: {
    type: 'problem',
    schema: [
      {
        type: 'object',
        properties: { uiLibrary: { type: 'string' } },
        required: ['uiLibrary'],
        additionalProperties: false,
      },
    ],
    messages: {
      native:
        'Use the {{control}} component from {{uiLibrary}} instead of <{{element}}>, and add it there first if it is missing.',
    },
  },
  create(context) {
    const { uiLibrary } = context.options[0];
    const check = (node, element, hidden) => {
      // A hidden input is form data, not a field.
      if (!Object.hasOwn(NATIVE_CONTROLS, element) || (element === 'input' && hidden)) return;
      const data = { element, control: NATIVE_CONTROLS[element], uiLibrary };
      context.report({ node, messageId: 'native', data });
    };
    return {
      JSXOpeningElement(node) {
        const hidden = node.attributes.some(
          ({ name, value }) => name?.name === 'type' && value?.value === 'hidden',
        );
        check(node, node.name.name, hidden);
      },
      "SvelteElement[kind='html']"(node) {
        const hidden = node.startTag.attributes.some(
          ({ key, value }) => key?.name === 'type' && value?.[0]?.value === 'hidden',
        );
        check(node.startTag, node.name.name, hidden);
      },
    };
  },
};

const noGlobalStyles = {
  meta: {
    type: 'problem',
    schema: [],
    messages: {
      global: 'Remove is:global and change the component in the UI library instead.',
    },
  },
  create(context) {
    return {
      "JSXAttribute[name.namespace.name='is'][name.name.name='global']"(node) {
        context.report({ node, messageId: 'global' });
      },
    };
  },
};

/** Svelte markup takes exceptions as HTML comments, which `require-description` does not read. */
const describeMarkupExceptions = {
  meta: {
    type: 'suggestion',
    schema: [],
    messages: { reason: 'Give the reason for this exception after " -- ".' },
  },
  create(context) {
    return {
      SvelteHTMLComment(node) {
        if (/^\s*eslint-disable(?!.*\s--\s+\S)/s.test(node.value)) {
          context.report({ node, messageId: 'reason' });
        }
      },
    };
  },
};

const { version } = JSON.parse(readFileSync(new URL('package.json', import.meta.url), 'utf8'));

export const uiPlugin = {
  meta: { name: '@galanov-and-co/config-eslint/ui', version },
  rules: {
    'website-imports': websiteImports,
    'library-imports': libraryImports,
    'no-native-controls': noNativeControls,
    'no-global-styles': noGlobalStyles,
    'describe-markup-exceptions': describeMarkupExceptions,
  },
};
