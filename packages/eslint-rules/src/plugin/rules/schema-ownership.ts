/**
 * ESLint rule: schema-ownership
 *
 * Enforces that modules only import from their own domain schema sub-path.
 * Convention: src/{module}/ files must import from @d1/main/schema/{module}.
 */

import type { Rule } from "eslint";

import { toPosix } from "../../utils/path.js";

interface Options {
  schemaPackage: string;
  allowBareImport?: string[];
  exemptDirs?: string[];
}

const rule: Rule.RuleModule = {
  meta: {
    type: "problem",
    docs: {
      description:
        "Enforce domain-scoped schema imports based on module directory",
      recommended: true,
    },
    schema: [
      {
        type: "object",
        properties: {
          schemaPackage: {
            type: "string",
            description:
              'Schema import prefix (e.g., "@d1/main/schema")',
          },
          allowBareImport: {
            type: "array",
            items: { type: "string" },
            description: "Modules allowed to use bare schema package import",
          },
          exemptDirs: {
            type: "array",
            items: { type: "string" },
            description: "Directory names exempt from ownership check",
          },
        },
        additionalProperties: false,
      },
    ],
    messages: {
      wrongDomain:
        "Module '{{module}}' must import from '{{schemaPackage}}/{{module}}', not '{{importPath}}'.",
      bareImportForbidden:
        "Module '{{module}}' must use domain-scoped import '{{schemaPackage}}/{{module}}' instead of bare '{{importPath}}'.",
    },
  },

  create(context: Rule.RuleContext): Rule.RuleListener {
    const options = (context.options[0] ?? {}) as Options;
    const schemaPackage = options.schemaPackage ?? "@d1/main/schema";
    const allowBareImport = new Set(options.allowBareImport ?? []);
    const exemptDirs = new Set(options.exemptDirs ?? []);

    return {
      ImportDeclaration(node) {
        const importPath = node.source.value;
        if (typeof importPath !== "string") return;

        // Only check imports that start with the schema package prefix
        if (!importPath.startsWith(schemaPackage)) return;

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

        // Check if this is a bare import (exactly matches schemaPackage)
        if (importPath === schemaPackage) {
          if (!allowBareImport.has(module)) {
            context.report({
              node,
              messageId: "bareImportForbidden",
              data: { module, schemaPackage, importPath },
            });
          }
          return;
        }

        // Extract domain from import sub-path
        const subPath = importPath.slice(schemaPackage.length + 1); // skip schemaPackage + '/'

        // Exact match: only `schemaPackage/module` is valid (not nested sub-paths like `schemaPackage/module/tables`)
        if (subPath !== module) {
          context.report({
            node,
            messageId: "wrongDomain",
            data: { module, schemaPackage, importPath },
          });
        }
      },
    };
  },
};

export default rule;
