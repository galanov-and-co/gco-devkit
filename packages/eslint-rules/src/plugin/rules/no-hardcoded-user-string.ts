/**
 * ESLint rule: no-hardcoded-user-string
 *
 * Forbids user-facing copy written as a literal in markup instead of resolved
 * through the message catalog.
 *
 * Covers the three markup dialects a GCO project ships:
 *
 *   - `.astro` pages and layouts — `astro-eslint-parser` lowers Astro markup to
 *     JSX node types, so text is `JSXText` and attributes are `JSXAttribute`.
 *     `<style>` and `<script>` bodies become `AstroRawText`, which this rule
 *     never visits.
 *   - `.svelte` islands — `svelte-eslint-parser` emits `SvelteText` and
 *     `SvelteAttribute`. A `<style>` body is *also* `SvelteText`, so its parent
 *     is checked; a `<script>` body is parsed as JavaScript and never reaches
 *     the text visitor at all.
 *   - `.tsx`/`.jsx` — plain JSX, the same `JSXText`/`JSXAttribute` shapes.
 *
 * Attributes are opt-in by name: the four `portfolio/rules/i18n.md` §2 calls
 * user-facing, plus `label` and React Native's `accessibilityLabel` and
 * `accessibilityHint` — seven in total, enumerated at `USER_FACING_ATTRIBUTES`
 * below. `class`, `data-testid`, `href` and the rest carry developer strings
 * and are not reported.
 *
 * Beyond markup, four script shapes carry copy a sweep of rendered text cannot
 * see, and are reported too:
 *
 *   - every string-literal prop of an Astro component hydrated with a
 *     `client:*` directive: the island renders it on the client, outside the
 *     server-rendered page. Developer props (`class`, `id`, `href`, `data-*`
 *     and the like) and a single lowercase token (`variant="primary"`, an enum
 *     value) are not reported;
 *   - the title and message of React Native's `Alert.alert` (and
 *     `Alert.prompt`), and each button's `text`;
 *   - a router screen title — `title`, `headerTitle`, `headerBackTitle`,
 *     `tabBarLabel`, `drawerLabel` — in an `options`/`screenOptions` object or
 *     a `setOptions(…)` argument;
 *   - string literals in an exported object or array (`export const COPY = {
 *     … }`, `export default { … }`, through `as const`, `satisfies` and
 *     `Object.freeze`), the shape copy takes in a plain `.ts` module. A value
 *     under a user-facing key (the attributes above and the router title keys)
 *     reports as markup does; any other value reports only when it is a phrase
 *     (it has whitespace) and not a class string, so `mode: 'cors'` and
 *     `className: 'flex-1 items-center'` pass.
 *
 * A dynamic value is never reported. `title={meta.title}` and Svelte's
 * `alt={label}` already route through code; whether that code reaches a catalog
 * is beyond what a syntactic rule can see.
 *
 * SOUND AND INCOMPLETE by design — the heuristic below skips text with no
 * letters, and single tokens that look like code (a URI, a path, a
 * snake/dotted/slashed identifier).
 *
 * ## Silencing a report
 *
 * For a **fixed** literal that is genuinely not translatable — a brand name, a
 * code sample — `eslint-disable-next-line` is the right answer: it puts the
 * exception in review rather than in a heuristic, and because the literal never
 * changes, the directive is always used.
 *
 * For a value a **template interpolates**, a disable comment is the wrong
 * answer and will eventually break the build. Whether the rendered value
 * reports depends on the value: `main` reports, `my-app` reports, `shop.io`
 * does not (dotted token), `2048` does not (no letters). When it does not, the
 * directive is unused — and ESLint 9 flat config defaults
 * `reportUnusedDisableDirectives` to `warn`, so a frontend running
 * `eslint . --max-warnings 0` fails for exactly the project names whose value
 * the rule declines to report. Make the interpolation an expression that reads
 * the value from config instead; an expression is never a text node, so it is
 * never reported and needs no directive at all.
 */

