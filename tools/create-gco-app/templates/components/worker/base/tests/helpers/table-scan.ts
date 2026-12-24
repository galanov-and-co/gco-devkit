/**
 * The scan behind the architecture test's table check (`architecture.ts`): every use of another module's table, by the
 * function around it, held to `tests/cross-module-queries.ts`. It parses each file with TypeScript, so it runs in
 * Node.js, at vitest config time.
 */
import { posix } from 'node:path';
import ts from 'typescript';

import type { CrossModuleQuery } from '../cross-module-queries.js';
import { moduleOf, type SourceFile } from './import-scan.js';

/** What the check reads. */
export interface TableScan {
  /** The source files of `src/`. */
  readonly files: readonly SourceFile[];
  /** The domain modules: the directories of `src/` that hold one. */
  readonly modules: ReadonlySet<string>;
  /** The import paths a module's tables are under: `@d1/main/schema`, and `#schema` in a host. */
  readonly schemaPaths: readonly string[];
  readonly queries: readonly CrossModuleQuery[];
}

/** One use of another module's table in a file; `within` is the top-level function around it, if any. */
interface TableUse {
  readonly table: string;
  readonly within: string | undefined;
}

/** A table name with case and underscores left out, so `users__auditLog` and `users__audit_log` are one. */
function tableKey(table: string): string {
  return table.replaceAll('_', '').toLowerCase();
}

/** The table a schema export names by convention: `auditLog` of `users` is `users__audit_log`. */
function tableOf(module: string, exported: string): string {
  const entity = exported.startsWith(`${module}__`) ? exported.slice(module.length + 2) : exported;
  return `${module}__${entity.replace(/([a-z0-9])([A-Z])/g, '$1_$2').toLowerCase()}`;
}

/** The functions a file declares at its top level, each with its node: `function f() {}` and `const f = () => {}`. */
function topLevelFunctions(source: ts.SourceFile): Map<ts.Node, string> {
  const functions = new Map<ts.Node, string>();
  for (const statement of source.statements) {
    if (ts.isFunctionDeclaration(statement) && statement.name !== undefined) {
      functions.set(statement, statement.name.text);
    }
    if (!ts.isVariableStatement(statement)) continue;
    for (const declaration of statement.declarationList.declarations) {
      const { name, initializer } = declaration;
      if (initializer === undefined || !ts.isIdentifier(name)) continue;
      if (ts.isArrowFunction(initializer) || ts.isFunctionExpression(initializer)) {
        functions.set(declaration, name.text);
      }
    }
  }
  return functions;
}

/** Whether `node` only names a member: `name` in `row.name`, `{ name: 1 }` or `{ name: string }`. */
function isMemberName(node: ts.Identifier): boolean {
  const { parent } = node;
  return (
    (ts.isPropertyAccessExpression(parent) ||
      ts.isPropertyAssignment(parent) ||
      ts.isPropertySignature(parent)) &&
    parent.name === node
  );
}

/** The module whose schema `specifier` imports in `file`, `'*'` for every module's, or `undefined` for no schema. */
function schemaOwner(specifier: string, file: string, scan: TableScan): string | undefined {
  // A host's schema files are also reached by a relative path, which only another schema file may use: a foreign key.
  if (specifier.startsWith('.')) {
    if (!scan.schemaPaths.includes('#schema') || file.endsWith('/schema.ts')) return undefined;
    const target = /^([^/]+)\/schema(?:\.[jt]s)?$/.exec(posix.join(posix.dirname(file), specifier));
    return target !== null && scan.modules.has(target[1]!) ? target[1] : undefined;
  }
  for (const schemaPath of scan.schemaPaths) {
    if (specifier === schemaPath) return '*';
    if (specifier.startsWith(`${schemaPath}/`)) return specifier.slice(schemaPath.length + 1);
  }
  return undefined;
}

/** The module specifier `node` imports or re-exports from, `import('…')` as a call or a type included. */
function specifierOf(node: ts.Node): string | undefined {
  let from: ts.Node | undefined;
  if (ts.isImportDeclaration(node) || ts.isExportDeclaration(node)) from = node.moduleSpecifier;
  else if (ts.isImportTypeNode(node) && ts.isLiteralTypeNode(node.argument)) {
    from = node.argument.literal;
  } else if (ts.isCallExpression(node) && node.expression.kind === ts.SyntaxKind.ImportKeyword) {
    from = node.arguments[0];
  }
  return from !== undefined && ts.isStringLiteralLike(from) ? from.text : undefined;
}

