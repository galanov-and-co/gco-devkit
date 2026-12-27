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
    if (typeof node.source?.value === 'string') check(node.source, node.source.value, node);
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

/** Whether `source`, imported by `file`, is a path to something outside the package of `file`. */
function leavesPackage(file, source) {
  if (!/^\.{1,2}(\/|$)/.test(source)) return false;
  const root = packageRoot(file);
  const target = path.resolve(path.dirname(file), source);
  return root !== undefined && target !== root && !target.startsWith(root + path.sep);
}

const strings = { type: 'array', items: { type: 'string' } };

/** What pages may import besides packages: files of the project, by path or alias, and what the framework offers. */
const NOT_A_PACKAGE = /^([./#$]|[@~]\/|(astro|cloudflare|node|virtual):)/;

const PLAIN_STYLES = /(?<!\.module)\.css(\?|$)/;
/** The style sheet of a package, which may leave out the ending: `swiper/css`, `open-props/style`. */
const PACKAGE_STYLES = /\.css(\?|$)|\/(css|styles?)(\/|$)/;

const websiteImports = {
  meta: {
    type: 'problem',
    schema: [
      {
        type: 'object',
        properties: {
          uiLibrary: { type: 'string' },
          approvedPackages: strings,
          nonUiPackages: strings,
        },
        required: ['uiLibrary', 'approvedPackages', 'nonUiPackages'],
        additionalProperties: false,
      },
    ],
    messages: {
      index: 'Import the component from its own file, such as {{uiLibrary}}/<component>.',
      exported: 'Import "{{source}}" where it is used instead of exporting it from this file.',
      outside:
        'Import this by its package name, such as {{uiLibrary}}/<component>, instead of a path that leaves this package.',
      styles:
        'Put a page\'s styles in its own <style> or a .module.css file instead of "{{source}}".',
      package:
        'Use a component from {{uiLibrary}} instead of "{{source}}", and add it there first if it is missing.',
      unlisted:
        'Use a component from {{uiLibrary}} instead of "{{source}}", or add the package to `nonUiPackages` in the ESLint configuration if it is not for UI, such as translations or search tags.',
    },
  },
  create(context) {
    const { uiLibrary, approvedPackages, nonUiPackages } = context.options[0];
    const file = context.physicalFilename;
    const inMarkup = /\.(astro|svelte)$/.test(file);
    const listed = ['astro', 'svelte', ...nonUiPackages];
    /** @returns {string | undefined} the message to report */
    const problem = (source, node) => {
      // Types load nothing.
      if (node.importKind === 'type' || node.exportKind === 'type') return undefined;
      if (isFrom(source, [uiLibrary])) {
        if (/^(\/(index(\.\w+)?)?)?$/.test(source.slice(uiLibrary.length))) return 'index';
        return node.type.startsWith('Export') ? 'exported' : undefined;
      }
      if (isFrom(source, [HEADLESS, ...approvedPackages])) return 'package';
      if (leavesPackage(file, source)) return 'outside';
      if (NOT_A_PACKAGE.test(source)) {
        return PLAIN_STYLES.test(source) ? 'styles' : undefined;
      }
      const reported = inMarkup || PACKAGE_STYLES.test(source);
      return reported && !isFrom(source, listed) ? 'unlisted' : undefined;
    };
    return onImport((node, source, statement) => {
      const messageId = problem(source, statement);
      if (messageId) context.report({ node, messageId, data: { uiLibrary, source } });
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
        if (leavesPackage(file, source)) {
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

/** `@layer reset, tokens;`: the order of the layers, which a layout writes inline, first in `<head>`. */
const LAYER_ORDER = /^<style[^>]*>\s*@layer [\w\s,.-]+;\s*<\/style>$/;

const noGlobalStyles = {
  meta: {
    type: 'problem',
    schema: [],
    messages: {
      global: 'Remove is:global and change the component in the UI library instead.',
      inline:
        'Remove is:inline, which applies these styles to the whole page: only the order of the layers is written inline.',
    },
  },
  create(context) {
    return {
      "JSXAttribute[name.namespace.name='is'][name.name.name='global']"(node) {
        context.report({ node, messageId: 'global' });
      },
      "JSXOpeningElement[name.name='style'] > JSXAttribute[name.namespace.name='is'][name.name.name='inline']"(
        node,
      ) {
        if (!LAYER_ORDER.test(context.sourceCode.getText(node.parent.parent))) {
          context.report({ node, messageId: 'inline' });
        }
      },
    };
  },
};

/** The parts of a `style` value whose text is known. An unknown part of a text reads as `0`. */
function* knownStyles(node) {
  if (!node) return;
  switch (node.type) {
    case 'Literal':
      yield { node, text: String(node.value) };
      break;
    case 'TemplateLiteral':
      yield { node, text: node.quasis.map(({ value }) => value.cooked).join('0') };
      break;
    case 'ConditionalExpression':
      yield* knownStyles(node.consequent);
      yield* knownStyles(node.alternate);
      break;
    case 'LogicalExpression':
      yield* knownStyles(node.left);
      yield* knownStyles(node.right);
      break;
    case 'ObjectExpression':
      for (const { computed, key } of node.properties) {
        if (key && !computed) yield { node: key, text: `${key.name ?? key.value}:` };
      }
  }
}

const noInlineStyles = {
  meta: {
    type: 'problem',
    schema: [],
    messages: {
      style:
        'Move "{{property}}" into the CSS: a style attribute only sets custom properties, such as --progress.',
    },
  },
  create(context) {
    const check = ({ node, text }) => {
      for (const [, property] of text.matchAll(/(?:^|;)\s*([\w-]+)\s*:/g)) {
        if (!property.startsWith('--')) {
          context.report({ node, messageId: 'style', data: { property } });
        }
      }
    };
    const checkAll = (value) => {
      for (const known of knownStyles(value)) check(known);
    };
    return {
      "JSXAttribute[name.name='style']"({ value }) {
        checkAll(value?.type === 'JSXExpressionContainer' ? value.expression : value);
      },
      "SvelteAttribute[key.name='style']"(node) {
        if (node.value.length === 1 && node.value[0].type === 'SvelteMustacheTag') {
          checkAll(node.value[0].expression);
        } else {
          check({ node, text: node.value.map((part) => part.value ?? '0').join('') });
        }
      },
      SvelteStyleDirective(node) {
        check({ node, text: `${context.sourceCode.getText(node.key.name)}:` });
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
    'no-inline-styles': noInlineStyles,
    'describe-markup-exceptions': describeMarkupExceptions,
  },
};