import type { Rule } from 'eslint';

import { isClassShaped } from '../../utils/class-tokens.js';

/**
 * The attributes `portfolio/rules/i18n.md` §2 names as user-facing, plus `label`.
 *
 * `label` earns its place because every HTML attribute of that name renders
 * (`<option>`, `<optgroup>`, `<track>`) and because a component prop called
 * `label` is copy by convention — the frontend template's own
 * `<Counter label="Count" />` is displayed verbatim by the island as
 * `{label}: {count}`.
 */
const USER_FACING_ATTRIBUTES = new Set([
  'accessibilityHint',
  'accessibilityLabel',
  'alt',
  'aria-label',
  'label',
  'placeholder',
  'title',
]);

/** Screen-option keys a router renders as a title or label. */
const ROUTER_TITLE_KEYS = new Set(['title', 'headerTitle', 'headerBackTitle', 'tabBarLabel', 'drawerLabel']);

/** JSX attributes and call members whose object argument holds router screen options. */
const ROUTER_OPTION_HOLDERS = new Set(['options', 'screenOptions']);

/**
 * Props of a `client:*` island that carry developer strings: identity, styling,
 * routing and test hooks. `data-*` is matched by prefix below.
 */
const DEVELOPER_PROPS = new Set(['class', 'className', 'id', 'key', 'slot', 'href', 'src', 'style', 'testID', 'name']);

/** A single lowercase token — an enum value such as `primary`, `sm` or `en`. */
const ENUM_TOKEN = /^[a-z][a-z0-9-]*$/;

/** Svelte parents whose text child is a stylesheet, not copy. */
const SVELTE_RAW_TEXT_PARENTS = new Set(['SvelteStyleElement', 'SvelteScriptElement']);

const HAS_LETTER = /\p{L}/u;
/**
 * `https://…`, `mailto:…`, `tel:…` — a scheme-prefixed reference.
 *
 * The scheme must be followed by a non-space character, or `Clicks:` — the
 * literal half of Svelte's `Clicks: {count}` — reads as a URI and never
 * reports.
 */
const URI_REFERENCE = /^[a-z][a-z0-9+.-]*:\S/i;
/** `/en/about`, `./x`, `../x` — a path reference. */
const PATH_REFERENCE = /^\.{0,2}\//;
/**
 * `user.profile.name`, `snake_case_key`, `a/b`, `ns:key` — a code token.
 *
 * The hyphen is deliberately **not** a separator here. It is the one joiner
 * that is ordinary in prose — `e-mail`, `Wi-Fi`, `sign-up`, `opt-out`,
 * `check-in`, `built-in`, `Add-on` — so treating it as a code marker silently
 * skips real copy, which is the failure this rule exists to prevent. The cost
 * is that a hyphenated code token in markup (`<code>submit-button</code>`)
 * reports; that is a fixed literal, so the disable-comment escape is stable
 * for it.
 */
const SEPARATED_TOKEN = /^[\p{L}\p{N}_$]+(?:[_./:][\p{L}\p{N}_$]+)+$/u;

/**
 * Whether `text` reads as copy a user is meant to understand.
 *
 * Everything with a letter in it qualifies unless it is recognisably a
 * developer string. Erring toward reporting is deliberate: a false positive is
 * one disable comment, a false negative is an untranslated string that ships.
 */
function isUserFacingCopy(text: string): boolean {
  const trimmed = text.trim();
  if (trimmed.length === 0 || !HAS_LETTER.test(trimmed)) {
    return false;
  }
  if (/\s/.test(trimmed)) {
    // More than one token: a phrase, whatever the tokens look like.
    return true;
  }
  return !URI_REFERENCE.test(trimmed) && !PATH_REFERENCE.test(trimmed) && !SEPARATED_TOKEN.test(trimmed);
}

