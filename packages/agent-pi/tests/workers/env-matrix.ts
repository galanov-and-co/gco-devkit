// The file environment's matrix: every method of `pi-durable`'s `ExecutionEnv` over every state a path can be in, as
// rows that say what the method answered (ok with its value, or the error's code) and what the files were afterwards.
// A row is measured the same way on any environment, so two environments are compared row by row:
// tests/workers/env-edge.cases.ts holds the edge environment to `pi-durable`'s Node one with it. Its own files it
// makes and reads back by spelled name (tests/workers/spelled-fs.ts), so it runs in `workerd` too.
import type { Context } from '@earendil-works/chord';
import { BACKGROUND_CONTEXT } from '@earendil-works/chord/context';
import type { ExecutionEnv, FileInfo, Result } from '@earendil-works/pi-durable/env';

import {
  chmodSync,
  linkSync,
  lstatSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  readlinkSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from '../../../agent/tests/workers/spelled-fs.js';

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

/**
 * States of a link whose target is relative or holds `..`. `workerd` resolves such a target when the link is made
 * (src/env-edge.ts says how), so these states cannot be made there as they are on Node:
 * tests/workers/env-matrix.workerd.json records what the same setup gives in `workerd`.
 */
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
    } else found[path] = `file ${JSON.stringify(readFileSync(`${dir}/${path}`))}`;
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

/** What a row read of a temporary path its call made, with the path removed: a directory, or a file's own. */
function readThenRemoved(path: string, read: (path: string) => string[]): string[] {
  const isFile = lstatSync(path).isFile();
  try {
    return read(path);
  } finally {
    rmSync(isFile ? path.slice(0, path.lastIndexOf('/')) : path, { recursive: true });
  }
}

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

const quoted = (value: unknown): string => JSON.stringify(value);

/** Two spellings of a name that `workerd`'s `node:fs` reads as one entry, and Node as two. */
const SPELLINGS: readonly (readonly [string, string])[] = [
  ['a b.txt', 'a%20b.txt'],
  ['ü.txt', '%C3%BC.txt'],
  ['a.txt', '%61.txt'],
  ['q?x.txt', 'q%3Fx.txt'],
  ['t\tx.txt', 'tx.txt'],
  ['100%.txt', '100%25.txt'],
  ['a\\b.txt', 'a%5Cb.txt'],
];

/**
 * Names a URL reads in its own way, each a file's whole name. `~` is left out: the Node environment reads it as the
 * home directory.
 */
const NAMES: readonly string[] = [
  ...['%', '%41', '%2e', '%2e%2e', '.%2e', '%252e', '%2F', '%5C', '%25', '%2520', '%zz', '%c3%bc'],
  ...['\\', 'a\\b', ' ', ' a', 'a ', '\t', '\n', '#', '?', '...', 'a..', '\u007f'],
  ...['u\u0308', '日本', '😀', '%C3%BC', '%E2%82', '"', "'", '<>', '{}', '^`|'],
];

