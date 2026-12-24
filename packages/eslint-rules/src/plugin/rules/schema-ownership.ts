/**
 * ESLint rule: schema-ownership
 *
 * Enforces that a module uses only its own tables, unless a listed function
 * needs another module's.
 * Convention: src/{module}/ files must import from <schemaPath>/{module}, for
 * each schema path in `schemaPaths`: one per D1 database the worker binds
 * (e.g. "@d1/main/schema", "@d1/audit/schema"). Table names in strings
 * (`<module>__<table>`) are held to the same.
 */

import type { Rule } from "eslint";
import { statSync } from "node:fs";

import { unwrap } from "../../utils/ast.js";
import { toPosix } from "../../utils/path.js";

/** One function that may use the named tables of other modules. */
interface CrossModuleQuery {
  file: string;
  function: string;
  tables: string[];
  reason: string;
}

type ImportDeclaration = Extract<Rule.Node, { type: "ImportDeclaration" }>;

interface Options {
  schemaPaths: string[];
  crossModuleQueries?: CrossModuleQuery[];
  exemptDirs?: string[];
}

/** A file inside a module: `src/`'s path, the file's path under it and the module, its first directory. */
interface ModuleFile {
  src: string;
  path: string;
  module: string;
}

/** The module `filename` belongs to, or `undefined` for a file outside `src/` or directly in it. */
function moduleFile(filename: string): ModuleFile | undefined {
  const normalized = toPosix(filename);
  const srcIndex = normalized.lastIndexOf("/src/");
  if (srcIndex === -1) return undefined;
  const src = normalized.slice(0, srcIndex + 4);
  const path = normalized.slice(srcIndex + 5);
  const slashIndex = path.indexOf("/");
  return slashIndex === -1
    ? undefined
    : { src, path, module: path.slice(0, slashIndex) };
}

/** Whether `src/<name>/` exists: only then is `<name>__x` in a string another module's table. */
function isModule(src: string, name: string): boolean {
  return (
    statSync(`${src}/${name}`, { throwIfNoEntry: false })?.isDirectory() ===
    true
  );
}

/** The table a schema export names by convention: `auditLog` of `users` is `users__audit_log`. */
function tableOf(module: string, exported: string): string {
  const entity = exported.startsWith(`${module}__`)
    ? exported.slice(module.length + 2)
    : exported;
  return `${module}__${entity.replace(/([a-z0-9])([A-Z])/g, "$1_$2").toLowerCase()}`;
}

/** A table name with case and underscores left out, so `users__auditLog` and `users__audit_log` are one. */
function tableKey(table: string): string {
  return table.replaceAll("_", "").toLowerCase();
}

const FUNCTIONS = new Set(["ArrowFunctionExpression", "FunctionExpression"]);

/** The name of the function `node` declares at the top level of its file, if it does. */
function topLevelFunction(node: Rule.Node): string | undefined {
  const isTop = (parent: Rule.Node | null): boolean =>
    parent?.type === "Program" || parent?.type.startsWith("Export") === true;
  if (node.type === "FunctionDeclaration") {
    return isTop(node.parent) ? node.id.name : undefined;
  }
  if (
    node.type === "VariableDeclarator" &&
    node.id.type === "Identifier" &&
    FUNCTIONS.has(unwrap(node.init)?.type ?? "") &&
    isTop(node.parent.parent)
  ) {
    return node.id.name;
  }
  return undefined;
}

/** The top-level function `node` sits in, if any. */
function enclosingFunction(node: Rule.Node): string | undefined {
  for (let at: Rule.Node | null = node; at; at = at.parent) {
    const name = topLevelFunction(at);
    if (name !== undefined) return name;
  }
  return undefined;
}