/*
 * Neither JSX nor Svelte nodes appear in eslint's `Rule.NodeListener`, so each
 * handler below declares the minimum shape it reads rather than borrowing a
 * type the eslint package does not export. `context.report` wants a
 * `Rule.Node`; every parser hands the traverser one, so the cast at the report
 * site is a type-level formality, not an assumption about the value.
 */

interface MarkupNode {
  readonly type: string;
  readonly parent?: { readonly type: string } | undefined;
}

interface JsxTextNode extends MarkupNode {
  readonly value: string;
}

interface JsxAttributeNode extends MarkupNode {
  readonly name: { readonly type: string; readonly name?: string | undefined };
  readonly value: { readonly type: string; readonly value?: unknown } | null;
}

interface SvelteTextNode extends MarkupNode {
  readonly value: string;
}

interface SvelteLiteralNode extends MarkupNode {
  readonly value?: unknown;
}

interface SvelteAttributeNode extends MarkupNode {
  readonly key: { readonly type: string; readonly name: string };
  readonly value: readonly SvelteLiteralNode[];
}

/** The single `SvelteLiteral` an attribute's value is, or null if it is dynamic. */
function staticSvelteValue(node: SvelteAttributeNode): string | null {
  const [only] = node.value;
  if (node.value.length !== 1 || only === undefined || only.type !== 'SvelteLiteral') {
    return null;
  }
  return typeof only.value === 'string' ? only.value : null;
}

/** The ESTree fields the script visitors read, each narrowed where it is read. */
interface ScriptNode {
  readonly type: string;
  readonly parent?: ScriptNode | null;
  readonly arguments?: unknown;
  readonly attributes?: unknown;
  readonly body?: unknown;
  readonly callee?: unknown;
  readonly computed?: unknown;
  readonly declaration?: unknown;
  readonly declarations?: unknown;
  readonly elements?: unknown;
  readonly expression?: unknown;
  readonly expressions?: unknown;
  readonly init?: unknown;
  readonly key?: unknown;
  readonly name?: unknown;
  readonly namespace?: unknown;
  readonly object?: unknown;
  readonly properties?: unknown;
  readonly property?: unknown;
  readonly quasis?: unknown;
  readonly value?: unknown;
}

/** The text of a string literal or an expression-free template literal, else null. */
function staticText(node: ScriptNode | null | undefined): string | null {
  if (!node) {
    return null;
  }
  if (node.type === 'Literal') {
    return typeof node.value === 'string' ? node.value : null;
  }
  if (node.type === 'TemplateLiteral') {
    const expressions = node.expressions as readonly unknown[];
    const quasis = node.quasis as readonly { value: { cooked?: string | null; raw: string } }[];
    const [only] = quasis;
    return expressions.length === 0 && only !== undefined ? (only.value.cooked ?? only.value.raw) : null;
  }
  return null;
}

/** The name of a non-computed property key (`title`, `'title'`), else null. */
function propertyKeyName(property: ScriptNode): string | null {
  if (property.computed === true) {
    return null;
  }
  const key = property.key as ScriptNode;
  if (key.type === 'Identifier' && typeof key.name === 'string') {
    return key.name;
  }
  return key.type === 'Literal' && typeof key.value === 'string' ? key.value : null;
}

/** Strip `as const`, `satisfies`, `!` and `Object.freeze(…)` from an expression. */
function unwrapExpression(node: ScriptNode): ScriptNode {
  let current = node;
  for (;;) {
    if (
      current.type === 'TSAsExpression' ||
      current.type === 'TSSatisfiesExpression' ||
      current.type === 'TSNonNullExpression'
    ) {
      current = current.expression as ScriptNode;
      continue;
    }
    if (current.type === 'CallExpression') {
      const callee = current.callee as ScriptNode;
      const args = current.arguments as readonly ScriptNode[];
      const object = callee.object as ScriptNode | undefined;
      const property = callee.property as ScriptNode | undefined;
      if (
        callee.type === 'MemberExpression' &&
        object?.type === 'Identifier' &&
        object.name === 'Object' &&
        property?.type === 'Identifier' &&
        property.name === 'freeze' &&
        args.length === 1 &&
        args[0] !== undefined
      ) {
        current = args[0];
        continue;
      }
    }
    return current;
  }
}

