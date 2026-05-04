/**
 * ESLint rule: require-d1-session
 *
 * Enforces that D1 database access goes through the D1 Sessions API middleware
 * (c.get('d1')) rather than directly accessing the raw DB binding.
 *
 * Flags any MemberExpression where the property name is `DB`, which broadly
 * catches env.DB, c.env.DB, bindings.DB, (c.env as Env).DB, etc.
 */

import type { Rule } from "eslint";

import { toPosix } from "../../utils/path.js";

interface Options {
  exemptFiles?: string[];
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
        "Direct access to .DB bypasses D1 Sessions API. Use c.get('d1') for the D1 session set by d1-session middleware.",
    },
  },

  create(context: Rule.RuleContext): Rule.RuleListener {
    const options = (context.options[0] ?? {}) as Options;
    const exemptFiles = options.exemptFiles ?? [];

    return {
      MemberExpression(node) {
        // Only flag when property is the identifier `DB`
        if (node.property.type !== "Identifier" || node.property.name !== "DB")
          return;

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
        });
      },
    };
  },
};

export default rule;
