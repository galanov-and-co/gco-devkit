/**
 * Tests for module-boundary rule
 */

import * as tsParser from "@typescript-eslint/parser";
import { RuleTester } from "eslint";

import rule from "../../dist/plugin/rules/module-boundary.js";

const ruleTester = new RuleTester({
  languageOptions: {
    ecmaVersion: 2022,
    sourceType: "module",
  },
});

const defaultOptions = [
  {
    modulesDir: "modules",
    allowedInfraModules: ["billing"],
  },
];

const imp = (path: string) => `import { something } from '${path}';`;
const reExport = (path: string) => `export { something } from '${path}';`;
const reExportAll = (path: string) => `export * from '${path}';`;

ruleTester.run("module-boundary", rule, {
  valid: [
    // === Case A: File inside a module ===

    // Valid barrel import from another module
    {
      code: imp("@/modules/billing"),
      filename: "/project/src/modules/orders/components/OrderDetail.tsx",
      options: defaultOptions,
    },

    // Valid intra-module relative import (same module, any depth)
    {
      code: imp("../hooks/use-orders"),
      filename: "/project/src/modules/orders/components/OrderList.tsx",
      options: defaultOptions,
    },

    // Valid intra-module relative import (sibling file)
    {
      code: imp("./OrderForm"),
      filename: "/project/src/modules/orders/components/OrderDetail.tsx",
      options: defaultOptions,
    },

    // Valid import from @/shared/ (always allowed)
    {
      code: imp("@/shared/lib/api-client"),
      filename: "/project/src/modules/orders/hooks/use-orders.ts",
      options: defaultOptions,
    },

    // Barrel import from infra module (billing) -- dependency direction allowed
    {
      code: imp("@/modules/billing"),
      filename: "/project/src/modules/orders/hooks/use-orders.ts",
      options: defaultOptions,
    },

    // Non-module alias imports are ignored (e.g., @/utils, @/layouts)
    {
      code: imp("@/utils/seo"),
      filename: "/project/src/modules/orders/components/OrderList.tsx",
      options: defaultOptions,
    },

    // External package imports are ignored
    {
      code: imp("react"),
      filename: "/project/src/modules/orders/components/OrderDetail.tsx",
      options: defaultOptions,
    },

    // Scoped external package imports are ignored
    {
      code: imp("@tanstack/react-query"),
      filename: "/project/src/modules/orders/hooks/use-orders.ts",
      options: defaultOptions,
    },

    // === Case B: File outside modules ===

    // Valid barrel import from page
    {
      code: imp("@/modules/orders"),
      filename: "/project/src/pages/orders.astro",
      options: defaultOptions,
    },

    // Valid barrel import from layout
    {
      code: imp("@/modules/billing"),
      filename: "/project/src/layouts/MainLayout.astro",
      options: defaultOptions,
    },

    // Non-module file importing from @/shared/ (always allowed)
    {
      code: imp("@/shared/lib/api-client"),
      filename: "/project/src/pages/index.astro",
      options: defaultOptions,
    },

    // Non-module file importing non-module alias
    {
      code: imp("@/utils/seo"),
      filename: "/project/src/pages/index.astro",
      options: defaultOptions,
    },

    // File without src/ in path -- rule skips
    {
      code: imp("@/modules/orders/components/OrderDetail"),
      filename: "/project/config/test.ts",
      options: defaultOptions,
    },

    // === Re-exports ===

    // Valid barrel re-export (named)
    {
      code: reExport("@/modules/billing"),
      filename: "/project/src/modules/orders/index.ts",
      options: defaultOptions,
    },

    // Valid barrel re-export (all)
    {
      code: reExportAll("@/modules/billing"),
      filename: "/project/src/modules/orders/index.ts",
      options: defaultOptions,
    },

    // Valid intra-module re-export (barrel file re-exporting from within its own module)
    {
      code: reExport("./components/Foo"),
      filename: "/project/src/modules/orders/index.ts",
      options: defaultOptions,
    },
  ],

  invalid: [
    // === Case A: Deep cross-module import from within a module ===

    // Module importing deep path from non-infra module
    {
      code: imp("@/modules/orders/components/OrderDetail"),
      filename: "/project/src/modules/users/components/SomeComponent.tsx",
      options: defaultOptions,
      errors: [
        {
          messageId: "deepImport",
          data: {
            importPath: "@/modules/orders/components/OrderDetail",
            barrel: "@/modules/orders",
          },
        },
      ],
    },

    // Deep cross-module import with /index suffix (treated as violation)
    {
      code: imp("@/modules/billing/index"),
      filename: "/project/src/modules/orders/components/OrderDetail.tsx",
      options: defaultOptions,
      errors: [
        {
          messageId: "deepImport",
          data: {
            importPath: "@/modules/billing/index",
            barrel: "@/modules/billing",
          },
        },
      ],
    },

    // === Case B: Deep import from non-module file ===

    // Page importing deep path from a module
    {
      code: imp("@/modules/billing/components/InvoiceList"),
      filename: "/project/src/pages/dashboard.astro",
      options: defaultOptions,
      errors: [
        {
          messageId: "deepImport",
          data: {
            importPath: "@/modules/billing/components/InvoiceList",
            barrel: "@/modules/billing",
          },
        },
      ],
    },

    // Layout importing deep path
    {
      code: imp("@/modules/orders/hooks/use-orders"),
      filename: "/project/src/layouts/MainLayout.astro",
      options: defaultOptions,
      errors: [
        {
          messageId: "deepImport",
          data: {
            importPath: "@/modules/orders/hooks/use-orders",
            barrel: "@/modules/orders",
          },
        },
      ],
    },

    // Non-module file importing deep path with /index suffix
    {
      code: imp("@/modules/orders/index"),
      filename: "/project/src/pages/orders.astro",
      options: defaultOptions,
      errors: [
        {
          messageId: "deepImport",
          data: {
            importPath: "@/modules/orders/index",
            barrel: "@/modules/orders",
          },
        },
      ],
    },

    // Deep import from allowed infra module (billing) -- barrel-only still enforced
    {
      code: imp("@/modules/billing/components/InvoiceList"),
      filename: "/project/src/modules/orders/components/OrderDetail.tsx",
      options: defaultOptions,
      errors: [
        {
          messageId: "deepImport",
          data: {
            importPath: "@/modules/billing/components/InvoiceList",
            barrel: "@/modules/billing",
          },
        },
      ],
    },

    // === Re-exports ===

    // Deep re-export (named) from another module
    {
      code: reExport("@/modules/billing/components/Foo"),
      filename: "/project/src/modules/orders/index.ts",
      options: defaultOptions,
      errors: [
        {
          messageId: "deepImport",
          data: {
            importPath: "@/modules/billing/components/Foo",
            barrel: "@/modules/billing",
          },
        },
      ],
    },

    // Deep re-export (all) from another module
    {
      code: reExportAll("@/modules/billing/components/Foo"),
      filename: "/project/src/modules/orders/index.ts",
      options: defaultOptions,
      errors: [
        {
          messageId: "deepImport",
          data: {
            importPath: "@/modules/billing/components/Foo",
            barrel: "@/modules/billing",
          },
        },
      ],
    },

    // === Deep import from non-infra module when no allowedInfraModules ===
    {
      code: imp("@/modules/billing/components/InvoiceList"),
      filename: "/project/src/modules/orders/components/OrderDetail.tsx",
      options: [{ modulesDir: "modules", allowedInfraModules: [] }],
      errors: [
        {
          messageId: "deepImport",
          data: {
            importPath: "@/modules/billing/components/InvoiceList",
            barrel: "@/modules/billing",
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

defaultsRuleTester.run("module-boundary with defaults", rule, {
  valid: [
    // Barrel import works with defaults
    {
      code: imp("@/modules/billing"),
      filename: "/project/src/modules/orders/components/OrderDetail.tsx",
    },

    // Intra-module import works with defaults
    {
      code: imp("../hooks/use-orders"),
      filename: "/project/src/modules/orders/components/OrderList.tsx",
    },

    // Shared import works with defaults
    {
      code: imp("@/shared/lib/api-client"),
      filename: "/project/src/modules/orders/hooks/use-orders.ts",
    },
  ],

  invalid: [
    // Deep cross-module import is invalid with defaults (no infra modules allowed)
    {
      code: imp("@/modules/billing/components/InvoiceList"),
      filename: "/project/src/modules/orders/components/OrderDetail.tsx",
      errors: [
        {
          messageId: "deepImport",
          data: {
            importPath: "@/modules/billing/components/InvoiceList",
            barrel: "@/modules/billing",
          },
        },
      ],
    },

    // Deep import from page is invalid with defaults
    {
      code: imp("@/modules/orders/components/OrderDetail"),
      filename: "/project/src/pages/orders.astro",
      errors: [
        {
          messageId: "deepImport",
          data: {
            importPath: "@/modules/orders/components/OrderDetail",
            barrel: "@/modules/orders",
          },
        },
      ],
    },
  ],
});

const direct = [{ directComponents: true }];
const component = "@/modules/billing/components/Plan.astro";
const useComponent = (path: string) => `import Plan from '${path}';`;

ruleTester.run("module-boundary with directComponents", rule, {
  valid: [
    {
      code: useComponent(component),
      filename: "/project/src/pages/index.astro",
      options: direct,
    },
    {
      code: useComponent("@/modules/billing/components/Plan.svelte"),
      filename: "/project/src/modules/orders/Order.svelte",
      options: direct,
    },
    // An index file still lists everything else
    {
      code: reExport("./lib/plans"),
      filename: "/project/src/modules/billing/index.ts",
      options: direct,
    },
    // A type loads no CSS
    {
      code: "export type { Props } from './components/Plan.astro';",
      filename: "/project/src/modules/billing/index.ts",
      languageOptions: { parser: tsParser },
      options: direct,
    },
    // Without the option, an index file may list a component
    {
      code: "export { default as Plan } from './components/Plan.astro';",
      filename: "/project/src/modules/billing/index.ts",
    },
  ],
  invalid: [
    // A component listed in an index file, so also one imported through it
    ...[
      "export { default as Plan } from './components/Plan.astro';",
      "export * from './components/Plan.svelte';",
      "import Plan from './components/Plan.astro'; export { Plan };",
    ].map((code) => ({
      code,
      filename: "/project/src/modules/billing/index.ts",
      options: direct,
      errors: [{ messageId: "componentInIndex" }],
    })),
    // An index file deeper in the module
    {
      code: "export { default as Plan } from './Plan.astro';",
      filename: "/project/src/modules/billing/components/index.ts",
      options: direct,
      errors: [{ messageId: "componentInIndex" }],
    },
    // Everything that is not a component still goes through the index file
    {
      code: imp("@/modules/billing/lib/plans"),
      filename: "/project/src/pages/index.astro",
      options: direct,
      errors: [{ messageId: "deepImport" }],
    },
    // Without the option, a component goes through the index file too
    {
      code: useComponent(component),
      filename: "/project/src/pages/index.astro",
      errors: [{ messageId: "deepImport" }],
    },
  ],
});
