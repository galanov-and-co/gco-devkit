/**
 * Tests for schema-ownership rule
 *
 * The rule takes `schemaPaths`, one schema import prefix per bound database, so
 * a worker bound to two D1 databases checks the modules' imports from both.
 */

import * as tsParser from "@typescript-eslint/parser";
import { Linter, RuleTester } from "eslint";
import { mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, describe, expect, it } from "vitest";

import rule from "../../dist/plugin/rules/schema-ownership.js";

const ruleTester = new RuleTester({
  languageOptions: {
    ecmaVersion: 2022,
    sourceType: "module",
  },
});

const defaultOptions = [
  {
    schemaPaths: ["@d1/main/schema"],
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
            schemaPath: "@d1/main/schema",
            importPath: "@d1/main/schema/orders",
          },
        },
      ],
    },

    // Module using a bare import
    {
      code: schemaImport("@d1/main/schema"),
      filename: "/project/src/users/repository.ts",
      options: defaultOptions,
      errors: [
        {
          messageId: "bareImportForbidden",
          data: {
            module: "users",
            schemaPath: "@d1/main/schema",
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
            schemaPath: "@d1/main/schema",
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
            schemaPath: "@d1/main/schema",
            importPath: "@d1/main/schema/orders",
          },
        },
      ],
    },
  ],
});

// A worker bound to two D1 databases: one schema path per database
const twoDatabaseOptions = [
  {
    schemaPaths: ["@d1/main/schema", "@d1/audit/schema"],
    exemptDirs: ["middleware"],
  },
];

ruleTester.run("schema-ownership with two schema paths", rule, {
  valid: [
    // Own domain in the first database
    {
      code: schemaImport("@d1/main/schema/users"),
      filename: "/project/src/users/repository.ts",
      options: twoDatabaseOptions,
    },

    // Own domain in the second database
    {
      code: schemaImport("@d1/audit/schema/users"),
      filename: "/project/src/users/repository.ts",
      options: twoDatabaseOptions,
    },

    // Exempt directory importing another domain from the second database
    {
      code: schemaImport("@d1/audit/schema/orders"),
      filename: "/project/src/middleware/handler.ts",
      options: twoDatabaseOptions,
    },

    // A database the list does not name is not checked
    {
      code: schemaImport("@d1/other/schema/orders"),
      filename: "/project/src/users/repository.ts",
      options: twoDatabaseOptions,
    },
  ],

  invalid: [
    // Another module's table from the second database
    {
      code: schemaImport("@d1/audit/schema/orders"),
      filename: "/project/src/users/repository.ts",
      options: twoDatabaseOptions,
      errors: [
        {
          messageId: "wrongDomain",
          data: {
            module: "users",
            schemaPath: "@d1/audit/schema",
            importPath: "@d1/audit/schema/orders",
          },
        },
      ],
    },

    // The first database is still checked beside the second
    {
      code: schemaImport("@d1/main/schema/orders"),
      filename: "/project/src/users/repository.ts",
      options: twoDatabaseOptions,
      errors: [
        {
          messageId: "wrongDomain",
          data: {
            module: "users",
            schemaPath: "@d1/main/schema",
            importPath: "@d1/main/schema/orders",
          },
        },
      ],
    },

    // A bare import of the second database's schema
    {
      code: schemaImport("@d1/audit/schema"),
      filename: "/project/src/users/repository.ts",
      options: twoDatabaseOptions,
      errors: [
        {
          messageId: "bareImportForbidden",
          data: {
            module: "users",
            schemaPath: "@d1/audit/schema",
            importPath: "@d1/audit/schema",
          },
        },
      ],
    },

    // Both databases in one file: each import is checked against its own path
    {
      code: [
        "import { profile } from '@d1/main/schema/users';",
        "import { item } from '@d1/audit/schema/orders';",
      ].join("\n"),
      filename: "/project/src/users/repository.ts",
      options: twoDatabaseOptions,
      errors: [
        {
          messageId: "wrongDomain",
          data: {
            module: "users",
            schemaPath: "@d1/audit/schema",
            importPath: "@d1/audit/schema/orders",
          },
        },
      ],
    },
  ],
});