/** The rows of one name for one entry: each spelling beside the other, and each name alone. */
function nameRows(): Row[] {
  const rows: Row[] = [];
  const both = (dir: string, there: string, other: string): void => {
    writeFileSync(`${dir}/${there}`, 'there\n');
    writeFileSync(`${dir}/${other}`, 'other\n');
  };
  for (const pair of SPELLINGS)
    for (const [there, other] of [pair, [pair[1], pair[0]] as const]) {
      const names = `${quoted(other)} beside ${quoted(there)}`;
      const alone = (run: (env: ExecutionEnv) => Promise<Answered>): Row['run'] => {
        return (env, dir) => {
          writeFileSync(`${dir}/${there}`, 'there\n');
          return run(env);
        };
      };
      rows.push(
        { key: `readTextFile: ${names}`, run: alone((env) => env.readTextFile(other, context)) },
        { key: `exists: ${names}`, run: alone((env) => env.exists(other, context)) },
        { key: `writeFile: ${names}`, run: alone((env) => env.writeFile(other, 'other', context)) },
        { key: `remove: ${names}`, run: alone((env) => env.remove(other, undefined, context)) },
        {
          key: `renameFile: ${quoted(there)} onto ${quoted(other)}`,
          run: alone((env) => env.renameFile(there, other, context)),
        },
        {
          key: `renameFile: ${quoted(there)} onto ${quoted(other)}, both there`,
          run: (env, dir) => {
            both(dir, there, other);
            return env.renameFile(there, other, context);
          },
        },
        {
          key: `listDir: ${quoted(there)} and ${quoted(other)}`,
          run: async (env, dir) => {
            both(dir, there, other);
            return mapped(await env.listDir('.', context), (entries) => entries.map(brief).sort());
          },
        },
      );
    }

  for (const [from, into] of [
    ['a', '%61/inner'],
    ['a', 'a/%2e/inner'],
    ['a', 'a/%2e%2e/a/inner'],
    ['a', 'a\\inner'],
    ['a b', 'a%20b/inner'],
  ] as const)
    rows.push({
      key: `renameFile: fullDir ${quoted(from)} onto ${quoted(into)}`,
      run: (env, dir) => env.renameFile(place(dir, from, 'fullDir'), into, context),
    });

  rows.push({
    key: 'readTextFile: "sub/%2e%2e/k"',
    run: (env, dir) => {
      mkdirSync(`${dir}/sub`);
      writeFileSync(`${dir}/k`, 'above\n');
      writeFileSync(`${dir}/sub/k`, 'in sub\n');
      return env.readTextFile('sub/%2e%2e/k', context);
    },
  });
  rows.push({
    key: 'writeFile: "%2e%2e/x", and absolutePath of it',
    run: async (env) => {
      const written = await env.writeFile('%2e%2e/x', 'written', context);
      return mapped(written, async () => (await env.absolutePath('%2e%2e/x', context)).ok);
    },
  });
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
          const listed = await env.listDir('.', context);
          const info = await env.fileInfo(name, context);
          const real = await env.canonicalPath(name, context);
          const text = await env.readTextFile(name, context);
          return [
            listed.ok ? listed.value.map(brief) : listed.error.code,
            info.ok ? brief(info.value) : info.error.code,
            real.ok ? real.value : real.error.code,
            text.ok ? text.value : text.error.code,
          ];
        });
      },
    });

  rows.push({
    key: 'a link to a file named "a b%20.txt"',
    run: async (env, dir) => {
      writeFileSync(`${dir}/a b%20.txt`, 'named\n');
      symlinkSync(`${dir}/a b%20.txt`, `${dir}/link`);
      const real = await env.canonicalPath('link', context);
      const moved = await env.renameFile('link', 'moved', context);
      return mapped(moved, async () => {
        const text = await env.readTextFile('moved', context);
        return [real.ok ? real.value : real.error.code, text.ok ? text.value : text.error.code];
      });
    },
  });
  rows.push({
    key: 'a file named for each ASCII character',
    run: async (env) => {
      const names: string[] = [];
      for (let code = 1; code < 128; code += 1)
        if (code !== 0x2f) names.push(`${String(code)} ${String.fromCharCode(code)}`);
      for (const name of names) {
        const written = await env.writeFile(name, name, context);
        if (!written.ok) return written;
      }
      const reads = await Promise.all(names.map((name) => env.readTextFile(name, context)));
      const wrong = names.filter((name, index) => {
        const read = reads[index]!;
        return !read.ok || read.value !== name;
      });
      return mapped(await env.listDir('.', context), (entries) => ({
        listed: entries.length,
        unlisted: names.filter((name) => !entries.some((entry) => entry.name === name)),
        wrong,
      }));
    },
  });

  rows.push({
    key: 'createTempDir: a prefix with a space and an escape',
    run: async (env) =>
      mapped(await env.createTempDir('a b%20-', context), (made) =>
        readThenRemoved(made, (path) => [
          lstatSync(path).isDirectory() ? 'a directory' : 'not a directory',
          path.slice(path.lastIndexOf('/') + 1).startsWith('a b%20-') ? 'prefixed' : 'not prefixed',
        ]),
      ),
  });
  rows.push({
    key: 'createTempFile: a prefix and a suffix with a space and an escape',
    run: async (env) =>
      mapped(await env.createTempFile({ prefix: 'a b%20-', suffix: ' %41.txt' }, context), (made) =>
        readThenRemoved(made, (path) => {
          const name = path.slice(path.lastIndexOf('/') + 1);
          return [
            `file of ${String(lstatSync(path).size)}`,
            name.startsWith('a b%20-') && name.endsWith(' %41.txt') ? 'named' : 'not named',
          ];
        }),
      ),
  });
  return rows;
}

