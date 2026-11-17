/**
 * Tests for require-d1-session rule
 *
 * The rule flags any MemberExpression where property is `DB`, which catches all
 * access patterns: env.DB, c.env.DB, bindings.DB, and type assertion bypasses
 * like (c.env as Env).DB (when parsed with typescript-eslint).
 */

import { RuleTester } from "eslint";

import rule from "../../dist/plugin/rules/require-d1-session.js";

const ruleTester = new RuleTester({
  languageOptions: {
    ecmaVersion: 2022,
    sourceType: "module",
  },
});

const defaultOptions = [
  {
    exemptFiles: ["middleware/d1-session", ".test.ts"],
  },
];

ruleTester.run("require-d1-session", rule, {
  valid: [
    // Accessing D1 via context variable -- correct pattern
    {
      code: "const db = c.get('d1');",
      filename: "/project/src/sales/accounts/routes.ts",
      options: defaultOptions,
    },

    // Wrapping with drizzle via context variable -- correct pattern
    {
      code: "const db = drizzle(c.get('d1'));",
      filename: "/project/src/sales/accounts/routes.ts",
      options: defaultOptions,
    },

    // Exempt file -- direct access allowed in d1-session middleware
    {
      code: "const db = env.DB;",
      filename: "/project/src/middleware/d1-session.ts",
      options: defaultOptions,
    },

    // Exempt file -- withSession call allowed
    {
      code: "const session = env.DB.withSession('first-unconstrained');",
      filename: "/project/src/middleware/d1-session.ts",
      options: defaultOptions,
    },

    // Accessing a different binding property -- not flagged
    {
      code: "const kv = env.SESSION_KV;",
      filename: "/project/src/iam/routes.ts",
      options: defaultOptions,
    },

    // Property named DB in a string literal -- not a MemberExpression
    {
      code: "const query = 'SELECT * FROM DB';",
      filename: "/project/src/sales/accounts/routes.ts",
      options: defaultOptions,
    },

    // Test files are exempt -- env.DB is valid in Miniflare test context
    {
      code: "const db = env.DB;",
      filename: "/project/src/iam/auth.unit.test.ts",
      options: defaultOptions,
    },

    // No options provided -- c.get('d1') is always fine
    {
      code: "const db = c.get('d1');",
      filename: "/project/src/sales/accounts/routes.ts",
    },
  ],

  invalid: [
    // Direct env.DB access
    {
      code: "const db = env.DB;",
      filename: "/project/src/sales/accounts/routes.ts",
      options: defaultOptions,
      errors: [{ messageId: "directDbAccess" }],
    },

    // Nested c.env.DB access
    {
      code: "const db = c.env.DB;",
      filename: "/project/src/iam/session-middleware.ts",
      options: defaultOptions,
      errors: [{ messageId: "directDbAccess" }],
    },

    // drizzle(env.DB) -- wrapping doesn't make it safe
    {
      code: "const db = drizzle(env.DB);",
      filename: "/project/src/sales/accounts/routes.ts",
      options: defaultOptions,
      errors: [{ messageId: "directDbAccess" }],
    },

    // bindings.DB access
    {
      code: "const db = bindings.DB;",
      filename: "/project/src/sales/accounts/routes.ts",
      options: defaultOptions,
      errors: [{ messageId: "directDbAccess" }],
    },

    // No options (no exempt files) -- env.DB flagged even in middleware
    {
      code: "const db = env.DB;",
      filename: "/project/src/middleware/d1-session.ts",
      errors: [{ messageId: "directDbAccess" }],
    },
  ],
});