// Re-exports reach another module's tables as an import does
ruleTester.run("schema-ownership on re-exports", rule, {
  valid: [
    {
      code: "export { profile } from '@d1/audit/schema/users';",
      filename: "/project/src/users/index.ts",
      options: twoDatabaseOptions,
    },
    {
      code: "export * from '@d1/main/schema/users';",
      filename: "/project/src/users/index.ts",
      options: twoDatabaseOptions,
    },
    // A local export has no source
    {
      code: "const value = 1;\nexport { value };",
      filename: "/project/src/users/index.ts",
      options: twoDatabaseOptions,
    },
  ],
  invalid: [
    {
      code: "export { item } from '@d1/audit/schema/orders';",
      filename: "/project/src/users/index.ts",
      options: twoDatabaseOptions,
      errors: [
        {
          messageId: "wrongDomain",
          data: {
            module: "users",
            schemaPath: "@d1/audit/schema",
            importPath: "@d1/audit/schema/orders",
          },
        },
      ],
    },
    {
      code: "export * from '@d1/main/schema/orders';",
      filename: "/project/src/users/index.ts",
      options: twoDatabaseOptions,
      errors: [
        {
          messageId: "wrongDomain",
          data: {
            module: "users",
            schemaPath: "@d1/main/schema",
            importPath: "@d1/main/schema/orders",
          },
        },
      ],
    },
    {
      code: "export * as audit from '@d1/audit/schema';",
      filename: "/project/src/users/index.ts",
      options: twoDatabaseOptions,
      errors: [
        {
          messageId: "bareImportForbidden",
          data: {
            module: "users",
            schemaPath: "@d1/audit/schema",
            importPath: "@d1/audit/schema",
          },
        },
      ],
    },
  ],
});

// Overlapping paths: the longest path an import starts with is the one it is checked against
ruleTester.run("schema-ownership with nested schema paths", rule, {
  valid: [
    {
      code: schemaImport("@d1/main/schema/users"),
      filename: "/project/src/users/repository.ts",
      options: [{ schemaPaths: ["@d1/main", "@d1/main/schema"] }],
    },
  ],
  invalid: [
    {
      code: schemaImport("@d1/main/schema/orders"),
      filename: "/project/src/users/repository.ts",
      options: [{ schemaPaths: ["@d1/main", "@d1/main/schema"] }],
      errors: [
        {
          messageId: "wrongDomain",
          data: {
            module: "users",
            schemaPath: "@d1/main/schema",
            importPath: "@d1/main/schema/orders",
          },
        },
      ],
    },
  ],
});

/** The one function of the tests' project that may use another module's tables. */
const LISTED = {
  file: "orders/repository.ts",
  function: "ordersWithBuyers",
  tables: ["users__profile"],
  reason: "one read for the order list",
};

describe("schema-ownership and the listed cross-module queries", () => {
  // Real directories: `users__x` in a string is a table only where `src/users/` exists
  const project = mkdtempSync(join(tmpdir(), "schema-ownership-"));
  for (const module of ["orders", "users"]) mkdirSync(join(project, "src", module), { recursive: true });
  afterAll(() => rmSync(project, { recursive: true, force: true }));

  const IMPORT = "import { profile } from '#schema/users';\n";
  const listedFn = (body: string) => `export async function ordersWithBuyers(db: Db) { ${body} }\n`;
  const USE = listedFn("return db.select().from(profile);");
  const RAW = listedFn("return db.all(sql`SELECT * FROM users__profile`);");
  const gone = "listedFunctionGone";

  it.each<[string, string, string[], string[], string?]>([
    // what, code, messages with no list, messages with the function listed, file
    ["an import of another module's table", IMPORT + USE, ["wrongDomain"], []],
    ["another module's table named in SQL", RAW, ["unlistedTable"], []],
    ["another module's table in a string", listedFn("return db.run('DELETE FROM users__profile');"), ["unlistedTable"], []],
    ["an arrow function", `${IMPORT}export const ordersWithBuyers = () => db.select().from(profile);`, ["wrongDomain"], []],
    ["a renamed import", "import { profile as p } from '#schema/users';\n" + listedFn("return p;"), ["wrongDomain"], []],
    ["the listed function gone", `${IMPORT}export function buyers() { return profile; }`, ["wrongDomain"], [gone, "unlistedTable"]],
    ["a second function using the table", `${IMPORT}${USE}function other() { return profile; }`, ["wrongDomain"], ["unlistedTable"]],
    ["a use outside any function", `${IMPORT}${USE}export const p = profile;`, ["wrongDomain"], ["unlistedTable"]],
    ["a table the entry does not name", "import { profile, auditLog } from '#schema/users';\n" + listedFn("return [profile, auditLog];"), ["wrongDomain"], ["unlistedTable"]],
    ["an SQL table the entry does not name", listedFn("return sql`SELECT * FROM users__profile, users__email`;"), ["unlistedTable", "unlistedTable"], ["unlistedTable"]],
    ["an import nothing uses", IMPORT + listedFn(""), ["wrongDomain"], ["unlistedTable"]],
    ["a namespace import", "import * as users from '#schema/users';\n" + listedFn("return users.profile;"), ["wrongDomain"], ["wrongDomain"]],
    ["a re-export", "export { profile } from '#schema/users';\n" + listedFn(""), ["wrongDomain"], ["wrongDomain"]],
    ["the bare schema", "import { profile } from '#schema';\n" + USE, ["bareImportForbidden"], ["bareImportForbidden"]],
    ["the listed function in another file", IMPORT + USE, ["wrongDomain"], ["wrongDomain"], "orders/other.ts"],
    ["its own table, in SQL", listedFn("return sql`SELECT * FROM orders__order`;"), [], []],
    ["a name no module owns", listedFn("return ['card__title', '__typename', 'x-users__profile'];"), [], []],
    ["a foreign key to another module's table", "import { profile } from '../users/schema.js';\nexport const order = t('orders__order', { user: text('user').references(() => profile.id) });", [], [], "orders/schema.ts"],
  ])("%s", (_what, code, unlisted, listed, file = LISTED.file) => {
    const lint = (crossModuleQueries: unknown[]) =>
      new Linter({ cwd: project })
        .verify(
          code,
          {
            files: ["**/*.ts"],
            languageOptions: { parser: tsParser },
            plugins: { local: { rules: { "schema-ownership": rule } } },
            rules: { "local/schema-ownership": ["error", { schemaPaths: ["#schema"], crossModuleQueries }] },
          },
          join(project, "src", file),
        )
        .map((message) => message.messageId ?? message.message);
    expect(lint([])).toEqual(unlisted);
    expect(lint([LISTED])).toEqual(listed);
  });
});