/**
 * The rows of two names the file system holds as one entry, which a spelling does not show: a name in another case
 * on a file system that ignores case, and a hard link.
 */
function identityRows(): Row[] {
  const linked = (dir: string): void => {
    writeFileSync(`${dir}/a`, 'a text\n');
    linkSync(`${dir}/a`, `${dir}/b`);
  };
  return [
    {
      key: 'renameFile: file onto its name in another case',
      run: (env, dir) => {
        writeFileSync(`${dir}/name.txt`, 'text\n');
        return env.renameFile('name.txt', 'NAME.txt', context);
      },
    },
    {
      key: 'renameFile: emptyDir onto its name in another case',
      run: (env, dir) => {
        mkdirSync(`${dir}/name`);
        return env.renameFile('name', 'NAME', context);
      },
    },
    {
      key: 'renameFile: fullDir into itself under its name in another case',
      run: (env, dir) => env.renameFile(place(dir, 'name', 'fullDir'), 'NAME/inner', context),
    },
    {
      key: 'renameFile: file onto its hard link',
      run: (env, dir) => {
        linked(dir);
        return env.renameFile('a', 'b', context);
      },
    },
    {
      key: 'writeFile: a file with a hard link',
      run: (env, dir) => {
        linked(dir);
        return env.writeFile('a', 'written', context);
      },
    },
  ];
}

/** The rows of the link states: every one-path method over a chain and a loop, and a few over a target's form. */
function linkRows(): Row[] {
  const rows: Row[] = [];
  const renames = (state: LinkState): void => {
    rows.push(
      {
        key: `renameFile: ${state} onto missing`,
        run: (env, dir) => env.renameFile(placeLink(dir, 'a', state), 'b', context),
      },
      {
        key: `renameFile: file onto ${state}`,
        run: (env, dir) =>
          env.renameFile(place(dir, 'b', 'file'), placeLink(dir, 'a', state), context),
      },
    );
  };
  for (const state of LINK_STATES) {
    for (const [name, call] of Object.entries(ONE_PATH))
      rows.push({
        key: `${name}: ${state}`,
        run: (env, dir) => call(env, placeLink(dir, 'a', state)),
      });
    renames(state);
  }
  const methods = [
    'readTextFile',
    'writeFile',
    'appendFile',
    'fileInfo',
    'canonicalPath',
    'remove',
  ];
  for (const state of TARGET_STATES) {
    for (const name of methods)
      rows.push({
        key: `${name}: ${state}`,
        run: (env, dir) => ONE_PATH[name]!(env, placeLink(dir, 'a', state)),
      });
    renames(state);
    rows.push({
      key: `renameFile: ${state} into another directory, and a read through it`,
      run: async (env, dir) => {
        const link = placeLink(dir, 'a', state);
        mkdirSync(`${dir}/far`);
        const moved = await env.renameFile(link, 'far/moved', context);
        return mapped(moved, async () => {
          const read = await env.readTextFile('far/moved', context);
          return read.ok ? read.value : read.error.code;
        });
      },
    });
  }
  rows.push({
    key: 'renameFile: fullDir onto a path through a link that goes into it by a missing directory and back',
    run: (env, dir) => {
      const source = place(dir, 'a', 'fullDir');
      symlinkSync(`${dir}/a/gone/..`, `${dir}/l`);
      return env.renameFile(source, 'l/x', context);
    },
  });
  return rows;
}

/** The path of the entry named `tmp` in `entries`, and how many paths begin with two separators. */
const atRoot = (entries: readonly FileInfo[]): unknown => ({
  tmp: entries.find((entry) => entry.name === 'tmp')?.path,
  doubled: entries.filter((entry) => entry.path.startsWith('//')).length,
});

/** The states a source can be in when the directory it is in is closed to writing, and what it moves onto. */
const CLOSED: readonly (readonly [State, State])[] = [
  ['file', 'file'],
  ['file', 'missing'],
  ['linkToFile', 'file'],
  ['linkToFile', 'missing'],
  ['fullDir', 'emptyDir'],
  ['fullDir', 'missing'],
];

/**
 * The rows of a source that cannot be moved, since its directory is closed to writing: the destination must be as
 * it was. A superuser writes there all the same, and `workerd` keeps no permissions, so the answer is the machine's.
 */
