/**
 * ESLint rule: no-physical-direction-class
 *
 * Forbids Tailwind/Uniwind utilities that do not follow the writing direction
 * (`portfolio/rules/i18n.md` §5), and, where React Native applies text case
 * without regard to the locale, the case utilities.
 *
 * Two token families, each switched by an option:
 *
 *   - `direction` (default on): inline-axis physical utilities — `ml-*`,
 *     `mr-*`, `pl-*`, `pr-*`, `left-*`, `right-*`, `translate-x-*`,
 *     `text-left`, `text-right`, `float-*`/`clear-*` left and right,
 *     `border-l`/`border-r`, `rounded-l`/`rounded-r` and their corners, and
 *     `left`/`right` background, object and transform origins. Block-axis
 *     (`mt-*`, `top-*`) and symmetric (`mx-*`, `inset-x-*`) utilities pass. A
 *     token under an `rtl:` or `ltr:` variant is exempt: it is the
 *     direction-specific half of a deliberate pair. Checked in EVERY string
 *     literal and template quasi, not only `class=` or `cn()`, because class
 *     strings live in TS constants too.
 *   - `textCase` (default off): `uppercase`, `lowercase`, `capitalize`. React
 *     Native applies `textTransform` locale-blind (Turkish dotted and dotless
 *     i), so the mobile config turns this on and `direction` off (React Native
 *     mirrors physical styles once `I18nManager` is set). Prose mentions the
 *     words too, so a case token is reported only where it is a class or a
 *     style: in a class-shaped literal (two or more whitespace-separated
 *     tokens, every one of Tailwind's class shape), in a JSX `className` (or
 *     Svelte `class`) value or any string literal inside a `className`
 *     expression (a `cn(…)` argument included), or as a `textTransform` value.
 *     A lowercase class-shaped phrase (`'type it in uppercase'`) is an accepted
 *     false positive: silence it with an inline disable that says why.
 */

import type { Rule } from 'eslint';

import { isClassShaped, isClassToken, splitVariants, tokensOf } from '../../utils/class-tokens.js';

/** A spacing or position value: scale step, fraction, keyword, arbitrary or custom-property value. */
const VALUE = String.raw`(?:\d+(?:\.\d+)?|px|auto|full|screen|\d+/\d+|\[[^\]\s]+\]|\([^)\s]+\))`;

const PHYSICAL_DIRECTION = new RegExp(
  [
    String.raw`^(?:scroll-)?[mp][lr]-${VALUE}$`,
    String.raw`^(?:left|right)-${VALUE}$`,
    String.raw`^translate-x-${VALUE}$`,
    String.raw`^(?:text|float|clear)-(?:left|right)$`,
    String.raw`^border-[lr](?:-\S+)?$`,
    String.raw`^rounded-(?:[lr]|[tb][lr])(?:-\S+)?$`,
    String.raw`^(?:bg|object|origin)-(?:(?:left|right)(?:-(?:top|bottom))?|(?:top|bottom)-(?:left|right))$`,
  ].join('|'),
);

const TEXT_CASE = new Set(['uppercase', 'lowercase', 'capitalize']);

const DIRECTION_VARIANTS = new Set(['rtl', 'ltr']);

/** Attribute names whose value is a class list. */
const CLASS_ATTRIBUTES = new Set(['className', 'class']);

interface Options {
  readonly direction?: boolean;
  readonly textCase?: boolean;
}

interface AstNode {
  readonly type: string;
  readonly parent?: AstNode | null;
  readonly key?: unknown;
  readonly name?: unknown;
  readonly value?: unknown;
}

function attributeName(node: AstNode): string | null {
  if (node.type === 'JSXAttribute') {
    const name = node.name as { type: string; name?: unknown };
    return name.type === 'JSXIdentifier' && typeof name.name === 'string' ? name.name : null;
  }
  if (node.type === 'SvelteAttribute') {
    const key = node.key as { name?: unknown };
    return typeof key.name === 'string' ? key.name : null;
  }
  return null;
}

/** Whether `node` sits inside a `className`/`class` attribute value, at any depth. */
function isInClassAttribute(node: AstNode): boolean {
  for (let current = node.parent; current; current = current.parent) {
    if (current.type === 'JSXAttribute' || current.type === 'SvelteAttribute') {
      const name = attributeName(current);
      return name !== null && CLASS_ATTRIBUTES.has(name);
    }
    if (current.type === 'Program') {
      return false;
    }
  }
  return false;
}

