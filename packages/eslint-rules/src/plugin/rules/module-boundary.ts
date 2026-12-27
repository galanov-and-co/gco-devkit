/**
 * ESLint rule: module-boundary
 *
 * Enforces barrel-only imports for cross-module access in a modulith architecture.
 * Files must import from `@/modules/{module}` (barrel), not deep paths like
 * `@/modules/{module}/components/Foo`. Intra-module relative imports are allowed.
 *
 * With `directComponents`, `.astro` and `.svelte` files are the exception: they are
 * imported from their own file, and no index file inside a module lists one, because
 * an index file loads the CSS of every component it lists.
 *
 * Covers: ImportDeclaration, ExportNamedDeclaration (re-exports),
 * ExportAllDeclaration (re-exports).
 */

import type { Rule } from "eslint";

import { basename, toPosix } from "../../utils/path.js";

const COMPONENT_FILE = /\.(astro|svelte)$/;
const INDEX_FILE = /^index\.[cm]?[jt]sx?$/;

interface Options {
  modulesDir: string;
  allowedInfraModules: string[];
  directComponents: boolean;
}

const rule: Rule.RuleModule = {
  meta: {
    type: "problem",
    docs: {
      description:
        "Enforce barrel-only imports for cross-module access in a modulith architecture",
      recommended: true,
    },
    schema: [
      {
        type: "object",
        properties: {
          modulesDir: {
            type: "string",
            description:
              'Directory name under src/ containing modules (default: "modules")',
          },
          allowedInfraModules: {
            type: "array",
            items: { type: "string" },
            description:
              "Infrastructure modules that any other module may depend on (via barrel imports only)",
          },
          directComponents: {
            type: "boolean",
            description:
              "Import .astro and .svelte files directly, and refuse them in a module's index files (default: false)",
          },
        },
        additionalProperties: false,
      },
    ],
    messages: {
      deepImport:
        "Use barrel import '{{barrel}}' instead of deep import '{{importPath}}'.",
      componentInIndex:
        "Remove '{{importPath}}' from this index file and import the component from its own file where it is used.",
    },
  },

  create(context: Rule.RuleContext): Rule.RuleListener {
    const options = (context.options[0] ?? {}) as Partial<Options>;
    const modulesDir = options.modulesDir ?? "modules";
    // allowedInfraModules accepted in schema for documentation/config but
    // barrel-only enforcement applies universally regardless of infra status.

    const directComponents = options.directComponents ?? false;

    // Build the prefix that identifies module imports: @/{modulesDir}/
    const modulePrefix = `@/${modulesDir}/`;

    const filename = toPosix(context.physicalFilename);
    const isModuleIndex =
      directComponents &&
      filename.includes(`/src/${modulesDir}/`) &&
      INDEX_FILE.test(basename(filename));

    /**
     * Shared check for any node with a source path (import or re-export).
     */
    function checkModulePath(node: Rule.Node, importPath: string): void {
      if (directComponents && COMPONENT_FILE.test(importPath)) {
        // A type is erased, so it loads no CSS.
        const { importKind, exportKind } = node as {
          importKind?: string;
          exportKind?: string;
        };
        const typeOnly = importKind === "type" || exportKind === "type";
        if (isModuleIndex && !typeOnly) {
          context.report({
            node,
            messageId: "componentInIndex",
            data: { importPath },
          });
        }
        return;
      }

      // Only inspect imports targeting @/{modulesDir}/
      if (!importPath.startsWith(modulePrefix)) return;

      // Extract the target module name and any remaining sub-path
      const afterPrefix = importPath.slice(modulePrefix.length);
      const slashIndex = afterPrefix.indexOf("/");

      // Bare barrel import: @/{modulesDir}/{module} (no slash after module name)
      if (slashIndex === -1) return;

      // There is a sub-path after the module name -- this is a deep import
      const targetModule = afterPrefix.slice(0, slashIndex);
      const subPath = afterPrefix.slice(slashIndex + 1);
      const barrel = `${modulePrefix}${targetModule}`;

      // @/modules/{module}/index is always a violation -- use bare barrel path
      if (subPath === "index") {
        context.report({
          node,
          messageId: "deepImport",
          data: { importPath, barrel },
        });
        return;
      }

      // Determine the importing file's module (if any)
      const physicalFilename = context.physicalFilename;
      if (!physicalFilename) return;

      const normalized = toPosix(physicalFilename);

      // Find src/ segment in the file path
      const srcIndex = normalized.lastIndexOf("/src/");
      if (srcIndex === -1) return;

      const afterSrc = normalized.slice(srcIndex + 5); // skip '/src/'

      // Check if the file is inside {modulesDir}/
      const modulesDirPrefix = `${modulesDir}/`;
      if (afterSrc.startsWith(modulesDirPrefix)) {
        // Case A: File is inside a module
        const afterModulesDir = afterSrc.slice(modulesDirPrefix.length);
        const moduleSlash = afterModulesDir.indexOf("/");
        const currentModule =
          moduleSlash === -1
            ? afterModulesDir
            : afterModulesDir.slice(0, moduleSlash);

        // Intra-module deep import -- allowed (but this case is already handled
        // because intra-module imports use relative paths, not @/ aliases.
        // However, even if someone uses @/modules/users/... inside users, we
        // skip if it's the same module)
        if (currentModule === targetModule) return;

        // Cross-module deep import -- report violation (barrel-only enforced
        // even for allowedInfraModules; the option only documents dependency
        // direction, not a barrel-enforcement exemption)
      }
      // Case B: File is outside modules -- always enforce barrel-only

      context.report({
        node,
        messageId: "deepImport",
        data: { importPath, barrel },
      });
    }

    return {
      ImportDeclaration(node) {
        const importPath = node.source.value;
        if (typeof importPath !== "string") return;
        checkModulePath(node, importPath);
      },

      ExportNamedDeclaration(node) {
        // Only re-exports have a source (e.g., export { Foo } from '...')
        if (!node.source) return;
        const importPath = node.source.value;
        if (typeof importPath !== "string") return;
        checkModulePath(node, importPath);
      },

      ExportAllDeclaration(node) {
        const importPath = node.source.value;
        if (typeof importPath !== "string") return;
        checkModulePath(node, importPath);
      },
    };
  },
};

export default rule;
