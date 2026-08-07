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
 * user-facing, plus `label` — five in total, enumerated at
 * `USER_FACING_ATTRIBUTES` below. `class`, `data-testid`, `href` and the rest
 * carry developer strings and are not reported.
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

/**
 * The attributes `portfolio/rules/i18n.md` §2 names as user-facing, plus `label`.
 *
 * `label` earns its place because every HTML attribute of that name renders
 * (`<option>`, `<optgroup>`, `<track>`) and because a component prop called
 * `label` is copy by convention — the frontend template's own
 * `<Counter label="Count" />` is displayed verbatim by the island as
 * `{label}: {count}`.
 */
const USER_FACING_ATTRIBUTES = new Set(['alt', 'aria-label', 'label', 'placeholder', 'title']);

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