/** Whether a JSX attribute's name is one of `names`. */
function isJsxAttributeNamed(node: ScriptNode | null | undefined, names: ReadonlySet<string>): boolean {
  if (!node || node.type !== 'JSXAttribute') {
    return false;
  }
  const name = node.name as ScriptNode;
  return name.type === 'JSXIdentifier' && typeof name.name === 'string' && names.has(name.name);
}

/**
 * Whether an object expression holds router screen options: the value of an
 * `options`/`screenOptions` attribute or property (directly or as an arrow
 * function's returned object), or a `setOptions(…)` argument.
 */
function isRouterOptionsObject(object: ScriptNode): boolean {
  let holder = object.parent;
  if (holder?.type === 'ArrowFunctionExpression' && holder.body === object) {
    holder = holder.parent;
  }
  if (!holder) {
    return false;
  }
  if (holder.type === 'JSXExpressionContainer') {
    return isJsxAttributeNamed(holder.parent, ROUTER_OPTION_HOLDERS);
  }
  if (holder.type === 'Property') {
    const name = propertyKeyName(holder);
    return holder.value !== object ? false : name !== null && ROUTER_OPTION_HOLDERS.has(name);
  }
  if (holder.type === 'CallExpression') {
    const callee = holder.callee as ScriptNode;
    const property = callee.property as ScriptNode | undefined;
    return (
      callee.type === 'MemberExpression' &&
      property?.type === 'Identifier' &&
      property.name === 'setOptions' &&
      (holder.arguments as readonly ScriptNode[]).includes(object)
    );
  }
  return false;
}

/** Whether `node` is `Alert.alert` or `Alert.prompt`. */
function isAlertCall(callee: ScriptNode): boolean {
  if (callee.type !== 'MemberExpression' || callee.computed === true) {
    return false;
  }
  const object = callee.object as ScriptNode;
  const property = callee.property as ScriptNode;
  return (
    object.type === 'Identifier' &&
    object.name === 'Alert' &&
    property.type === 'Identifier' &&
    (property.name === 'alert' || property.name === 'prompt')
  );
}

/** Whether a JSX opening element carries a `client:*` directive. */
function isClientIsland(attributes: readonly ScriptNode[]): boolean {
  return attributes.some((attribute) => {
    if (attribute.type !== 'JSXAttribute') {
      return false;
    }
    const name = attribute.name as ScriptNode;
    const namespace = name.namespace as ScriptNode | undefined;
    return name.type === 'JSXNamespacedName' && namespace?.name === 'client';
  });
}

