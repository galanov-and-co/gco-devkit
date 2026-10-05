// The core boundary scan (D18): reads each core file's syntax tree, so a name in a comment is not a violation and a
// name in a string or identifier is. Core files are `src/` outside the adapter folders, the declarations and the
// registries, which name adapters by design.
import fs from 'node:fs';
import path from 'node:path';
import ts from 'typescript';

export const VENDOR_SCOPES = [
  '@anthropic-ai',
  '@modelcontextprotocol',
  '@openai',
  '@earendil-works',
  '@fal-ai',
] as const;

/** The adapter folders' names: `harnesses/claude`, `harnesses/codex`, `harnesses/pi`, `providers/fal`. */
export const ADAPTER_NAMES = ['claude', 'codex', 'pi', 'fal'] as const;

const ADAPTER_FOLDERS = ['harnesses', 'providers'];
const EXCLUDED_FOLDERS = [...ADAPTER_FOLDERS, 'declarations'];
const ALLOWED_LIBRARY = 'typebox';

export type Rule = 'vendor-import' | 'adapter-folder' | 'library' | 'adapter-name';

export interface Violation {
  readonly file: string;
  readonly line: number;
  readonly rule: Rule;
  readonly detail: string;
}

/** The core files under `root`, sorted: every `.ts` file outside the adapter folders, declarations and registries. */
export function coreFiles(root: string): string[] {
  const files = fs.readdirSync(root, { recursive: true, encoding: 'utf8' });
  return files
    .filter((file) => file.endsWith('.ts'))
    .filter((file) => {
      const [top] = file.split(path.sep);
      if (top !== undefined && EXCLUDED_FOLDERS.includes(top)) return false;
      return !(path.dirname(file) === '.' && /^registry\..+\.ts$/.test(file));
    })
    .map((file) => path.join(root, file))
    .sort();
}

/** Scans every core file under `root`. */
export function scanTree(root: string): { scanned: string[]; violations: Violation[] } {
  const scanned = coreFiles(root);
  return { scanned, violations: scanned.flatMap((file) => scanFile(file, root)) };
}

/** One file's violations, in source order. `root` is the `src/` the file belongs to. */
export function scanFile(file: string, root: string): Violation[] {
  const source = ts.createSourceFile(
    file,
    fs.readFileSync(file, 'utf8'),
    ts.ScriptTarget.Latest,
    true,
  );
  const violations: Violation[] = [];
  const specifiers = new Set<ts.Node>();
  const report = (node: ts.Node, rule: Rule, detail: string): void => {
    const line = source.getLineAndCharacterOfPosition(node.getStart(source)).line + 1;
    violations.push({ file, line, rule, detail });
  };

  const specifier = (node: ts.Node | undefined): void => {
    if (node === undefined || !ts.isStringLiteralLike(node)) return;
    specifiers.add(node);
    const rule = classify(node.text, file, root);
    if (rule !== undefined) report(node, rule, node.text);
  };

  const visit = (node: ts.Node): void => {
    if (ts.isImportDeclaration(node) || ts.isExportDeclaration(node))
      specifier(node.moduleSpecifier);
    else if (
      ts.isImportEqualsDeclaration(node) &&
      ts.isExternalModuleReference(node.moduleReference)
    )
      specifier(node.moduleReference.expression);
    else if (ts.isImportTypeNode(node) && ts.isLiteralTypeNode(node.argument))
      specifier(node.argument.literal);
    else if (ts.isCallExpression(node) && isModuleCall(node)) specifier(node.arguments[0]);

    if (
      (ts.isStringLiteralLike(node) || ts.isTemplateLiteralToken(node)) &&
      !specifiers.has(node)
    ) {
      for (const name of namesInText(node.text))
        report(node, 'adapter-name', `'${name}' in a string`);
    } else if (ts.isIdentifier(node) || ts.isPrivateIdentifier(node)) {
      for (const name of namesInIdentifier(node.text))
        report(node, 'adapter-name', `'${name}' in identifier ${node.text}`);
    }
    ts.forEachChild(node, visit);
  };
  visit(source);
  return violations;
}

/** Every module specifier `file` names, in source order, whatever form names it. */
export function importsOf(file: string): string[] {
  const source = ts.createSourceFile(
    file,
    fs.readFileSync(file, 'utf8'),
    ts.ScriptTarget.Latest,
    true,
  );
  const found: string[] = [];
  const add = (node: ts.Node | undefined): void => {
    if (node !== undefined && ts.isStringLiteralLike(node)) found.push(node.text);
  };
  const visit = (node: ts.Node): void => {
    if (ts.isImportDeclaration(node) || ts.isExportDeclaration(node)) add(node.moduleSpecifier);
    else if (
      ts.isImportEqualsDeclaration(node) &&
      ts.isExternalModuleReference(node.moduleReference)
    )
      add(node.moduleReference.expression);
    else if (ts.isImportTypeNode(node) && ts.isLiteralTypeNode(node.argument))
      add(node.argument.literal);
    else if (ts.isCallExpression(node) && isModuleCall(node)) add(node.arguments[0]);
    ts.forEachChild(node, visit);
  };
  visit(source);
  return found;
}

function isModuleCall(node: ts.CallExpression): boolean {
  if (node.expression.kind === ts.SyntaxKind.ImportKeyword) return true;
  return ts.isIdentifier(node.expression) && node.expression.text === 'require';
}

function classify(spec: string, file: string, root: string): Rule | undefined {
  if (spec.startsWith('.')) {
    const [top] = path.relative(root, path.resolve(path.dirname(file), spec)).split(path.sep);
    return top !== undefined && ADAPTER_FOLDERS.includes(top) ? 'adapter-folder' : undefined;
  }
  if (spec.startsWith('node:')) return undefined;
  if (VENDOR_SCOPES.some((scope) => spec.startsWith(`${scope}/`))) return 'vendor-import';
  if (spec === ALLOWED_LIBRARY || spec.startsWith(`${ALLOWED_LIBRARY}/`)) return undefined;
  return 'library';
}

function namesInText(text: string): string[] {
  return ADAPTER_NAMES.filter((name) =>
    new RegExp(`(?<![a-z0-9])${name}(?![a-z0-9])`, 'i').test(text),
  );
}

function namesInIdentifier(identifier: string): string[] {
  const words = identifier
    .replace(/([a-z0-9])([A-Z])/g, '$1 $2')
    .replace(/([A-Z]+)([A-Z][a-z])/g, '$1 $2')
    .toLowerCase()
    .split(/[^a-z]+/);
  return ADAPTER_NAMES.filter((name) => words.includes(name));
}
