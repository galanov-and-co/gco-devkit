// The file environment's matrix: every method of `pi-durable`'s `ExecutionEnv` over every state a path can be in, as
// rows that say what the method answered (ok with its value, or the error's code) and what the files were afterwards.
// A row is measured the same way on any environment, so two environments are compared row by row:
// tests/workers/env-edge.cases.ts holds the edge environment to `pi-durable`'s Node one with it. It uses `node:fs`
// alone, so it runs in `workerd` too.
import type { Context } from '@earendil-works/chord';
import { BACKGROUND_CONTEXT } from '@earendil-works/chord/context';
import type { ExecutionEnv, FileInfo, Result } from '@earendil-works/pi-durable/env';
import {
  lstatSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  readlinkSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';

const context = BACKGROUND_CONTEXT;
const aborted = { abortSignal: AbortSignal.abort(), value: () => undefined } as Context;

/** What a path can be when a method is called on it. */
export const STATES = [
  'missing',
  'file',
  'emptyDir',
  'fullDir',
  'linkToFile',
  'linkToEmptyDir',
  'linkToFullDir',
  'linkToMissing',
  'underFile',
  'underMissing',
  'underLinkToDir',
  'underLinkToFile',
  'underLinkToMissing',
] as const;
export type State = (typeof STATES)[number];

/** Puts `name` in `dir` into `state`, and returns the path, relative to `dir`, that is in it. */
function place(dir: string, name: string, state: State): string {
  const at = `${dir}/${name}`;
  switch (state) {
    case 'missing':
      return name;
    case 'file':
      writeFileSync(at, `${name} text\n`);
      return name;
    case 'emptyDir':
      mkdirSync(at);
      return name;
    case 'fullDir':
      mkdirSync(at);
      writeFileSync(`${at}/inner.txt`, `${name} inner\n`);
      return name;
    case 'linkToFile':
      writeFileSync(`${at}.target`, `${name} target\n`);
      symlinkSync(`${at}.target`, at);
      return name;
    case 'linkToEmptyDir':
      mkdirSync(`${at}.target`);
      symlinkSync(`${at}.target`, at);
      return name;
    case 'linkToFullDir':
      mkdirSync(`${at}.target`);
      writeFileSync(`${at}.target/inner.txt`, `${name} inner\n`);
      symlinkSync(`${at}.target`, at);
      return name;
    case 'linkToMissing':
      symlinkSync(`${at}.gone`, at);
      return name;
    case 'underFile':
      writeFileSync(`${at}.base`, `${name} base\n`);
      return `${name}.base/child`;
    case 'underMissing':
      return `${name}.none/child`;
    case 'underLinkToDir':
      mkdirSync(`${at}.target`);
      writeFileSync(`${at}.target/inner.txt`, `${name} inner\n`);
      symlinkSync(`${at}.target`, at);
      return `${name}/inner.txt`;
    case 'underLinkToFile':
      writeFileSync(`${at}.target`, `${name} target\n`);
      symlinkSync(`${at}.target`, at);
      return `${name}/child`;
    case 'underLinkToMissing':
      symlinkSync(`${at}.gone`, at);
      return `${name}/child`;
  }
}

/** Every entry under `dir`, by its path from it: a directory, a file with its text, or a link with its target. */
export function filesOf(dir: string, under = ''): Record<string, string> {
  const found: Record<string, string> = {};
  for (const name of readdirSync(`${dir}/${under}`).sort()) {
    const path = under === '' ? name : `${under}/${name}`;
    const stats = lstatSync(`${dir}/${path}`);
    if (stats.isSymbolicLink())
      found[path] = `link to ${readlinkSync(`${dir}/${path}`).replace(`${dir}/`, '')}`;
    else if (stats.isDirectory()) {
      found[path] = 'directory';
      // A directory that holds itself is cut short, and shows as one.
      if (path.split('/').length > 5) found[path] = 'directory, not read: too deep';
      else Object.assign(found, filesOf(dir, path));
    } else found[path] = `file ${JSON.stringify(readFileSync(`${dir}/${path}`, 'utf8'))}`;
  }
  return found;
}

type Answered = Result<unknown, { readonly code: string }>;

/** A result as one string: `ok`, `ok <value>`, or the error's code. */
function said(result: Answered, dir: string): string {
  if (!result.ok) return result.error.code;
  if (result.value === undefined) return 'ok';
  return `ok ${JSON.stringify(result.value).replaceAll(dir, '<dir>')}`;
}

/** An entry's name and kind, and a file's size: a directory's and a link's size are the platform's own. */
const brief = (info: FileInfo): string =>
  `${info.name} ${info.kind}${info.kind === 'file' ? ` ${String(info.size)}` : ''}`;

async function mapped<T>(
  result: Result<T, { readonly code: string }>,
  value: (found: T) => unknown,
): Promise<Answered> {
  return result.ok ? { ok: true, value: await value(result.value) } : result;
}

type Call = (env: ExecutionEnv, path: string) => Promise<Answered>;

/** Every method that takes one path, with each set of options that changes what it does. */
const ONE_PATH: Readonly<Record<string, Call>> = {
  readTextFile: (env, path) => env.readTextFile(path, context),
  readTextLines: (env, path) => env.readTextLines(path, undefined, context),
  readBinaryFile: async (env, path) =>
    mapped(await env.readBinaryFile(path, context), (bytes) => new TextDecoder().decode(bytes)),
  openTextLineReader: async (env, path) =>
    mapped(await env.openTextLineReader(path, context), async (reader) => {
      const line = await reader.readLine(context);
      await reader.close(context);
      return line.ok ? (line.value ?? 'no line') : `readLine ${line.error.code}`;
    }),
  openBinaryReader: async (env, path) =>
    mapped(await env.openBinaryReader(path, undefined, context), async (reader) => {
      const info = await reader.info(context);
      const read = await reader.read(0, 4, context);
      await reader.close(context);
      return [
        info.ok ? `${info.value.kind} ${String(info.value.size)}` : `info ${info.error.code}`,
        read.ok ? new TextDecoder().decode(read.value) : `read ${read.error.code}`,
      ];
    }),
  'openBinaryReader noFollow': async (env, path) =>
    mapped(await env.openBinaryReader(path, { noFollow: true }, context), async (reader) => {
      await reader.close(context);
      return 'opened';
    }),
  writeFile: (env, path) => env.writeFile(path, 'written', context),
  appendFile: (env, path) => env.appendFile(path, 'appended', context),
  truncateFile: (env, path) => env.truncateFile(path, 2, context),
  flushFile: (env, path) => env.flushFile(path, context),
  fileInfo: async (env, path) => mapped(await env.fileInfo(path, context), brief),
  listDir: async (env, path) =>
    mapped(await env.listDir(path, context), (entries) => entries.map(brief).sort()),
  openDirReader: async (env, path) =>
    mapped(await env.openDirReader(path, context), async (reader) => {
      const page = await reader.next(10, context);
      await reader.close(context);
      return page.ok
        ? { entries: page.value.entries.map(brief).sort(), done: page.value.done }
        : `next ${page.error.code}`;
    }),
  canonicalPath: (env, path) => env.canonicalPath(path, context),
  exists: (env, path) => env.exists(path, context),
  createDir: (env, path) => env.createDir(path, undefined, context),
  'createDir not recursive': (env, path) => env.createDir(path, { recursive: false }, context),
  remove: (env, path) => env.remove(path, undefined, context),
  'remove recursive': (env, path) => env.remove(path, { recursive: true }, context),
  'remove force': (env, path) => env.remove(path, { force: true }, context),
  'remove recursive force': (env, path) =>
    env.remove(path, { recursive: true, force: true }, context),
};

export interface Row {
  /** The row's name: the method, its options, and the state of each path. */
  readonly key: string;
  /** Makes the files in `dir`, an empty directory, and calls the method on `env`, which works in `dir`. */
  readonly run: (env: ExecutionEnv, dir: string) => Promise<Answered>;
}

export interface Measured {
  readonly answer: string;
  /** The files afterwards, or the word `unchanged` when the call left them as it found them. */
  readonly files: Readonly<Record<string, string>> | string;
}

function rowsOf(): Row[] {
  const rows: Row[] = [];
  for (const [name, call] of Object.entries(ONE_PATH))
    for (const state of STATES)
      rows.push({ key: `${name}: ${state}`, run: (env, dir) => call(env, place(dir, 'a', state)) });

  for (const from of STATES) {
    for (const to of STATES)
      rows.push({
        key: `renameFile: ${from} onto ${to}`,
        run: (env, dir) => {
          const source = place(dir, 'a', from);
          return env.renameFile(source, place(dir, 'b', to), context);
        },
      });
    rows.push({
      key: `renameFile: ${from} onto itself`,
      run: (env, dir) => {
        const path = place(dir, 'a', from);
        return env.renameFile(path, path, context);
      },
    });
  }
  rows.push({
    key: 'renameFile: fullDir into itself',
    run: (env, dir) => env.renameFile(place(dir, 'a', 'fullDir'), 'a/moved', context),
  });

  // `~` is left out: the Node environment reads it as the home directory, which is the machine's own.
  for (const path of ['', '.', 'a/', 'a//b/../c', '/x/'])
    rows.push({
      key: `absolutePath: ${JSON.stringify(path)}`,
      run: (env) => env.absolutePath(path, context),
    });
  for (const parts of [[], ['a', 'b'], ['a/', 'b/'], ['a', '..', '..', 'b'], ['/a/', '/b']])
    rows.push({
      key: `joinPath: ${JSON.stringify(parts)}`,
      run: (env) => env.joinPath(parts, context),
    });

  rows.push({
    key: 'createTempDir',
    run: async (env) =>
      mapped(await env.createTempDir('pre-', context), (path) => [
        lstatSync(path).isDirectory() ? 'a directory' : 'not a directory',
        path.slice(path.lastIndexOf('/') + 1).startsWith('pre-') ? 'prefixed' : 'not prefixed',
      ]),
  });
  rows.push({
    key: 'createTempFile',
    run: async (env) =>
      mapped(await env.createTempFile({ prefix: 'pre-', suffix: '.txt' }, context), (path) => {
        const name = path.slice(path.lastIndexOf('/') + 1);
        return [
          `file of ${String(lstatSync(path).size)}`,
          name.startsWith('pre-') && name.endsWith('.txt') ? 'named' : 'not named',
        ];
      }),
  });
  rows.push({
    key: 'exec: aborted',
    run: async (env) => mapped(await env.exec('true', undefined, aborted), () => 'ran'),
  });
  return rows;
}

export const ROWS: readonly Row[] = rowsOf();

/** Runs `row` in `dir`, a directory that does not exist yet, on the environment `make` gives for it. */
export async function measure(
  row: Row,
  dir: string,
  make: (cwd: string) => ExecutionEnv,
): Promise<Measured> {
  mkdirSync(dir, { recursive: true });
  // The files as the row's setup leaves them are not known before it runs: a twin directory gets the same setup.
  const twin = `${dir}.before`;
  mkdirSync(twin, { recursive: true });
  await row.run(NOTHING, twin).catch(() => undefined);
  const before = JSON.stringify(filesOf(twin));
  let answer: string;
  try {
    answer = said(await row.run(make(dir), dir), dir);
  } catch (error) {
    answer = `threw ${error instanceof Error ? error.name : typeof error}`;
  }
  const files = filesOf(dir);
  return { answer, files: JSON.stringify(files) === before ? 'unchanged' : files };
}

/** An environment whose every method does nothing: a row run on it only makes its files. */
const NOTHING = new Proxy(
  {},
  { get: () => (): Promise<Answered> => Promise.resolve({ ok: true, value: undefined }) },
) as ExecutionEnv;