/** Lints one import in a module file with `options` as the rule's config; throws on a config ESLint refuses. */
function lintWith(options: unknown[]): Linter.LintMessage[] {
  return new Linter({ cwd: "/project" }).verify(
    schemaImport("@d1/main/schema/orders"),
    {
      files: ["**/*.ts"],
      plugins: { local: { rules: { "schema-ownership": rule } } },
      rules: { "local/schema-ownership": ["error", ...options] },
    },
    "/project/src/users/repository.ts",
  );
}

/** ESLint's own config-validation refusal, not a crash inside the rule that names it. */
const REFUSED = /^Key "rules": Key "local\/schema-ownership":\n\tValue .+ should /;

describe("schema-ownership options", () => {
  it("refuses the 3.x schemaPackage option", () => {
    expect(() => lintWith([{ schemaPackage: "@d1/main/schema" }])).toThrow(REFUSED);
  });

  it("refuses schemaPackage beside schemaPaths", () => {
    expect(() => lintWith([{ schemaPaths: ["@d1/main/schema"], schemaPackage: "@d1/main/schema" }])).toThrow(
      REFUSED,
    );
  });

  it("refuses the 4.x allowBareImport option", () => {
    expect(() => lintWith([{ schemaPaths: ["@d1/main/schema"], allowBareImport: ["billing"] }])).toThrow(REFUSED);
  });

  it.each([
    ["no table", { tables: [] }],
    ["a table with no module", { tables: ["profile"] }],
    ["no reason", { reason: "" }],
  ])("refuses a listed query with %s", (_name, change) => {
    const query = { ...LISTED, ...change };
    expect(() => lintWith([{ schemaPaths: ["@d1/main/schema"], crossModuleQueries: [query] }])).toThrow(REFUSED);
  });

  it("refuses a config with no schemaPaths", () => {
    expect(() => lintWith([])).toThrow(REFUSED);
    expect(() => lintWith([{ exemptDirs: ["middleware"] }])).toThrow(REFUSED);
  });

  it("refuses an empty schemaPaths list, which would check nothing", () => {
    expect(() => lintWith([{ schemaPaths: [] }])).toThrow(REFUSED);
  });

  it("refuses a schema path ending in a slash, which would misread a module's own import", () => {
    expect(() => lintWith([{ schemaPaths: ["@d1/main/schema/"] }])).toThrow(REFUSED);
  });

  it("refuses an empty schema path", () => {
    expect(() => lintWith([{ schemaPaths: [""] }])).toThrow(REFUSED);
  });

  it("accepts schemaPaths and reports through it", () => {
    expect(lintWith([{ schemaPaths: ["@d1/main/schema"] }]).map((m) => m.messageId)).toEqual(["wrongDomain"]);
  });
});