function closedRows(): Row[] {
  return CLOSED.map(([from, to]) => ({
    key: `renameFile: ${from} in a directory closed to writing onto ${to}`,
    run: async (env, dir) => {
      mkdirSync(`${dir}/closed`);
      const source = place(`${dir}/closed`, 'a', from);
      const destination = place(dir, 'b', to);
      chmodSync(`${dir}/closed`, 0o555);
      try {
        return await env.renameFile(`closed/${source}`, destination, context);
      } finally {
        // Open again, so the test can read the directory and remove it.
        chmodSync(`${dir}/closed`, 0o755);
      }
    },
  }));
}

/**
 * The rows of a move onto a path whose directory is closed to writing: nothing moves. The machine answers as for
 * `closedRows`.
 */
function closedDestinationRows(): Row[] {
  return CLOSED.map(([from, to]) => ({
    key: `renameFile: ${from} onto ${to} in a directory closed to writing`,
    run: async (env, dir) => {
      const source = place(dir, 'a', from);
      mkdirSync(`${dir}/closed`);
      const destination = place(`${dir}/closed`, 'b', to);
      chmodSync(`${dir}/closed`, 0o555);
      try {
        return await env.renameFile(source, `closed/${destination}`, context);
      } finally {
        chmodSync(`${dir}/closed`, 0o755);
      }
    },
  }));
}

/** A page of a directory reader holds this many entries in the paging rows. */
const PAGE = 3;

/**
 * The rows of a directory read page by page until the reader says it is done: how many entries each page held and
 * what it said, for a directory of no entry, of one page exactly, and of one entry more.
 */
function pagingRows(): Row[] {
  return [0, PAGE, PAGE + 1].map((entries) => ({
    key: `openDirReader: a directory of ${String(entries)} entries, by pages of ${String(PAGE)}`,
    run: async (env, dir) => {
      mkdirSync(`${dir}/d`);
      for (let index = 0; index < entries; index += 1)
        writeFileSync(`${dir}/d/f${String(index)}`, 'x');
      return mapped(await env.openDirReader('d', context), async (reader) => {
        const pages: string[] = [];
        // One page more than any reader needs, so a reader that never ends shows as its last page not done.
        for (let asked = 0; asked < 4; asked += 1) {
          const page = await reader.next(PAGE, context);
          if (!page.ok) {
            pages.push(`next ${page.error.code}`);
            break;
          }
          pages.push(`${String(page.value.entries.length)} ${page.value.done ? 'done' : 'more'}`);
          if (page.value.done) break;
        }
        await reader.close(context);
        return pages;
      });
    },
  }));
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

  rows.push({
    key: 'renameFile: fullDir onto a path under a missing directory in itself',
    run: (env, dir) => env.renameFile(place(dir, 'a', 'fullDir'), 'a/missing/x', context),
  });
  rows.push(...nameRows(), ...identityRows(), ...linkRows(), ...closedRows());
  rows.push(...closedDestinationRows(), ...pagingRows());

  // The root directory is the machine's own, so the rows say only how an entry's path is built.
  rows.push({
    key: 'listDir: the root directory',
    run: async (env) => mapped(await env.listDir('/', context), atRoot),
  });
  rows.push({
    key: 'openDirReader: the root directory',
    run: async (env) =>
      mapped(await env.openDirReader('/', context), async (reader) => {
        const page = await reader.next(1000, context);
        await reader.close(context);
        return page.ok ? atRoot(page.value.entries) : `next ${page.error.code}`;
      }),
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
    key: 'createTempDir',
    run: async (env) =>
      mapped(await env.createTempDir('pre-', context), (made) =>
        readThenRemoved(made, (path) => [
          lstatSync(path).isDirectory() ? 'a directory' : 'not a directory',
          path.slice(path.lastIndexOf('/') + 1).startsWith('pre-') ? 'prefixed' : 'not prefixed',
        ]),
      ),
  });
  rows.push({
    key: 'createTempFile',
    run: async (env) =>
      mapped(await env.createTempFile({ prefix: 'pre-', suffix: '.txt' }, context), (made) =>
        readThenRemoved(made, (path) => {
          const name = path.slice(path.lastIndexOf('/') + 1);
          return [
            `file of ${String(lstatSync(path).size)}`,
            name.startsWith('pre-') && name.endsWith('.txt') ? 'named' : 'not named',
          ];
        }),
      ),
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