/** The names `node` imports one by one, or `undefined` when it takes the whole schema or passes tables on. */
function namedImports(node: ts.Node): readonly ts.ImportSpecifier[] | undefined {
  if (!ts.isImportDeclaration(node)) return undefined;
  const named = node.importClause?.namedBindings;
  return named !== undefined && ts.isNamedImports(named) ? named.elements : undefined;
}

/** Every use of another module's table in `file`, and the functions it declares. */
function readFile(
  file: SourceFile,
  scan: TableScan,
): { uses: readonly TableUse[]; functions: ReadonlySet<string> } {
  const own = moduleOf(file.path);
  const source = ts.createSourceFile(file.path, file.content, ts.ScriptTarget.Latest, true);
  const functions = topLevelFunctions(source);
  const uses: TableUse[] = [];
  /** The tables imported by name, by their name in the file. */
  const imported = new Map<string, string>();
  const used = new Set<string>();

  const visit = (node: ts.Node, around: string | undefined): void => {
    const within = around ?? functions.get(node);
    const specifier = specifierOf(node);
    if (specifier !== undefined) {
      const owner = schemaOwner(specifier, file.path, scan);
      if (owner !== undefined && owner !== own) {
        const names = owner === '*' || owner.includes('/') ? undefined : namedImports(node);
        if (names === undefined)
          uses.push({ table: `'${specifier}' as a whole`, within: undefined });
        for (const name of names ?? []) {
          imported.set(name.name.text, tableOf(owner, (name.propertyName ?? name.name).text));
        }
      }
      if (ts.isImportDeclaration(node)) return;
    }
    if (ts.isIdentifier(node) && imported.has(node.text) && !isMemberName(node)) {
      used.add(node.text);
      uses.push({ table: imported.get(node.text)!, within });
    }
    if (
      ts.isStringLiteralLike(node) ||
      ts.isTemplateHead(node) ||
      ts.isTemplateMiddleOrTemplateTail(node)
    ) {
      for (const [table, owner] of node.text.matchAll(/(?<![\w-])([a-z][\w-]*?)__([a-z]\w*)/gi)) {
        if (owner !== own && scan.modules.has(owner!)) uses.push({ table, within });
      }
    }
    ts.forEachChild(node, (child) => visit(child, within));
  };
  visit(source, undefined);

  for (const [name, table] of imported)
    if (!used.has(name)) uses.push({ table, within: undefined });
  return { uses, functions: new Set(functions.values()) };
}

/**
 * What breaks table ownership, one line each: a use of another module's table that `queries` does not list for the
 * function around it, and an entry of `queries` whose function is gone or does not use a table it names.
 */
export function tableProblems(scan: TableScan): string[] {
  const read = new Map(
    scan.files
      .filter((file) => moduleOf(file.path) !== '')
      .map((file) => [file.path, readFile(file, scan)]),
  );
  const entry = (file: string, name: string | undefined, table: string): string =>
    JSON.stringify([file, name, tableKey(table)]);
  const listed = new Set(
    scan.queries.flatMap((q) => q.tables.map((table) => entry(q.file, q.function, table))),
  );
  const used = new Set<string>();
  const problems = new Set<string>();
  for (const [file, { uses }] of read) {
    for (const { table, within } of uses) {
      const use = entry(file, within, table);
      used.add(use);
      if (!listed.has(use)) {
        problems.add(`src/${file}: ${within ?? 'the file'} uses ${table}`);
      }
    }
  }
  for (const query of scan.queries) {
    const name = `tests/cross-module-queries.ts: ${query.function} in src/${query.file}`;
    if (read.get(query.file)?.functions.has(query.function) !== true) {
      problems.add(`${name} is gone`);
      continue;
    }
    for (const table of query.tables) {
      if (!used.has(entry(query.file, query.function, table))) {
        problems.add(`${name} does not use ${table}`);
      }
    }
  }
  return [...problems];
}