/** A table name written in a string: `users__profile`. */
const TABLE_NAME = /(?<![\w-])([a-z][\w-]*?)__([a-z]\w*)/gi;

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
            crossModuleQueries: {
              type: "array",
              items: {
                type: "object",
                properties: {
                  file: { type: "string", minLength: 1 },
                  function: { type: "string", minLength: 1 },
                  tables: {
                    type: "array",
                    items: { type: "string", pattern: "^[^_].*__." },
                    minItems: 1,
                  },
                  reason: { type: "string", minLength: 1 },
                },
                required: ["file", "function", "tables", "reason"],
                additionalProperties: false,
              },
              description:
                "The functions that may use other modules' tables: each one's file under src/, its name, those tables and why",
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
      unlistedTable:
        "'{{table}}' is another module's table. Call that module's function, or name the table in this function's entry in the list of cross-module queries.",
      listedFunctionGone:
        "The list of cross-module queries names '{{name}}' in this file, which has no such top-level function. Correct or remove the entry.",
    },
  },

  create(context: Rule.RuleContext): Rule.RuleListener {
    const options = context.options[0] as Options;
    const schemaPaths = options.schemaPaths;
    const exemptDirs = new Set(options.exemptDirs ?? []);

    const file = moduleFile(context.physicalFilename);
    // A file directly in src/ belongs to no module
    if (file === undefined || exemptDirs.has(file.module)) return {};
    const { src, path, module } = file;

    const listed = (options.crossModuleQueries ?? []).filter(
      (query) => query.file === path,
    );
    const allowed = new Set(
      listed.flatMap((query) =>
        query.tables.map((table) => `${query.function} ${tableKey(table)}`),
      ),
    );
    const declared = new Set<string>();

    /** Reports `node` unless the function around it is listed with `table`. */
    function checkUse(node: Rule.Node, table: string): void {
      const name = enclosingFunction(node);
      if (name !== undefined && allowed.has(`${name} ${tableKey(table)}`)) {
        return;
      }
      context.report({ node, messageId: "unlistedTable", data: { table } });
    }

    /** Checks each use of the tables a listed file imports by name from `owner`'s schema. */
    function checkImported(node: ImportDeclaration, owner: string): boolean {
      const names = node.specifiers.map((specifier) =>
        specifier.type === "ImportSpecifier" &&
        specifier.imported.type === "Identifier"
          ? { specifier, table: tableOf(owner, specifier.imported.name) }
          : undefined,
      );
      if (names.length === 0 || names.includes(undefined)) return false;
      for (const { specifier, table } of names.filter((n) => n !== undefined)) {
        const uses = context.sourceCode
          .getDeclaredVariables(specifier)
          .flatMap((variable) => variable.references);
        for (const { identifier } of uses) {
          checkUse(identifier as Rule.Node, table);
        }
        if (uses.length === 0) checkUse(specifier as Rule.Node, table);
      }
      return true;
    }

    /** Checks one import or re-export whose source is `source`. */
    function check(node: Rule.Node, importPath: unknown): void {
      if (typeof importPath !== "string") return;

      // Only check imports that start with one of the schema paths
      const schemaPath = matchingSchemaPath(importPath, schemaPaths);
      if (schemaPath === undefined) return;

      const data = { module, schemaPath, importPath };
      if (importPath === schemaPath) {
        context.report({ node, messageId: "bareImportForbidden", data });
        return;
      }

      // Exact match: only `schemaPath/module` is valid (not nested sub-paths like `schemaPath/module/tables`)
      const owner = importPath.slice(schemaPath.length + 1);
      if (owner === module) return;
      if (
        listed.length > 0 &&
        node.type === "ImportDeclaration" &&
        !owner.includes("/") &&
        checkImported(node, owner)
      ) {
        return;
      }
      context.report({ node, messageId: "wrongDomain", data });
    }

    /** Checks the table names written in a string. */
    function checkText(node: Rule.Node, text: unknown): void {
      if (typeof text !== "string" || !text.includes("__")) return;
      for (const [table, owner] of text.matchAll(TABLE_NAME)) {
        if (owner !== undefined && owner !== module && isModule(src, owner)) {
          checkUse(node, table);
        }
      }
    }

    function declare(node: Rule.Node): void {
      const name = topLevelFunction(node);
      if (name !== undefined) declared.add(name);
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
      Literal(node) {
        checkText(node, node.value);
      },
      TemplateElement(node) {
        checkText(node, node.value.raw);
      },
      FunctionDeclaration: declare,
      VariableDeclarator: declare,
      "Program:exit"() {
        for (const query of listed) {
          if (declared.has(query.function)) continue;
          context.report({
            loc: { line: 1, column: 0 },
            messageId: "listedFunctionGone",
            data: { name: query.function },
          });
        }
      },
    };
  },
};

export default rule;
