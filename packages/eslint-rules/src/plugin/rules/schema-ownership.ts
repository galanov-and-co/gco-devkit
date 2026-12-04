/**
 * ESLint rule: schema-ownership
 *
 * Enforces that modules only import (or re-export) from their own domain
 * schema sub-path.
 * Convention: src/{module}/ files must import from <schemaPath>/{module}, for
 * each schema path in `schemaPaths`: one per D1 database the worker binds
 * (e.g. "@d1/main/schema", "@d1/audit/schema").
 */

import type { Rule } from "eslint";

import { toPosix } from "../../utils/path.js";

interface Options {
  schemaPaths: string[];
  allowBareImport?: string[];
  exemptDirs?: string[];
}

/** The longest of `schemaPaths` that `importPath` starts with, or `undefined` when it starts with none. */
function matchingSchemaPath(
  importPath: string,
  schemaPaths: readonly string[],
): string | undefined {
  let match: string | undefined;
  for (const schemaPath of schemaPaths) {
    if (!importPath.startsWith(schemaPath)) continue;
    if (match === undefined || schemaPath.length > match.length)
      match = schemaPath;
  }
  return match;
}

const rule: Rule.RuleModule = {
  meta: {
    type: "problem",
    docs: {
      description:
        "Enforce domain-scoped schema imports based on module directory",
      recommended: true,
    },
    // The options object is required: a config with no schema path would check nothing.
    schema: {
      type: "array",
      minItems: 1,
      maxItems: 1,
      items: [
        {
          type: "object",
          properties: {
            schemaPaths: {
              type: "array",
              items: { type: "string", pattern: "[^/]$" },
              minItems: 1,
              description:
                'Schema import prefixes, one per bound database, with no trailing slash (e.g., ["@d1/main/schema", "@d1/audit/schema"])',
            },
            allowBareImport: {
              type: "array",
              items: { type: "string" },
              description:
                "Modules allowed to use a bare schema path import",
            },
            exemptDirs: {
              type: "array",
              items: { type: "string" },
              description: "Directory names exempt from ownership check",
            },
          },
          required: ["schemaPaths"],
          additionalProperties: false,
        },
      ],
    },
    messages: {
      wrongDomain:
        "Module '{{module}}' must import from '{{schemaPath}}/{{module}}', not '{{importPath}}'.",
      bareImportForbidden:
        "Module '{{module}}' must use domain-scoped import '{{schemaPath}}/{{module}}' instead of bare '{{importPath}}'.",
    },
  },

  create(context: Rule.RuleContext): Rule.RuleListener {
    const options = context.options[0] as Options;
    const schemaPaths = options.schemaPaths;
    const allowBareImport = new Set(options.allowBareImport ?? []);
    const exemptDirs = new Set(options.exemptDirs ?? []);

    /** Checks one import or re-export whose source is `source`. */
    function check(node: Rule.Node, importPath: unknown): void {
      if (typeof importPath !== "string") return;

      // Only check imports that start with one of the schema paths
      const schemaPath = matchingSchemaPath(importPath, schemaPaths);
      if (schemaPath === undefined) return;

      // Extract module name from file path
      const physicalFilename = context.physicalFilename;
      if (!physicalFilename) return;

      const normalized = toPosix(physicalFilename);

      // Find src/ segment and extract module directory
      const srcIndex = normalized.lastIndexOf("/src/");
      if (srcIndex === -1) return;

      const afterSrc = normalized.slice(srcIndex + 5); // skip '/src/'
      const slashIndex = afterSrc.indexOf("/");

      // File is directly in src/ (no module subdirectory) -- skip
      if (slashIndex === -1) return;

      const module = afterSrc.slice(0, slashIndex);

      // Skip exempt directories
      if (exemptDirs.has(module)) return;

      // Check if this is a bare import (exactly matches the schema path)
      if (importPath === schemaPath) {
        if (!allowBareImport.has(module)) {
          context.report({
            node,
            messageId: "bareImportForbidden",
            data: { module, schemaPath, importPath },
          });
        }
        return;
      }

      // Extract domain from import sub-path
      const subPath = importPath.slice(schemaPath.length + 1); // skip schemaPath + '/'

      // Exact match: only `schemaPath/module` is valid (not nested sub-paths like `schemaPath/module/tables`)
      if (subPath !== module) {
        context.report({
          node,
          messageId: "wrongDomain",
          data: { module, schemaPath, importPath },
        });
      }
    }

    return {
      ImportDeclaration(node) {
        check(node, node.source.value);
      },
      // `export { … } from` and `export * from` reach the tables as an import does
      ExportNamedDeclaration(node) {
        if (node.source) check(node, node.source.value);
      },
      ExportAllDeclaration(node) {
        check(node, node.source.value);
      },
    };
  },
};

export default rule;
