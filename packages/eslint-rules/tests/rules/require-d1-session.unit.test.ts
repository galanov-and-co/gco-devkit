/**
 * Tests for require-d1-session rule
 *
 * The rule flags any MemberExpression whose property is `DB` or `DB_<NAME>`,
 * the env name `src/worker.generated.ts` gives each bound D1 database, which
 * catches all access patterns: env.DB, c.env.DB_AUDIT, bindings.DB, env['DB_AUDIT'],
 * and type assertion bypasses like (c.env as Env).DB (when parsed with
 * typescript-eslint).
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

    // A name that only starts with DB is not a D1 binding name
    {
      code: "const value = env.DBX;",
      filename: "/project/src/sales/accounts/routes.ts",
      options: defaultOptions,
    },

    // A name that only contains DB is not a D1 binding name
    {
      code: "const value = env.MY_DB;",
      filename: "/project/src/sales/accounts/routes.ts",
      options: defaultOptions,
    },

    // DB_ with nothing after it names no database
    {
      code: "const value = env.DB_;",
      filename: "/project/src/sales/accounts/routes.ts",
      options: defaultOptions,
    },

    // A computed key that is not a D1 binding name
    {
      code: "const kv = env['SESSION_KV'];",
      filename: "/project/src/iam/routes.ts",
      options: defaultOptions,
    },

    // A variable named like a binding, used as a computed key, reads no binding
    {
      code: "const DB_NAME = 'k'; const value = map[DB_NAME];",
      filename: "/project/src/sales/accounts/routes.ts",
      options: defaultOptions,
    },

    // A template literal with an expression names no binding the rule can read, even when its text starts with one
    {
      code: "const value = env[`DB_AUDIT${suffix}`];",
      filename: "/project/src/sales/accounts/routes.ts",
      options: defaultOptions,
    },

    // The same for a variable named DB
    {
      code: "const DB = 'k'; const value = map[DB];",
      filename: "/project/src/sales/accounts/routes.ts",
      options: defaultOptions,
    },

    // Exempt file -- a second database's raw binding is allowed in d1-session middleware
    {
      code: "const session = env.DB_AUDIT.withSession('first-unconstrained');",
      filename: "/project/src/middleware/d1-session.ts",
      options: defaultOptions,
    },

    // Test files are exempt for a second database too
    {
      code: "const db = env.DB_AUDIT;",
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

    // A worker's second D1 binding, accessed raw
    {
      code: "const db = env.DB_AUDIT;",
      filename: "/project/src/sales/accounts/routes.ts",
      options: defaultOptions,
      errors: [{ messageId: "directDbAccess", data: { binding: "DB_AUDIT" } }],
    },

    // The message names the binding and the session, and no accessor the scaffold lacks
    {
      code: "const audit = env.DB_AUDIT;",
      filename: "/project/src/sales/accounts/routes.ts",
      options: defaultOptions,
      errors: [
        {
          message:
            "Direct access to .DB_AUDIT bypasses the D1 Sessions API. Use the session the d1-session middleware sets on the context.",
        },
      ],
    },

    // The same through the Hono context
    {
      code: "const db = drizzle(c.env.DB_MAIN);",
      filename: "/project/src/iam/session-middleware.ts",
      options: defaultOptions,
      errors: [{ messageId: "directDbAccess", data: { binding: "DB_MAIN" } }],
    },

    // A binding name with a digit and an underscore in it
    {
      code: "const db = env.DB_AUDIT_2;",
      filename: "/project/src/sales/accounts/routes.ts",
      options: defaultOptions,
      errors: [{ messageId: "directDbAccess", data: { binding: "DB_AUDIT_2" } }],
    },

    // A computed string key reaches the same binding
    {
      code: "const db = env['DB_AUDIT'];",
      filename: "/project/src/sales/accounts/routes.ts",
      options: defaultOptions,
      errors: [{ messageId: "directDbAccess", data: { binding: "DB_AUDIT" } }],
    },

    // A template literal with no expressions reads the same binding as a string key
    {
      code: "const db = env[`DB_AUDIT`];",
      filename: "/project/src/sales/accounts/routes.ts",
      options: defaultOptions,
      errors: [{ messageId: "directDbAccess", data: { binding: "DB_AUDIT" } }],
    },

    // A computed string key for the unnamed binding
    {
      code: 'const db = env["DB"];',
      filename: "/project/src/sales/accounts/routes.ts",
      options: defaultOptions,
      errors: [{ messageId: "directDbAccess", data: { binding: "DB" } }],
    },

    // No options (no exempt files) -- env.DB flagged even in middleware
    {
      code: "const db = env.DB;",
      filename: "/project/src/middleware/d1-session.ts",
      errors: [{ messageId: "directDbAccess" }],
    },
  ],
});
