// The methods of Pi's environment that `pi-durable`'s own code calls, read from the installed package: the edge
// environment answers only those its tools call as the Node environment does (src/env-edge.ts), so a release whose
// code calls another fails here rather than in a Worker's run. Its environments, JSONL storage, codemode and testing
// kit are not read: a Worker's run keeps its transcripts in memory and loads no codemode.
import { readdirSync, readFileSync, realpathSync } from 'node:fs';
import { join, relative } from 'node:path';
import ts from 'typescript';
import { describe, expect, it } from 'vitest';

import { FAITHFUL } from '../workers/env-edge.cases.js';

const DIST = realpathSync(
  join(import.meta.dirname, '../../node_modules/@earendil-works/pi-durable/dist'),
);
const NOT_READ = ['env/', 'storage/jsonl/', 'codemode/', 'testing/'];
/** What the edge answers: the faithful methods, and `exec`, which only the `bash` tool calls, a tool the edge lacks. */
const ANSWERED: readonly string[] = [...FAITHFUL, 'exec'];

/** The method names of `ExecutionEnv`, the interfaces `FileSystem` and `Shell` it extends, as the package types them. */
function envMethods(): Set<string> {
  const file = join(DIST, 'env/index.d.ts');
  const source = ts.createSourceFile(file, readFileSync(file, 'utf8'), ts.ScriptTarget.Latest);
  const names = new Set<string>();
  for (const statement of source.statements)
    if (
      ts.isInterfaceDeclaration(statement) &&
      ['FileSystem', 'Shell'].includes(statement.name.text)
    )
      for (const member of statement.members)
        if (ts.isMethodSignature(member)) names.add(member.name.getText(source));
  return names;
}

interface Source {
  /** The file's path under `dist/`. */
  readonly path: string;
  readonly text: string;
}

/**
 * Each call of an environment method in `sources`, as `<path>: <method>`, in a file outside the directories not read.
 * A call is one on a receiver named `env` or `fs`, the names Pi's code gives an environment, `this.env` and
 * `api.env` among them.
 */
function envCalls(sources: readonly Source[], methods: ReadonlySet<string>): string[] {
  const calls: string[] = [];
  for (const { path, text } of sources) {
    if (NOT_READ.some((dir) => path.startsWith(dir))) continue;
    for (const [, method] of text.matchAll(/\b(?:env|fs)\??\.(\w+)\s*(?:\?\.)?\s*\(/g))
      if (methods.has(method!)) calls.push(`${path}: ${method!}`);
  }
  return calls;
}

/** The calls in `sources` of a method the edge does not answer as the Node environment does. */
const outside = (sources: readonly Source[], methods: ReadonlySet<string>): string[] =>
  envCalls(sources, methods).filter((call) => !ANSWERED.includes(call.split(': ')[1]!));

function installed(): Source[] {
  return readdirSync(DIST, { recursive: true, encoding: 'utf8' })
    .filter((path) => path.endsWith('.js'))
    .map((path) => ({
      path: relative(DIST, join(DIST, path)),
      text: readFileSync(join(DIST, path), 'utf8'),
    }));
}

describe('the environment methods pi-durable’s code calls', () => {
  const methods = envMethods();

  it('reads the interface’s methods from the package', () => {
    expect([...methods]).toEqual(expect.arrayContaining([...ANSWERED, 'flushDir', 'watch']));
  });

  it('calls none the edge does not answer as the Node environment does', () => {
    const sources = installed();
    expect(envCalls(sources, methods).length).toBeGreaterThan(0);
    expect(outside(sources, methods)).toEqual([]);
  });

  it('a call of another method fails the check, but in a directory that is not read', () => {
    const sources = [
      { path: 'tools/read.js', text: 'await env.readTextFile(path, context);' },
      { path: 'tools/list.js', text: 'const entries = await this.env.listDir(path, context);' },
      { path: 'harness/agent.js', text: 'await fs?.renameFile(from, to, context);' },
      { path: 'harness/flush.js', text: 'await env.flushDir?.(dir, context);' },
      { path: 'storage/jsonl/storage.js', text: 'await env.appendFile(path, line, context);' },
      { path: 'harness/tools.js', text: 'tools.remove(name);' },
    ];
    expect(outside(sources, methods)).toEqual([
      'tools/list.js: listDir',
      'harness/agent.js: renameFile',
      'harness/flush.js: flushDir',
    ]);
  });
});
