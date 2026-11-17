/**
 * Tests for schema-ownership rule
 */

import { RuleTester } from "eslint";

import rule from "../../dist/plugin/rules/schema-ownership.js";

const ruleTester = new RuleTester({
  languageOptions: {
    ecmaVersion: 2022,
    sourceType: "module",
  },
});

const defaultOptions = [
  {
    schemaPackage: "@d1/main/schema",
    allowBareImport: ["billing"],
    exemptDirs: ["shared", "middleware", "test-utils", "test-config"],
  },
];

const schemaImport = (path: string) => `import { something } from '${path}';`;

ruleTester.run("schema-ownership", rule, {
  valid: [
    // Module importing its own domain schema sub-path
    {
      code: schemaImport("@d1/main/schema/users"),
      filename: "/project/src/users/repository.ts",
      options: defaultOptions,
    },

    // Sub-module file importing its parent domain schema sub-path
    {
      code: schemaImport("@d1/main/schema/users"),
      filename: "/project/src/users/profile/repository.ts",
      options: defaultOptions,
    },

    // Module in allowBareImport list using bare import
    {
      code: schemaImport("@d1/main/schema"),
      filename: "/project/src/billing/invoices.ts",
      options: defaultOptions,
    },

    // Module importing its own domain schema sub-path (orders)
    {
      code: schemaImport("@d1/main/schema/orders"),
      filename: "/project/src/orders/routes.ts",
      options: defaultOptions,
    },

    // Exempt directory using bare import
    {
      code: schemaImport("@d1/main/schema"),
      filename: "/project/src/shared/utils.ts",
      options: defaultOptions,
    },

    // Exempt directory importing another domain
    {
      code: schemaImport("@d1/main/schema/users"),
      filename: "/project/src/shared/utils.ts",
      options: defaultOptions,
    },

    // Exempt directory (middleware) importing anything
    {
      code: schemaImport("@d1/main/schema/orders"),
      filename: "/project/src/middleware/handler.ts",
      options: defaultOptions,
    },

    // File directly in src/ (no module subdirectory) -- skip
    {
      code: schemaImport("@d1/main/schema"),
      filename: "/project/src/index.ts",
      options: defaultOptions,
    },

    // Non-schema import -- ignored entirely
    {
      code: schemaImport("hono"),
      filename: "/project/src/orders/routes.ts",
      options: defaultOptions,
    },

    // Import from a different package -- not matched
    {
      code: schemaImport("@packages/other-package"),
      filename: "/project/src/orders/routes.ts",
      options: defaultOptions,
    },

    // Exempt directory (test-utils)
    {
      code: schemaImport("@d1/main/schema/users"),
      filename: "/project/src/test-utils/setup.ts",
      options: defaultOptions,
    },

    // Exempt directory (test-config)
    {
      code: schemaImport("@d1/main/schema"),
      filename: "/project/src/test-config/helpers.ts",
      options: defaultOptions,
    },
  ],

  invalid: [
    // Module importing another domain's schema
    {
      code: schemaImport("@d1/main/schema/orders"),
      filename: "/project/src/users/repository.ts",
      options: defaultOptions,
      errors: [
        {
          messageId: "wrongDomain",
          data: {
            module: "users",
            schemaPackage: "@d1/main/schema",
            importPath: "@d1/main/schema/orders",
          },
        },
      ],
    },

    // Module using bare import when not in allowBareImport list
    {
      code: schemaImport("@d1/main/schema"),
      filename: "/project/src/users/repository.ts",
      options: defaultOptions,
      errors: [
        {
          messageId: "bareImportForbidden",
          data: {
            module: "users",
            schemaPackage: "@d1/main/schema",
            importPath: "@d1/main/schema",
          },
        },
      ],
    },

    // Orders module importing another domain's schema
    {
      code: schemaImport("@d1/main/schema/users"),
      filename: "/project/src/orders/routes.ts",
      options: defaultOptions,
      errors: [
        {
          messageId: "wrongDomain",
          data: {
            module: "orders",
            schemaPackage: "@d1/main/schema",
            importPath: "@d1/main/schema/users",
          },
        },
      ],
    },

    // Sub-module file importing wrong domain's schema (cross-domain access)
    {
      code: schemaImport("@d1/main/schema/orders"),
      filename: "/project/src/users/profile/repository.ts",
      options: defaultOptions,
      errors: [
        {
          messageId: "wrongDomain",
          data: {
            module: "users",
            schemaPackage: "@d1/main/schema",
            importPath: "@d1/main/schema/orders",
          },
        },
      ],
    },
  ],
});

// Test with default options (no config provided)
const defaultsRuleTester = new RuleTester({
  languageOptions: {
    ecmaVersion: 2022,
    sourceType: "module",
  },
});

defaultsRuleTester.run("schema-ownership with defaults", rule, {
  valid: [
    // Matching domain import works with defaults
    {
      code: schemaImport("@d1/main/schema/users"),
      filename: "/project/src/users/repository.ts",
    },

    // Non-schema import ignored
    {
      code: schemaImport("hono"),
      filename: "/project/src/orders/routes.ts",
    },
  ],

  invalid: [
    // Wrong domain with defaults (no exemptions, no bare allowed)
    {
      code: schemaImport("@d1/main/schema/orders"),
      filename: "/project/src/users/repository.ts",
      errors: [
        {
          messageId: "wrongDomain",
          data: {
            module: "users",
            schemaPackage: "@d1/main/schema",
            importPath: "@d1/main/schema/orders",
          },
        },
      ],
    },

    // Bare import forbidden with defaults (no allowBareImport)
    {
      code: schemaImport("@d1/main/schema"),
      filename: "/project/src/billing/invoices.ts",
      errors: [
        {
          messageId: "bareImportForbidden",
          data: {
            module: "billing",
            schemaPackage: "@d1/main/schema",
            importPath: "@d1/main/schema",
          },
        },
      ],
    },
  ],
});
