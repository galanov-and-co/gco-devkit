/**
 * ESLint rule: require-d1-session
 *
 * Enforces that D1 database access goes through the session the d1-session
 * middleware sets on the context, rather than the raw DB binding.
 *
 * Flags any MemberExpression whose property is `DB_<NAME>`, the env name
 * `src/worker.generated.ts` gives each D1 database a worker binds, or a bare
 * `DB`, which broadly catches c.env.DB_AUDIT, env['DB_AUDIT'], env.DB,
 * bindings.DB, (c.env as Env).DB_MAIN, etc.
 */

import type { Rule } from "eslint";

import { toPosix } from "../../utils/path.js";

interface Options {
  exemptFiles?: string[];
}

/** `DB`, or `DB_` and the upper-cased database name: the env names a D1 binding takes. */
const D1_BINDING_NAME = /^DB(?:_[A-Z0-9_]+)?$/;

/**
 * The property name `node` reads, when it is written out: `env.DB_AUDIT`,
 * `env['DB_AUDIT']` or `` env[`DB_AUDIT`] ``. A computed identifier
 * (`map[DB_NAME]`) is a variable used as a key, not a binding read.
 */
function propertyName(node: Rule.Node & { type: "MemberExpression" }): string | undefined {
  const { property } = node;
  if (!node.computed && property.type === "Identifier") return property.name;
  if (node.computed && property.type === "Literal" && typeof property.value === "string") return property.value;
  if (node.computed && property.type === "TemplateLiteral" && property.expressions.length === 0) {
    return property.quasis[0]?.value.cooked ?? undefined;
  }
  return undefined;
}

const rule: Rule.RuleModule = {
  meta: {
    type: "problem",
    docs: {
      description:
        "Enforce D1 access through Sessions API middleware instead of raw DB binding",
      recommended: true,
    },
    schema: [
      {
        type: "object",
        properties: {
          exemptFiles: {
            type: "array",
            items: { type: "string" },
            description:
              "File path substrings where direct DB access is allowed",
          },
        },
        additionalProperties: false,
      },
    ],
    messages: {
      directDbAccess:
        "Direct access to .{{binding}} bypasses the D1 Sessions API. Use the session the d1-session middleware sets on the context.",
    },
  },

  create(context: Rule.RuleContext): Rule.RuleListener {
    const options = (context.options[0] ?? {}) as Options;
    const exemptFiles = options.exemptFiles ?? [];

    return {
      MemberExpression(node) {
        // Only flag a D1 binding name: `DB` or `DB_<NAME>`
        const binding = propertyName(node);
        if (binding === undefined || !D1_BINDING_NAME.test(binding)) return;

        // Check if current file matches any exempt pattern
        const physicalFilename = context.physicalFilename;
        if (!physicalFilename) return;

        const normalized = toPosix(physicalFilename);

        const isExempt = exemptFiles.some((pattern) =>
          normalized.includes(pattern),
        );
        if (isExempt) return;

        context.report({
          node,
          messageId: "directDbAccess",
          data: { binding },
        });
      },
    };
  },
};

export default rule;
