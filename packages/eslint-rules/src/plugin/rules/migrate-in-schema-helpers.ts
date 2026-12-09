/**
 * ESLint rule: migrate-in-schema-helpers
 *
 * An object's first migration is what creates it, so only two places run Drizzle's migrator, both
 * module functions of the class shell, `src/object-shell.ts`: `createSchema()`, which
 * `createObject()` alone calls on an object not set up, and `upgradeSchema()`, which brings an
 * object already set up to the newest migration. A migrator call anywhere else could create an
 * object a stray call reached, or bring an erased one back. The rule flags, anywhere but directly
 * in those two functions of the shell:
 *   - a value read of `migrate` imported from a Drizzle migrator, `drizzle-orm/<driver>/migrator`,
 *     named, renamed (`{ migrate as run }`) or through a namespace, read (`migrator.migrate`) or
 *     destructured (`const { migrate } = migrator`);
 *   - a re-export of it, which would hand it to any module.
 * A type (`typeof migrate`) passes; a dynamic `import()` is not traced. Test files are exempt, so
 * the seeded upgrade test can call the migrator directly.
 *
 * Plain AST, no options: which files are host code is the host's lint config.
 */

import type { Rule, Scope } from 'eslint';

import { destructuredKey, isTypeQuery, propertyName } from '../../utils/ast.js';
import { enclosingModuleFunction, isShellFile, isTestFile } from '../../utils/durable-object.js';

/** Every Drizzle driver's migrator module; `drizzle-orm/migrator` itself holds no `migrate`. */
const MIGRATOR = /^drizzle-orm\/.+\/migrator$/;
const MIGRATE = 'migrate';
/** The two schema helpers of the class shell. */
const SCHEMA_HELPERS = new Set(['createSchema', 'upgradeSchema']);

type EsIdentifier = Extract<Rule.Node, { type: 'Identifier' }>;

function isMigrator(source: unknown): boolean {
  return typeof source === 'string' && MIGRATOR.test(source);
}

/** The name an import or export specifier names on the module side: `migrate` in `{ migrate as run }`. */
function moduleSideName(name: { type: string; name?: string; value?: unknown }): string | undefined {
  if (name.type === 'Identifier') return name.name;
  return typeof name.value === 'string' ? name.value : undefined;
}

/** Where a namespace binding gives up its `migrate`: `m.migrate`, `m['migrate']`, or `{ migrate }` destructured from it. */
function namespaceMigrateReads(identifier: EsIdentifier): Rule.Node[] {
  const parent = identifier.parent;
  if (parent.type === 'MemberExpression' && parent.object === identifier) {
    return propertyName(parent) === MIGRATE ? [parent] : [];
  }
  const pattern =
    parent.type === 'VariableDeclarator' && parent.init === identifier
      ? parent.id
      : parent.type === 'AssignmentExpression' && parent.right === identifier
        ? parent.left
        : undefined;
  if (pattern?.type !== 'ObjectPattern') return [];
  return pattern.properties.filter((property) => destructuredKey(property as Rule.Node) === MIGRATE) as Rule.Node[];
}

const rule: Rule.RuleModule = {
  meta: {
    type: 'problem',
    docs: {
      description: 'Drizzle\'s `migrate` only in the class shell\'s `createSchema()` and `upgradeSchema()`',
      recommended: false,
    },
    schema: [],
    messages: {
      migrate:
        'Only the class shell\'s `createSchema()` and `upgradeSchema()` run the migrator: an object\'s first migration creates it. Call `createObject()`; a set-up object upgrades itself on start.',
    },
  },

  create(context: Rule.RuleContext): Rule.RuleListener {
    if (isTestFile(context.filename)) return {};
    const inShell = isShellFile(context.filename);
    const { sourceCode } = context;

    function check(node: Rule.Node): void {
      const helper = enclosingModuleFunction(node);
      if (inShell && helper !== undefined && SCHEMA_HELPERS.has(helper)) return;
      context.report({ node, messageId: 'migrate' });
    }

    /** The migrator reads through `variable`, an import binding from a migrator module. */
    function migratorReads(variable: Scope.Variable): Rule.Node[] {
      const def = variable.defs[0];
      if (def?.type !== 'ImportBinding') return [];
      const declaration = def.parent as { source?: { value?: unknown } } | null;
      if (!isMigrator(declaration?.source?.value)) return [];
      const specifier = def.node as { type: string; imported?: { type: string; name?: string; value?: unknown } };
      const reads = variable.references
        .map((reference) => reference.identifier as EsIdentifier)
        .filter((identifier) => !isTypeQuery(identifier));
      if (specifier.type === 'ImportSpecifier' && specifier.imported) {
        return moduleSideName(specifier.imported) === MIGRATE ? reads : [];
      }
      // A namespace or default import: only its `migrate` member is the migrator, read (`m.migrate`) or
      // destructured (`const { migrate } = m`)
      return reads.flatMap((identifier) => namespaceMigrateReads(identifier));
    }

    return {
      'Program:exit'() {
        for (const scope of sourceCode.scopeManager.scopes) {
          for (const variable of scope.variables) {
            for (const node of migratorReads(variable)) check(node);
          }
        }
      },

      ExportNamedDeclaration(node) {
        if (!isMigrator(node.source?.value)) return;
        for (const specifier of node.specifiers) {
          if (moduleSideName(specifier.local) === MIGRATE) {
            context.report({ node: specifier, messageId: 'migrate' });
          }
        }
      },

      ExportAllDeclaration(node) {
        if (isMigrator(node.source.value)) context.report({ node, messageId: 'migrate' });
      },
    };
  },
};

export default rule;