interface WrapperNode extends AstNode {
  readonly expression?: unknown;
  readonly consequent?: unknown;
  readonly alternate?: unknown;
}

/**
 * The expression a `textTransform` value is written as: `node`, lifted through
 * `as`/`satisfies` and either branch of a conditional (`up ? 'uppercase' : 'none'`).
 */
function valueExpression(node: AstNode): AstNode {
  let current = node;
  for (let parent = current.parent as WrapperNode | null | undefined; parent; parent = parent.parent as WrapperNode | null | undefined) {
    const wraps =
      ((parent.type === 'TSAsExpression' || parent.type === 'TSSatisfiesExpression') && parent.expression === current) ||
      (parent.type === 'ConditionalExpression' && (parent.consequent === current || parent.alternate === current));
    if (!wraps) {
      break;
    }
    current = parent;
  }
  return current;
}

/** Whether `node` is the value of a `textTransform` property. */
function isTextTransformValue(literal: AstNode): boolean {
  const node = valueExpression(literal);
  const parent = node.parent;
  if (!parent || parent.type !== 'Property' || parent.value !== node) {
    return false;
  }
  const key = parent.key as { type: string; name?: unknown; value?: unknown };
  return (
    (key.type === 'Identifier' && key.name === 'textTransform') ||
    (key.type === 'Literal' && key.value === 'textTransform')
  );
}

const rule: Rule.RuleModule = {
  meta: {
    type: 'problem',
    docs: {
      description:
        'Forbid physical-direction utilities in class strings and, where enabled, locale-blind text-case utilities',
      recommended: true,
    },
    schema: [
      {
        type: 'object',
        properties: {
          direction: { type: 'boolean' },
          textCase: { type: 'boolean' },
        },
        additionalProperties: false,
      },
    ],
    messages: {
      physicalDirection:
        'Physical-direction class `{{token}}` does not mirror in right-to-left languages. Use its logical form (`ms-*`/`me-*`, `ps-*`/`pe-*`, `start-*`/`end-*`, `text-start`/`text-end`, `rounded-s`/`rounded-e`, `border-s`/`border-e`), or scope it with an `rtl:`/`ltr:` variant (portfolio/rules/i18n.md §5).',
      textCase:
        '`{{token}}` changes case without the locale on React Native (Turkish dotted and dotless i). Put the cased text in the message catalog, or case it with `toLocaleUpperCase(locale)`/`toLocaleLowerCase(locale)`.',
    },
  },

  create(context: Rule.RuleContext): Rule.RuleListener {
    const options = (context.options[0] ?? {}) as Options;
    const checkDirection = options.direction ?? true;
    const checkTextCase = options.textCase ?? false;

    function report(node: AstNode, messageId: 'physicalDirection' | 'textCase', token: string): void {
      context.report({ node: node as unknown as Rule.Node, messageId, data: { token } });
    }

    function check(node: AstNode, text: string): void {
      const tokens = tokensOf(text).filter(isClassToken);
      if (checkDirection) {
        for (const token of tokens) {
          const { variants, utility } = splitVariants(token);
          if (variants.some((variant) => DIRECTION_VARIANTS.has(variant))) {
            continue;
          }
          if (PHYSICAL_DIRECTION.test(utility)) {
            report(node, 'physicalDirection', token);
          }
        }
      }
      if (checkTextCase) {
        if (isTextTransformValue(node)) {
          if (TEXT_CASE.has(text)) {
            report(node, 'textCase', text);
          }
          return;
        }
        if (!isInClassAttribute(node) && !isClassShaped(text)) {
          return;
        }
        for (const token of tokens) {
          if (TEXT_CASE.has(splitVariants(token).utility)) {
            report(node, 'textCase', token);
          }
        }
      }
    }

    return {
      Literal(node) {
        if (typeof node.value === 'string') {
          check(node as unknown as AstNode, node.value);
        }
      },

      TemplateElement(node) {
        check(node as unknown as AstNode, node.value.cooked ?? node.value.raw);
      },

      // `.svelte`: an attribute's static text is a SvelteLiteral, not a Literal.
      SvelteLiteral(node: unknown) {
        const literal = node as AstNode;
        if (typeof literal.value === 'string') {
          check(literal, literal.value);
        }
      },
    } as Rule.RuleListener;
  },
};

export default rule;
