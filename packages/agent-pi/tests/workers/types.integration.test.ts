// What a consumer's tools resolve this package's name and the core's to, from each package.json's `exports` and the
// built `dist/` (`pnpm build` comes first, here and in the core): TypeScript with and without the `workerd`
// condition, and Node. Wrangler's bundle is tests/workers/bundle.integration.test.ts's. A Worker's project sets
// `customConditions: ["workerd"]` to be given both edge builds' types, under which `pi()` is the edge build's and
// `createAgent` takes it; the core's own names are its tests/integration/types.integration.test.ts's.
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import ts from 'typescript';
import { describe, expect, it } from 'vitest';

const PACKAGE = path.join(import.meta.dirname, '../..');
/** A file of the consumer's, in the package so that its name resolves to itself; it exists only for the compiler. */
const CONSUMER = path.join(PACKAGE, 'tests/workers/a-consumer.ts');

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

describe('what the two packages’ names resolve to', () => {
  it('TypeScript under the workerd condition is given the edge build’s types of both', () => {
    expect(typesOf('@galanov-and-co/agent-pi', WORKER)).toBe('dist/edge.d.ts');
    expect(typesOf('@galanov-and-co/agent-pi/edge', WORKER)).toBe('dist/edge.d.ts');
    expect(typesOf('@galanov-and-co/agent', WORKER)).toBe('../agent/dist/edge.d.ts');
    expect(typesOf('@galanov-and-co/agent/harness/edge', WORKER)).toBe(
      '../agent/dist/harnesses/kit.edge.d.ts',
    );
  });

  it('TypeScript without it is given the server build’s, by a bundler’s resolution and by Node’s', () => {
    for (const options of [bundler, node]) {
      expect(typesOf('@galanov-and-co/agent-pi', options)).toBe('dist/index.d.ts');
      expect(typesOf('@galanov-and-co/agent', options)).toBe('../agent/dist/server.d.ts');
    }
    expect(typesOf('@galanov-and-co/agent-pi/edge', node)).toBe('dist/edge.d.ts');
  });

  it(
    'a Worker and a server each compile createAgent on pi() as the two names give them',
    () => {
      const source = [
        "import { createAgent } from '@galanov-and-co/agent';",
        "import { pi } from '@galanov-and-co/agent-pi';",
        "export const agent = createAgent({ harnesses: { pi: pi({ auth: { provider: 'fal', apiKey: 'k' } }) } });",
      ].join('\n');
      expect(compile(source, WORKER)).toEqual([]);
      expect(compile(source, bundler)).toEqual([]);
      expect(compile(source, node)).toEqual([]);
    },
    COMPILE_MS,
  );

  it(
    'a harness given as its auth alone, as 0.3.0 took it, fails to compile',
    () => {
      const source = [
        "import { createAgent } from '@galanov-and-co/agent';",
        "export const agent = createAgent({ harnesses: { pi: { auth: { provider: 'fal', apiKey: 'k' } } } });",
      ].join('\n');
      for (const options of [WORKER, node]) {
        const said = compile(source, options);
        expect(said).toHaveLength(1);
        expect(said[0]).toContain("is missing the following properties from type 'BuiltHarness");
      }
    },
    COMPILE_MS,
  );

  it('Node is given the server build of both', () => {
    const resolved = (name: string): string =>
      path.relative(PACKAGE, fileURLToPath(import.meta.resolve(name)));
    expect(resolved('@galanov-and-co/agent-pi')).toBe('dist/index.js');
    expect(resolved('@galanov-and-co/agent-pi/edge')).toBe('dist/edge.js');
    expect(resolved('@galanov-and-co/agent')).toBe('../agent/dist/server.js');
  });
});
