// What a consumer's tools resolve the package's name to, from package.json's `exports` and the built `dist/`
// (`pnpm build` comes first): TypeScript with and without the `workerd` condition, and Node. Wrangler's bundle of a
// Worker is `@galanov-and-co/agent-pi`'s tests/workers/bundle.integration.test.ts's. A Worker's project sets `customConditions: ["workerd"]` to be given
// the edge build's types, under which an import the edge build lacks fails to compile, not later at the bundle.
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import ts from 'typescript';
import { describe, expect, it } from 'vitest';

const PACKAGE = path.join(import.meta.dirname, '../..');
/** A file of the consumer's, in the package so that its name resolves to itself; it exists only for the compiler. */
const CONSUMER = path.join(PACKAGE, 'tests/integration/a-consumer.ts');

const bundler = { module: ts.ModuleKind.ESNext, moduleResolution: ts.ModuleResolutionKind.Bundler };
const node = { module: ts.ModuleKind.NodeNext, moduleResolution: ts.ModuleResolutionKind.NodeNext };
const WORKER = { ...bundler, customConditions: ['workerd'] };

function typesOf(name: string, options: ts.CompilerOptions): string | undefined {
  const found = ts.resolveModuleName(name, CONSUMER, options, ts.sys).resolvedModule;
  return found === undefined ? undefined : path.relative(PACKAGE, found.resolvedFileName);
}

/** The compiler's messages for a consumer file holding `source`. */
function compile(source: string, options: ts.CompilerOptions): string[] {
  const all = { ...options, noEmit: true, strict: true, skipLibCheck: true, types: [] };
  const host = ts.createCompilerHost(all);
  const fileExists = host.fileExists.bind(host);
  const readFile = host.readFile.bind(host);
  const getSourceFile = host.getSourceFile.bind(host);
  host.fileExists = (file) => file === CONSUMER || fileExists(file);
  host.readFile = (file) => (file === CONSUMER ? source : readFile(file));
  host.getSourceFile = (file, version, ...rest) =>
    file === CONSUMER
      ? ts.createSourceFile(file, source, version)
      : getSourceFile(file, version, ...rest);
  const program = ts.createProgram([CONSUMER], all, host);
  return ts
    .getPreEmitDiagnostics(program)
    .filter((diagnostic) => diagnostic.file?.fileName === CONSUMER)
    .map((diagnostic) => ts.flattenDiagnosticMessageText(diagnostic.messageText, '\n'));
}

/** A compile takes about two seconds alone and several times that on a loaded machine, past the default. */
const COMPILE_MS = 60_000;

describe('what the package’s name resolves to', () => {
  it('TypeScript under the workerd condition is given the edge build’s types', () => {
    expect(typesOf('@galanov-and-co/agent', WORKER)).toBe('dist/edge.d.ts');
    expect(typesOf('@galanov-and-co/agent/edge', WORKER)).toBe('dist/edge.d.ts');
  });

  it('TypeScript without it is given the server build’s, by a bundler’s resolution and by Node’s', () => {
    expect(typesOf('@galanov-and-co/agent', bundler)).toBe('dist/server.d.ts');
    expect(typesOf('@galanov-and-co/agent', node)).toBe('dist/server.d.ts');
    expect(typesOf('@galanov-and-co/agent/edge', node)).toBe('dist/edge.d.ts');
  });

  it(
    'a Worker’s import of what the edge build lacks fails to compile, and compiles for a server',
    () => {
      const source = [
        "import { createAgent, eventLogDir, RETRIES } from '@galanov-and-co/agent';",
        'export const used = [createAgent, eventLogDir, RETRIES];',
      ].join('\n');
      expect(compile(source, WORKER)).toEqual([
        "Module '\"@galanov-and-co/agent\"' has no exported member 'eventLogDir'.",
        "Module '\"@galanov-and-co/agent\"' has no exported member 'RETRIES'.",
      ]);
      expect(compile(source, bundler)).toEqual([]);
      expect(compile(source, node)).toEqual([]);
    },
    COMPILE_MS,
  );

  it(
    'a Worker’s import of what the edge build has compiles',
    () => {
      const source = [
        "import { builtin, createAgent, onEvent } from '@galanov-and-co/agent';",
        'export const used = [builtin, createAgent, onEvent];',
      ].join('\n');
      expect(compile(source, WORKER)).toEqual([]);
    },
    COMPILE_MS,
  );

  it(
    'the README’s models() example compiles for a consumer on the shared config, where an indexed read may be missing',
    () => {
      const readme = readFileSync(path.join(PACKAGE, 'README.md'), 'utf8');
      const example = /```typescript\n( *import \{ models \} from [^\n]+\n[\s\S]*?)\n *```/.exec(
        readme,
      )?.[1];
      expect(example?.split('\n')).toHaveLength(3);
      const lines = example!.split('\n').map((line) => line.replace(/^ {2}/, ''));
      const consumer = (body: readonly string[]): string =>
        [...body, "declare const agent: import('@galanov-and-co/agent').Agent;"].join('\n');
      const strict = { ...node, noUncheckedIndexedAccess: true };
      expect(compile(consumer(lines), strict)).toEqual([]);
      expect(compile(consumer(lines), { ...WORKER, noUncheckedIndexedAccess: true })).toEqual([]);
      // The same lines with the cell not guarded do not compile there: the flag is what the guard answers.
      const unguarded = lines.map((line) => line.replace(/^if \(\w+\) /, ''));
      expect(unguarded).not.toEqual(lines);
      expect(compile(consumer(unguarded), strict)).toHaveLength(1);
    },
    COMPILE_MS,
  );

  it('Node is given the server build', () => {
    expect(
      path.relative(PACKAGE, fileURLToPath(import.meta.resolve('@galanov-and-co/agent'))),
    ).toBe('dist/server.js');
    expect(
      path.relative(PACKAGE, fileURLToPath(import.meta.resolve('@galanov-and-co/agent/edge'))),
    ).toBe('dist/edge.js');
  });
});
