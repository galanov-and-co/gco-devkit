// The file environment's matrix: each method of `pi-durable`'s `ExecutionEnv` that Pi's tools call at the edge over
// every state a path can be in, as rows that say what the method answered (ok with its value, or the error's code)
// and what the files were afterwards.
// A row is measured the same way on any environment, so two environments are compared row by row:
// tests/workers/env-edge.cases.ts holds the edge environment to `pi-durable`'s Node one with it. Its own files it
// makes and reads back with `node:fs`, which in `workerd` keeps a name as it is given, so it runs there too.
import { BACKGROUND_CONTEXT, withAbortSignal } from '@earendil-works/chord/context';
import type { ExecutionEnv, FileInfo, Result } from '@earendil-works/pi-durable/env';
import {
  linkSync,
  lstatSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  readlinkSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';

const context = BACKGROUND_CONTEXT;
const aborted = withAbortSignal(AbortSignal.abort(), BACKGROUND_CONTEXT);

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

/** A path a link is in, or is under, in a way the states above have none of. */
export const LINK_STATES = [
  'linkToLinkToFile',
  'linkChainToFile',
  'underLinkToLinkToDir',
  'deepUnderLinkToDir',
  'underFileUnderLinkToDir',
  'linkLoop',
  'underLinkLoop',
] as const;

/** States of a link whose target is relative or holds `..`, which `workerd` keeps as its text, as Node does. */
export const TARGET_STATES = [
  'relativeLinkToFile',
  'relativeLinkUp',
  'linkPastLink',
  'relativeLinkPastLink',
  'relativeLinkFromDot',
  'linkThroughMissing',
] as const;
export type LinkState = (typeof LINK_STATES)[number] | (typeof TARGET_STATES)[number];

/** Puts `name` in `dir` into the link state `state`, and returns the path, relative to `dir`, that is in it. */
function placeLink(dir: string, name: string, state: LinkState): string {
  const at = `${dir}/${name}`;
  /** A directory behind a link, with a file beside it that the link's `..` reaches. */
  const pastLink = (): void => {
    mkdirSync(`${at}.other`);
    mkdirSync(`${at}.other/deep`);
    writeFileSync(`${at}.other/k.txt`, `${name} beside deep\n`);
    writeFileSync(`${dir}/k.txt`, `${name} beside the link\n`);
    symlinkSync(`${at}.other/deep`, `${at}.dl`);
  };
  switch (state) {
    case 'linkToLinkToFile':
      writeFileSync(`${at}.target`, `${name} target\n`);
      symlinkSync(`${at}.target`, `${at}.mid`);
      symlinkSync(`${at}.mid`, at);
      return name;
    case 'linkChainToFile':
      writeFileSync(`${at}.target`, `${name} target\n`);
      symlinkSync(`${at}.target`, `${at}.4`);
      for (const nth of [3, 2, 1]) symlinkSync(`${at}.${String(nth + 1)}`, `${at}.${String(nth)}`);
      symlinkSync(`${at}.1`, at);
      return name;
    case 'underLinkToLinkToDir':
      mkdirSync(`${at}.target`);
      writeFileSync(`${at}.target/inner.txt`, `${name} inner\n`);
      symlinkSync(`${at}.target`, `${at}.mid`);
      symlinkSync(`${at}.mid`, at);
      return `${name}/inner.txt`;
    case 'deepUnderLinkToDir':
      mkdirSync(`${at}.target`);
      mkdirSync(`${at}.target/sub`);
      writeFileSync(`${at}.target/sub/inner.txt`, `${name} inner\n`);
      symlinkSync(`${at}.target`, at);
      return `${name}/sub/inner.txt`;
    case 'underFileUnderLinkToDir':
      mkdirSync(`${at}.target`);
      writeFileSync(`${at}.target/inner.txt`, `${name} inner\n`);
      symlinkSync(`${at}.target`, at);
      return `${name}/inner.txt/child`;
    case 'linkLoop':
      symlinkSync(at, `${at}.back`);
      symlinkSync(`${at}.back`, at);
      return name;
    case 'underLinkLoop':
      symlinkSync(at, `${at}.back`);
      symlinkSync(`${at}.back`, at);
      return `${name}/child`;
    case 'relativeLinkToFile':
      writeFileSync(`${at}.target`, `${name} target\n`);
      symlinkSync(`${name}.target`, at);
      return name;
    case 'relativeLinkUp':
      writeFileSync(`${at}.target`, `${name} target\n`);
      mkdirSync(`${at}.in`);
      symlinkSync(`../${name}.target`, `${at}.in/link`);
      return `${name}.in/link`;
    case 'linkPastLink':
      pastLink();
      symlinkSync(`${at}.dl/../k.txt`, at);
      return name;
    case 'relativeLinkPastLink':
      pastLink();
      symlinkSync(`${name}.dl/../k.txt`, at);
      return name;
    case 'relativeLinkFromDot':
      writeFileSync(`${at}.target`, `${name} target\n`);
      symlinkSync(`./${name}.target`, at);
      return name;
    case 'linkThroughMissing':
      writeFileSync(`${at}.target`, `${name} target\n`);
      symlinkSync(`${at}.gone/../${name}.target`, at);
      return name;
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

/**
 * An entry's name, kind and path, and a file's size: a directory's and a link's size are the platform's own. `said`
 * writes the row's directory in the path as `<dir>`.
 */
const brief = (info: FileInfo): string =>
  `${info.name} ${info.kind}${info.kind === 'file' ? ` ${String(info.size)}` : ''} at ${info.path}`;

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
  fileInfo: async (env, path) => mapped(await env.fileInfo(path, context), brief),
  canonicalPath: (env, path) => env.canonicalPath(path, context),
  exists: (env, path) => env.exists(path, context),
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

const quoted = (value: unknown): string => JSON.stringify(value);

/**
 * Names a URL reads in its own way, each a file's whole name. `~` is left out: the Node environment reads it as the
 * home directory. A name holding `%` or `\` is refused by the edge environment by design
 * (tests/workers/env-edge.cases.ts, "a path holding % or \").
 */
const NAMES: readonly string[] = [
  ...[' ', ' a', 'a ', '\t', '\n', '#', '?', '...', 'a..', '\u007f'],
  ...['u\u0308', '日本', '😀', '"', "'", '<>', '{}', '^`|'],
];

/** The rows of a name of unusual characters, each name alone. */
function nameRows(): Row[] {
  const rows: Row[] = [];
  rows.push({
    key: 'writeFile: a NUL in the name',
    run: (env) => env.writeFile('a\0b', 'written', context),
  });

  for (const name of NAMES)
    rows.push({
      key: `a file named ${quoted(name)}`,
      run: async (env) => {
        const written = await env.writeFile(name, 'named', context);
        return mapped(written, async () => {
          const info = await env.fileInfo(name, context);
          const real = await env.canonicalPath(name, context);
          const text = await env.readTextFile(name, context);
          return [
            info.ok ? brief(info.value) : info.error.code,
            real.ok ? real.value : real.error.code,
            text.ok ? text.value : text.error.code,
          ];
        });
      },
    });

  rows.push({
    key: 'a link to a file named "a b ü.txt"',
    run: async (env, dir) => {
      writeFileSync(`${dir}/a b ü.txt`, 'named\n');
      symlinkSync(`${dir}/a b ü.txt`, `${dir}/link`);
      const real = await env.canonicalPath('link', context);
      const text = await env.readTextFile('link', context);
      return {
        ok: true,
        value: [real.ok ? real.value : real.error.code, text.ok ? text.value : text.error.code],
      };
    },
  });
  rows.push({
    key: 'a file named for each ASCII character',
    run: async (env) => {
      const names: string[] = [];
      for (let code = 1; code < 128; code += 1)
        if (![0x25, 0x2f, 0x5c].includes(code))
          names.push(`${String(code)} ${String.fromCharCode(code)}`);
      for (const name of names) {
        const written = await env.writeFile(name, name, context);
        if (!written.ok) return written;
      }
      const reads = await Promise.all(names.map((name) => env.readTextFile(name, context)));
      const wrong = names.filter((name, index) => {
        const read = reads[index]!;
        return !read.ok || read.value !== name;
      });
      return { ok: true, value: { written: names.length, wrong } };
    },
  });
  return rows;
}

/** The rows of a link state, for every one-path method over a chain and a loop, and a few over a target's form. */
function linkRows(): Row[] {
  const rows: Row[] = [];
  for (const state of LINK_STATES)
    for (const [name, call] of Object.entries(ONE_PATH))
      rows.push({
        key: `${name}: ${state}`,
        run: (env, dir) => call(env, placeLink(dir, 'a', state)),
      });
  for (const state of TARGET_STATES)
    for (const name of ['readTextFile', 'writeFile', 'fileInfo', 'canonicalPath'])
      rows.push({
        key: `${name}: ${state}`,
        run: (env, dir) => ONE_PATH[name]!(env, placeLink(dir, 'a', state)),
      });
  return rows;
}

function rowsOf(): Row[] {
  const rows: Row[] = [];
  for (const [name, call] of Object.entries(ONE_PATH))
    for (const state of STATES)
      rows.push({ key: `${name}: ${state}`, run: (env, dir) => call(env, place(dir, 'a', state)) });
  rows.push(...nameRows(), ...linkRows());
  rows.push({
    key: 'writeFile: a file with a hard link',
    run: (env, dir) => {
      writeFileSync(`${dir}/a`, 'a text\n');
      linkSync(`${dir}/a`, `${dir}/b`);
      return env.writeFile('a', 'written', context);
    },
  });

  // `~` is left out: the Node environment reads it as the home directory, which is the machine's own.
  // A `file:` URL is read as its path where Node's `fileURLToPath` reads it, and is an ordinary name where not.
  const urls = [
    ...['file:///x/a%20b', 'file://localhost/x/y', 'file:///x/a%25b', 'file:///x?q#h', 'file://'],
    ...[
      'file:///x/a%2Fb',
      'file:///x/a%2fb',
      'file://host/x',
      'file:///x/%E0%A4%A',
      'file:x',
      'FILE:///x',
    ],
  ];
  for (const path of ['', '.', 'a/', 'a//b/../c', '/x/', ...urls])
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