const rule: Rule.RuleModule = {
  meta: {
    type: 'problem',
    docs: {
      description:
        'Forbid user-facing text written as a literal in markup instead of resolved through the message catalog',
      recommended: true,
    },
    schema: [],
    messages: {
      hardcodedText:
        'Hardcoded user-facing text: "{{text}}". Every user-facing string resolves through the message catalog — move it to a message key and render it through the message runtime.',
      hardcodedAttribute:
        'Hardcoded user-facing text in `{{attribute}}`: "{{text}}". `{{attribute}}` is user-facing — resolve it through the message catalog.',
      hardcodedIslandProp:
        'Hardcoded text in prop `{{attribute}}` of a `client:*` island: "{{text}}". The island renders it on the client, where no rendered-page sweep sees it — pass a catalog message instead.',
      hardcodedAlert:
        'Hardcoded user-facing text in `Alert.{{method}}`: "{{text}}". Resolve the alert\'s title, message and button labels through the message catalog.',
      hardcodedRouterTitle:
        'Hardcoded screen `{{attribute}}`: "{{text}}". A router title is user-facing — resolve it through the message catalog.',
      hardcodedExportedString:
        'Hardcoded user-facing text in an exported object: "{{text}}". Copy kept in a module still ships untranslated — move it to a message key and resolve it through the message runtime.',
    },
  },

  create(context: Rule.RuleContext): Rule.RuleListener {
    function reportText(node: MarkupNode, text: string): void {
      if (isUserFacingCopy(text)) {
        context.report({
          node: node as unknown as Rule.Node,
          messageId: 'hardcodedText',
          data: { text: text.trim() },
        });
      }
    }

    function reportAttribute(node: MarkupNode, attribute: string, text: string): void {
      if (USER_FACING_ATTRIBUTES.has(attribute) && isUserFacingCopy(text)) {
        context.report({
          node: node as unknown as Rule.Node,
          messageId: 'hardcodedAttribute',
          data: { attribute, text: text.trim() },
        });
      }
    }

    const reportedScriptNodes = new WeakSet<ScriptNode>();

    function reportScript(
      node: ScriptNode,
      messageId: 'hardcodedAlert' | 'hardcodedRouterTitle' | 'hardcodedExportedString',
      text: string,
      data: Record<string, string> = {},
    ): void {
      // A router title inside an exported object meets two visitors; report it once.
      if (reportedScriptNodes.has(node)) {
        return;
      }
      reportedScriptNodes.add(node);
      context.report({
        node: node as unknown as Rule.Node,
        messageId,
        data: { ...data, text: text.trim() },
      });
    }

    /** Walk an exported object or array, reporting the copy in its string values. */
    function checkExported(node: ScriptNode, key: string | null): void {
      const value = unwrapExpression(node);
      const text = staticText(value);
      if (text !== null) {
        const userFacingKey = key !== null && (USER_FACING_ATTRIBUTES.has(key) || ROUTER_TITLE_KEYS.has(key));
        const isCopy = userFacingKey
          ? isUserFacingCopy(text)
          : isUserFacingCopy(text) && /\s/.test(text.trim()) && !isClassShaped(text);
        if (isCopy) {
          reportScript(value, 'hardcodedExportedString', text);
        }
        return;
      }
      if (value.type === 'ObjectExpression') {
        for (const property of value.properties as readonly ScriptNode[]) {
          if (property.type === 'Property') {
            checkExported(property.value as ScriptNode, propertyKeyName(property));
          }
        }
      } else if (value.type === 'ArrayExpression') {
        for (const element of value.elements as readonly (ScriptNode | null)[]) {
          if (element !== null && element.type !== 'SpreadElement') {
            checkExported(element, key);
          }
        }
      }
    }

    // Every handler takes `unknown` and narrows on its first line: eslint types
    // the catch-all listener key as a union of ESTree-shaped signatures, and a
    // parameter declared narrower than `Node` is not assignable to it.
    return {
      // `.astro`, `.jsx` and `.tsx` all reach here.
      JSXText(node: unknown) {
        const textNode = node as JsxTextNode;
        reportText(textNode, textNode.value);
      },

      JSXAttribute(node: unknown) {
        const { name, value } = node as JsxAttributeNode;
        if (name.type !== 'JSXIdentifier' || name.name === undefined) {
          return;
        }
        if (value === null || value.type !== 'Literal' || typeof value.value !== 'string') {
          return;
        }
        reportAttribute(node as JsxAttributeNode, name.name, value.value);
      },

      // An Astro island: every string-literal prop, not only the user-facing names.
      JSXOpeningElement(node: unknown) {
        const attributes = (node as ScriptNode).attributes as readonly ScriptNode[];
        if (!isClientIsland(attributes)) {
          return;
        }
        for (const attribute of attributes) {
          if (attribute.type !== 'JSXAttribute') {
            continue;
          }
          const name = attribute.name as ScriptNode;
          const prop = name.type === 'JSXIdentifier' && typeof name.name === 'string' ? name.name : null;
          const text = staticText(attribute.value as ScriptNode | null);
          if (
            prop === null ||
            text === null ||
            // Reported already, as a user-facing attribute.
            USER_FACING_ATTRIBUTES.has(prop) ||
            DEVELOPER_PROPS.has(prop) ||
            prop.startsWith('data-') ||
            ENUM_TOKEN.test(text.trim()) ||
            !isUserFacingCopy(text)
          ) {
            continue;
          }
          context.report({
            node: attribute as unknown as Rule.Node,
            messageId: 'hardcodedIslandProp',
            data: { attribute: prop, text: text.trim() },
          });
        }
      },

      // React Native `Alert.alert(title, message, buttons)`.
      CallExpression(node: unknown) {
        const call = node as ScriptNode;
        const callee = call.callee as ScriptNode;
        if (!isAlertCall(callee)) {
          return;
        }
        const method = (callee.property as ScriptNode).name as string;
        const [title, message, buttons] = call.arguments as readonly (ScriptNode | undefined)[];
        for (const argument of [title, message]) {
          const text = staticText(argument);
          if (argument && text !== null && isUserFacingCopy(text)) {
            reportScript(argument, 'hardcodedAlert', text, { method });
          }
        }
        if (buttons?.type !== 'ArrayExpression') {
          return;
        }
        for (const button of buttons.elements as readonly (ScriptNode | null)[]) {
          if (button?.type !== 'ObjectExpression') {
            continue;
          }
          for (const property of button.properties as readonly ScriptNode[]) {
            const text = property.type === 'Property' ? staticText(property.value as ScriptNode) : null;
            if (propertyKeyName(property) === 'text' && text !== null && isUserFacingCopy(text)) {
              reportScript(property.value as ScriptNode, 'hardcodedAlert', text, { method });
            }
          }
        }
      },

      // Router screen options: `options={{ title: 'Home' }}`, `setOptions({ title })`.
      Property(node: unknown) {
        const property = node as ScriptNode;
        const key = propertyKeyName(property);
        const text = staticText(property.value as ScriptNode);
        const object = property.parent;
        if (
          key === null ||
          !ROUTER_TITLE_KEYS.has(key) ||
          text === null ||
          !object ||
          object.type !== 'ObjectExpression' ||
          !isRouterOptionsObject(object) ||
          !isUserFacingCopy(text)
        ) {
          return;
        }
        reportScript(property.value as ScriptNode, 'hardcodedRouterTitle', text, { attribute: key });
      },

      // Copy in a plain module: `export const COPY = { … }`, `export default { … }`.
      ExportNamedDeclaration(node: unknown) {
        const declaration = (node as ScriptNode).declaration as ScriptNode | null;
        if (declaration?.type !== 'VariableDeclaration') {
          return;
        }
        for (const declarator of declaration.declarations as readonly ScriptNode[]) {
          const init = declarator.init as ScriptNode | null;
          if (init) {
            const value = unwrapExpression(init);
            if (value.type === 'ObjectExpression' || value.type === 'ArrayExpression') {
              checkExported(value, null);
            }
          }
        }
      },

      ExportDefaultDeclaration(node: unknown) {
        const value = unwrapExpression((node as ScriptNode).declaration as ScriptNode);
        if (value.type === 'ObjectExpression' || value.type === 'ArrayExpression') {
          checkExported(value, null);
        }
      },

      // `.svelte`. A `<style>` body is a SvelteText too — skip it by parent.
      SvelteText(node: unknown) {
        const textNode = node as SvelteTextNode;
        if (textNode.parent !== undefined && SVELTE_RAW_TEXT_PARENTS.has(textNode.parent.type)) {
          return;
        }
        reportText(textNode, textNode.value);
      },

      SvelteAttribute(node: unknown) {
        const attributeNode = node as SvelteAttributeNode;
        const text = staticSvelteValue(attributeNode);
        if (text !== null) {
          reportAttribute(attributeNode, attributeNode.key.name, text);
        }
      },
    };
  },
};

export default rule;
