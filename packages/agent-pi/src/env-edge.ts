// Pi's environment in the edge build: `pi-durable`'s `ExecutionEnv` over `node:fs`, which `workerd` provides under
// `nodejs_compat` as a file system each request gets for itself. It follows `pi-durable`'s Node environment
// (`pi-durable` `dist/env/node.js` l.72-97 for the error codes, l.986-998 for a write making its parent directories)
// on the synchronous calls of `node:fs` alone: `node:path`, `node:os` and `node:crypto` are not loaded, so paths are
// joined here and are POSIX paths.
//
// The rule: a method Pi's tools call answers as the Node environment's does, the same value or error code and the
// same files afterwards, on Node and in `workerd`. `workerd`'s `node:fs` (measured on 1.20261127.1) departs from
// Node's in what it does with a link, a directory or a missing path, so no call here leaves that to it: `walk`
// resolves a path's links and refuses a path under a file, and each method looks at what is there before it acts.
// tests/workers/env-matrix.ts measures each of those methods over every state of a path, and
// tests/workers/env-edge.cases.ts holds each row to the Node environment's answer.
//
// The text from here to the imports is also in README.md and in the package's overview, word for word.
//
// What the rule is held over, what is known to differ, and what was not measured.
//
// The methods. Pi's `read`, `write` and `edit` tools and the path helpers they share call eight methods of the
// environment, and each answers as the Node environment's does: `absolutePath`, `joinPath`, `readTextFile`,
// `openBinaryReader`, `writeFile`, `fileInfo`, `canonicalPath` and `exists`. `exec`, which only the `bash` tool calls,
// answers `shell_unavailable`: the edge build offers no `bash`. Every other file method answers `not_supported` and
// touches no file: a Worker's run keeps its transcripts in memory and loads no codemode, so nothing else calls one.
// `tests/unit/pi-env-edge-calls.unit.test.ts` reads the installed `pi-durable`'s code, but for its environments, its
// JSONL storage, its codemode and its testing kit, and fails when that code calls, on a receiver named `env` or `fs`,
// a method other than the eight and `exec`.
//
// Measured. `tests/workers/env-matrix.ts` has 208 rows, and `tests/workers/env-edge.cases.ts` holds the edge
// environment to the Node environment's answer for each row:
// - The methods: the eight, `openBinaryReader` with and without `noFollow`, and `exec`.
// - The entries a path names: a missing path, a file, an empty directory, a full directory, a link to each of those
//   four, and a path under a file, under a missing directory, under a link to a directory, under a link to a file and
//   under a link to a missing path. More rows take a chain and a loop of links, a link by the form of its target, a
//   name of unusual characters and a file with a hard link.
// - Where: on one device; on macOS 27 as a user with Node 26.9.0; and in `workerd` 1.20261127.1. The record,
//   `tests/workers/env-matrix.node.json`, is macOS's. The unit tier measures the Node environment again beside the edge
//   environment on the machine it runs on.
// - What is compared: whether the method answered a value or an error, the value, the error's code, and the files
//   afterwards. An error's `message`, `path` and `cause` are not compared, and they differ.
//
// Known differences. Each line names the case that holds it: `cases` is `tests/workers/env-edge.cases.ts`, `devices` is
// `tests/unit/pi-env-edge-devices.unit.test.ts`, and a row is a row of the matrix. Where a part of a line has no case,
// the line says so.
//
// On Node and in `workerd`:
// - `~` is an ordinary name: a Worker has no home directory. Case: `cases`, "~ is an ordinary name".
// - `exec` answers `shell_unavailable`, and every method but the eight answers `not_supported`, `watch` among them.
//   Cases: `cases`, "what the edge has none of".
// - An abort is seen before a method starts. The calls are synchronous, so a method that has started runs to its end,
//   which has no case. Cases: `cases`, "an aborted context".
// - `noFollow` is a look at the path before the file is opened, not a flag of the open. A link put there between the
//   look and the open is followed, which has no case. Cases: the rows of `openBinaryReader noFollow`.
// - A path through more than 40 links is refused as `unknown`. Node's limit is the platform's: 32 on macOS, 40 on
//   Linux. Cases: `cases`, "a path through links".
// - A write that makes a missing directory in a read-only file system answers `unknown`, the system's `EROFS`, where
//   the Node environment's recursive `mkdir` answers `not_found`. Case: `devices`, "a missing directory in a read-only
//   file system". Node's answer was read by hand, on macOS's root directory and on a read-only mount on Linux.
// - A modification time is one the environment sets when it writes. Cases: `cases`, "modification times".
//
// In `workerd` alone, from its file system:
// - Times. `workerd` keeps no modification time of its own, so a file other code wrote, and every directory, has 0.
//   Pi's `read` tool takes a file of the same size and time after a read as before it to be unchanged, so it misses a
//   same-size rewrite the Worker's own code makes meanwhile; that is a reading of the tool's code and has no case.
//   Cases: `cases`, "a file other code wrote has the time the runtime keeps" and "a directory’s time is the runtime’s".
// - Sizes. A link and a directory have the size 0, where Node gives the length of the link's target and the platform's
//   size of a directory. Case: `cases`, "a link’s size and a directory’s are the runtime’s".
// - Names. Cloudflare documents that `workerd` handles a path as a file URL, in which two spellings can name one entry
//   (`my%20notes.txt` and `my notes.txt`; `a\b` and `a/b`). So a path holding `%` or `\` is refused as `invalid` by
//   every method that reaches a file, before the runtime sees it (the core's `src/runtime-fs.ts`). Every other name, a
//   space or a character outside ASCII in it, is stored as it is, the entry the Worker's own code reaches with that
//   name. Cases: `cases`, "a path holding % or \"; the rows "a file named …".
// - Limits. A path of more than 4,096 characters as stored, where a character stored as an escape counts three for each
//   of its bytes, or of more than 48 names, is refused as `unknown`. A name has no limit of its own, where Node refuses
//   one of more than 255 bytes. Cases: `cases`, "a name of 300 characters", "a path of more than 48 names" and "workerd
//   counts a path’s length as it stores it".
// - Permissions. `workerd` keeps none: no directory is closed to writing but `/`, `/bundle` and `/dev`, where a write
//   is refused as `permission_denied`. Case: `cases`, "is closed to writing".
// - Case and Unicode form. A name in another case, or in another Unicode normal form, is another entry, as on Linux. On
//   macOS both are the same entry. Cases: `cases`, "a name in another case" and "a name in another Unicode form".
//
// Not measured. Nothing is claimed for these:
// - More than one device.
// - A read-only file system, but for the answer named above.
// - On Node, a file system other than APFS, and Windows.
// - A permission: a file's own mode, an access control list, and a directory that cannot be read or written, but for
//   `workerd`'s three named above.
// - An entry that is no file, directory or link.
// - A change another process makes while a method runs.
// - Another version of Node or of `workerd`, and Cloudflare's deployed runtime but for how it stores a name (measured
//   on 2026-12-12: as 1.20261127.1 does).
import type { Context } from '@earendil-works/chord/context';
import {
  err,
  ExecutionError,
  FileError,
  LineScanner,
  ok,
  toError,
  type BinaryReader,
  type ExecutionEnv,
  type FileInfo,
  type LineScan,
  type Result,
  type ShellExecResult,
} from '@earendil-works/pi-durable/env';
import {
  closeSync,
  type FolderFiles,
  fstatSync,
  lstatSync,
  mkdirSync,
  openSync,
  readFileSync,
  readlinkSync,
  readSync,
  RunFolder,
  type Stats,
  utimesSync,
  writeFileSync,
} from '@galanov-and-co/agent/harness/edge';

import type { PiHost } from './adapter.js';

type Outcome<T> = Promise<Result<T, FileError>>;

/** The most one positional read asks for, so a huge `length` allocates only what the file yields. */
const READ_CHUNK = 1024 * 1024;
const LINE_CHUNK = 64 * 1024;

/** `path` with its `.`, `..` and empty segments resolved; a relative path stays relative. */
function normalize(path: string): string {
  const absolute = path.startsWith('/');
  const kept: string[] = [];
  for (const segment of path.split('/')) {
    if (segment === '' || segment === '.') continue;
    if (segment !== '..') kept.push(segment);
    else if (kept.length > 0 && kept.at(-1) !== '..') kept.pop();
    else if (!absolute) kept.push('..');
  }
  const joined = kept.join('/');
  if (absolute) return `/${joined}`;
  return joined === '' ? '.' : joined;
}

/**
 * The absolute path `path` names from `cwd`. A `file://` URL is read as its path where Node's `fileURLToPath` reads
 * it: one with a host, or with an escape of a separator, is none to it. `localhost` is no host to a URL.
 */
function resolvePath(cwd: string, path: string): string {
  let named = path;
  if (named.startsWith('file://')) {
    try {
      const url = new URL(named);
      if (url.hostname === '' && !/%2f/i.test(url.pathname))
        named = decodeURIComponent(url.pathname);
    } catch {
      // A malformed URL stays an ordinary name: a file method answers, it does not throw.
    }
  }
  return normalize(named.startsWith('/') ? named : `${cwd}/${named}`);
}

const baseName = (path: string): string => path.slice(path.lastIndexOf('/') + 1);
const parentOf = (path: string): string => normalize(`${path}/..`);

function toFileError(error: unknown, path: string | undefined): FileError {
  if (error instanceof FileError) return error;
  const cause = toError(error);
  const code = (error as { code?: unknown } | null)?.code;
  const known: Readonly<Record<string, FileError['code']>> = {
    ENOENT: 'not_found',
    EACCES: 'permission_denied',
    EPERM: 'permission_denied',
    ENOTDIR: 'not_directory',
    EISDIR: 'is_directory',
    EINVAL: 'invalid',
  };
  const mapped = typeof code === 'string' ? known[code] : undefined;
  return new FileError(mapped ?? 'unknown', cause.message, path, cause);
}

function infoOf(path: string, stats: Stats): FileInfo {
  let kind: FileInfo['kind'];
  if (stats.isFile()) kind = 'file';
  else if (stats.isDirectory()) kind = 'directory';
  else if (stats.isSymbolicLink()) kind = 'symlink';
  else throw new FileError('invalid', 'Unsupported file type', path);
  return { name: baseName(path), path, kind, size: stats.size, mtimeMs: stats.mtimeMs };
}

/** What is at `path`, a link there not followed; nothing when the path is missing. */
function entryAt(path: string): Stats | undefined {
  try {
    return lstatSync(path);
  } catch (error) {
    if ((error as { code?: unknown }).code === 'ENOENT') return undefined;
    throw error;
  }
}

const missing = (what: string, path: string): FileError =>
  new FileError('not_found', `ENOENT: no such file or directory, ${what} '${path}'`, path);

/** The most links one path is followed through, as an operating system's limit. */
const LINK_HOPS = 40;

/** What a path through more links than that answers, a loop of links for one. */
class LinkLoop extends FileError {
  constructor(path: string) {
    super('unknown', `ELOOP: too many symbolic links, '${path}'`, path);
  }
}

const segmentsOf = (path: string): string[] => path.split('/').filter((segment) => segment !== '');

/**
 * `path`, an absolute one, with every link in it resolved: one in the last place only when `followLast`. A link's
 * target is taken a segment at a time, as the path is, so a `..` in it leaves the directory the segments before it
 * resolved to, which is how a file system reads it. A path under a file is refused, `not_directory`; from the first
 * missing segment on, the rest is kept as it is written, and a `..` there is refused, `not_found`. `workerd` does
 * this differently per call (its `lstatSync` finds nothing under a link to a directory, it writes nothing through a
 * link to a missing file, and under a file it reports a missing path), so every call here gets a path that asks none
 * of it.
 */
function walk(path: string, followLast: boolean): string {
  let rest = segmentsOf(path);
  // The directory resolved so far, without its last separator: it holds no link, so its parent is the one written.
  let done = '';
  for (let hops = 0; rest.length > 0;) {
    const name = rest[0]!;
    const after = rest.slice(1);
    rest = after;
    if (name === '.') continue;
    if (name === '..') {
      done = done.slice(0, Math.max(0, done.lastIndexOf('/')));
      continue;
    }
    const here = `${done}/${name}`;
    const stats = entryAt(here);
    if (stats === undefined) {
      if (after.includes('..')) throw missing('open', path);
      return [here, ...after].join('/');
    }
    if (stats.isSymbolicLink() && (after.length > 0 || followLast)) {
      hops += 1;
      if (hops > LINK_HOPS) throw new LinkLoop(path);
      const target = readlinkSync(here);
      if (target.startsWith('/')) done = '';
      rest = [...segmentsOf(target), ...after];
    } else {
      if (after.length > 0 && !stats.isDirectory())
        throw new FileError('not_directory', `ENOTDIR: not a directory, '${path}'`, path);
      done = here;
    }
  }
  return done === '' ? '/' : done;
}

/**
 * Opens a file that is there, to read. `workerd`'s `openSync` makes a missing file even when it is asked only to
 * read, so the file's metadata is read first: a missing one fails there, `ENOENT`.
 */
function openExisting(file: string): number {
  lstatSync(file);
  return openSync(file, 'r');
}

let lastStamp = 0;

/**
 * Sets `file`'s modification time to now, and later than any time set before: `workerd` keeps the time a file is
 * given and sets none when it writes. On a deployed Worker the clock moves only after I/O, by Cloudflare's word and
 * not by a measurement here (https://developers.cloudflare.com/workers/runtime-apis/performance/); in local
 * `workerd` it moves all the time. Pi's `read` tool takes a file whose size and time are the same after a read as
 * before it to be unchanged (`pi-durable` `dist/tools/read.js` l.70-80), so every write here must move the time.
 */
function stamp(file: string): void {
  lastStamp = Math.max(Date.now(), lastStamp + 1);
  const at = new Date(lastStamp);
  utimesSync(file, at, at);
}

/**
 * Makes `dir`, an absolute path, and the directories it is in, answering as Node's `mkdir` with `recursive` does:
 * what is in the last place and is no directory is refused `EEXIST`, or `ENOENT` for a link to a missing path, and
 * anything in an earlier place that is no directory, `ENOTDIR`. `workerd`'s refuses a link in the last place whatever
 * it points at, `EEXIST`, and finds nothing under a link to a directory, so past a link the directories are made
 * under the directory it points at.
 */
function makeDirs(dir: string): void {
  const names = dir.split('/').filter((segment) => segment !== '');
  let made = '';
  names.forEach((name, index) => {
    const here = `${made}/${name}`;
    const last = index === names.length - 1;
    const refused = (inLastPlace: FileError): FileError =>
      last
        ? inLastPlace
        : new FileError('not_directory', `ENOTDIR: not a directory, mkdir '${dir}'`, dir);
    const exists = new FileError('unknown', `EEXIST: file already exists, mkdir '${dir}'`, dir);
    const stats = entryAt(here);
    if (stats === undefined) mkdirSync(here);
    else if (stats.isSymbolicLink()) {
      const real = walk(here, true);
      const target = entryAt(real);
      if (target === undefined) throw refused(missing('mkdir', dir));
      if (!target.isDirectory()) throw refused(exists);
      made = real;
      return;
    } else if (!stats.isDirectory()) throw refused(exists);
    made = here;
  });
}

/** `work`'s value as a result, or the failure it threw; `aborted` without running it on an aborted context. */
function attempt<T>(path: string | undefined, context: Context, work: () => T): Outcome<T> {
  if (context.abortSignal?.aborted === true)
    return Promise.resolve(err(new FileError('aborted', 'aborted', path)));
  try {
    return Promise.resolve(ok(work()));
  } catch (error) {
    return Promise.resolve(err(toFileError(error, path)));
  }
}

/** The answer of a method no Pi tool calls at the edge: nothing is touched, whatever it was given. */
const unsupported = (method: string): Outcome<never> =>
  Promise.resolve(err(new FileError('not_supported', `the edge build has no ${method}`)));

/** An open file descriptor that closes once, whatever closing it throws. */
class Opened {
  closed = false;

  constructor(
    readonly fd: number,
    readonly path: string,
  ) {}

  /** Runs `work` on the open file: a closed reader answers `invalid`. */
  use<T>(context: Context, work: () => T): Outcome<T> {
    return attempt(this.path, context, () => {
      if (this.closed) throw new FileError('invalid', 'Binary reader is closed', this.path);
      return work();
    });
  }

  close(): Promise<void> {
    if (!this.closed) {
      this.closed = true;
      try {
        closeSync(this.fd);
      } catch {
        // Closing is best-effort, as after an earlier failure.
      }
    }
    return Promise.resolve();
  }
}

class EdgeBinaryReader implements BinaryReader {
  constructor(private readonly file: Opened) {}

  info(context: Context): Outcome<FileInfo> {
    return this.file.use(context, () => infoOf(this.file.path, fstatSync(this.file.fd)));
  }

  read(offset: number, length: number, context: Context): Outcome<Uint8Array> {
    return this.file.use(context, () => {
      const whole = (value: number): boolean => Number.isSafeInteger(value) && value >= 0;
      if (!whole(offset) || !whole(length))
        throw new FileError(
          'invalid',
          'Offset and length must be non-negative safe integers',
          this.file.path,
        );
      const chunks: Uint8Array[] = [];
      let total = 0;
      while (total < length) {
        const chunk = new Uint8Array(Math.min(length - total, READ_CHUNK));
        const read = readSync(this.file.fd, chunk, 0, chunk.length, offset + total);
        if (read === 0) break;
        chunks.push(chunk.subarray(0, read));
        total += read;
      }
      const bytes = new Uint8Array(total);
      let position = 0;
      for (const chunk of chunks) {
        bytes.set(chunk, position);
        position += chunk.length;
      }
      return bytes;
    });
  }

  scanLines(options: { startLine: number; endLine?: number }, context: Context): Outcome<LineScan> {
    return this.file.use(context, () => {
      let scanner: LineScanner;
      try {
        scanner = new LineScanner(options.startLine, options.endLine);
      } catch {
        throw new FileError('invalid', 'Invalid line range', this.file.path);
      }
      const chunk = new Uint8Array(LINE_CHUNK);
      for (let position = 0; ;) {
        const read = readSync(this.file.fd, chunk, 0, chunk.length, position);
        if (read === 0) return scanner.finish();
        scanner.push(chunk.subarray(0, read));
        position += read;
      }
    });
  }

  close(): Promise<void> {
    return this.file.close();
  }
}

export interface EdgeEnvOptions {
  readonly cwd: string;
}

export class EdgeExecutionEnv implements ExecutionEnv {
  /** One Worker request's file system. */
  readonly id = 'edge:local';
  cwd: string;

  constructor(options: EdgeEnvOptions) {
    this.cwd = options.cwd;
  }

  private at(path: string): string {
    return resolvePath(this.cwd, path);
  }

  absolutePath(path: string): Outcome<string> {
    return Promise.resolve(ok(this.at(path)));
  }

  joinPath(parts: string[]): Outcome<string> {
    const joined = parts.filter((part) => part !== '').join('/');
    const path = normalize(joined);
    // A trailing separator is kept, as `node:path`'s `join` keeps it.
    return Promise.resolve(ok(joined.endsWith('/') && !path.endsWith('/') ? `${path}/` : path));
  }

  readTextFile(path: string, context: Context): Outcome<string> {
    const file = this.at(path);
    return attempt(file, context, () => readFileSync(walk(file, true), 'utf8'));
  }

  openBinaryReader(
    path: string,
    options: { noFollow?: boolean } | undefined,
    context: Context,
  ): Outcome<BinaryReader> {
    const file = this.at(path);
    return attempt(file, context, () => {
      // The link is checked before the open, so not atomically: `node:fs` flags differ between the runtimes.
      const refused = new FileError('invalid', 'Refusing to follow a symbolic link', file);
      if (options?.noFollow === true) {
        let last: Stats | undefined;
        try {
          last = entryAt(walk(file, false));
        } catch (error) {
          // An open that follows no link reports a loop of links before the last place the same way, `ELOOP`.
          throw error instanceof LinkLoop ? refused : error;
        }
        if (last?.isSymbolicLink() === true) throw refused;
      }
      const fd = openExisting(walk(file, true));
      const opened = new Opened(fd, file);
      try {
        const stats = fstatSync(fd);
        if (stats.isDirectory())
          throw new FileError(
            'is_directory',
            'EISDIR: illegal operation on a directory, read',
            file,
          );
        if (!stats.isFile()) throw new FileError('invalid', 'Not a regular file', file);
      } catch (error) {
        void opened.close();
        throw error;
      }
      return new EdgeBinaryReader(opened);
    });
  }

  writeFile(path: string, content: string | Uint8Array, context: Context): Outcome<void> {
    const file = this.at(path);
    return attempt(file, context, () => {
      makeDirs(parentOf(file));
      const real = walk(file, true);
      writeFileSync(real, content);
      stamp(real);
    });
  }

  fileInfo(path: string, context: Context): Outcome<FileInfo> {
    const file = this.at(path);
    return attempt(file, context, () => infoOf(file, lstatSync(walk(file, false))));
  }

  canonicalPath(path: string, context: Context): Outcome<string> {
    const file = this.at(path);
    return attempt(file, context, () => {
      // `workerd`'s `realpathSync` answers with a missing file's path when a link points at it.
      const real = walk(file, true);
      lstatSync(real);
      return real;
    });
  }

  async exists(path: string, context: Context): Outcome<boolean> {
    const info = await this.fileInfo(path, context);
    if (info.ok) return ok(true);
    return info.error.code === 'not_found' ? ok(false) : err(info.error);
  }

  openTextLineReader(): Outcome<never> {
    return unsupported('openTextLineReader');
  }

  readTextLines(): Outcome<never> {
    return unsupported('readTextLines');
  }

  readBinaryFile(): Outcome<never> {
    return unsupported('readBinaryFile');
  }

  appendFile(): Outcome<never> {
    return unsupported('appendFile');
  }

  truncateFile(): Outcome<never> {
    return unsupported('truncateFile');
  }

  flushFile(): Outcome<never> {
    return unsupported('flushFile');
  }

  flushDir(): Outcome<never> {
    return unsupported('flushDir');
  }

  renameFile(): Outcome<never> {
    return unsupported('renameFile');
  }

  listDir(): Outcome<never> {
    return unsupported('listDir');
  }

  openDirReader(): Outcome<never> {
    return unsupported('openDirReader');
  }

  watch(): Outcome<never> {
    return unsupported('watch');
  }

  createDir(): Outcome<never> {
    return unsupported('createDir');
  }

  remove(): Outcome<never> {
    return unsupported('remove');
  }

  createTempDir(): Outcome<never> {
    return unsupported('createTempDir');
  }

  createTempFile(): Outcome<never> {
    return unsupported('createTempFile');
  }

  /** A Worker has no shell and starts no process. */
  exec(
    _command: unknown,
    _options: unknown,
    context: Context,
  ): Promise<Result<ShellExecResult, ExecutionError>> {
    return Promise.resolve(
      err(
        context.abortSignal?.aborted === true
          ? new ExecutionError('aborted', 'aborted')
          : new ExecutionError('shell_unavailable', 'the edge build has no shell'),
      ),
    );
  }

  cleanup(): Promise<void> {
    return Promise.resolve();
  }
}

/**
 * The file system the edge build writes a run folder on: the core’s src/runtime-fs.ts, which refuses a path holding
 * `%` or `\`. The edge build has no other (the core’s src/run-folder.ts).
 */
export const edgeFiles: FolderFiles = {
  mkdirSync,
  writeFileSync,
  realpathSync: (path) => {
    // As `canonicalPath` does: the links walked here, and the entry looked at, so a missing one throws.
    const real = walk(normalize(path), true);
    lstatSync(real);
    return real;
  },
  // Asked of a path `realpathSync` answered, which holds no link.
  statSync: (path) => lstatSync(path),
  // A Worker's files are in memory: no read of one waits, so the read is made at the call and ends there.
  readFile: (path) => Promise.resolve().then(() => readFileSync(path)),
};

/**
 * The edge build's host: a run's sessions work in its run folder under `tmpRoot`, so a relative path a tool is given
 * names a file there, and transcripts stay in memory, a Worker having no directory that outlives its request.
 */
export const edgeHost = (tmpRoot: string): PiHost => ({
  build: 'edge',
  cwd: (run) => new RunFolder(tmpRoot, run.runId, edgeFiles).path,
  env: (cwd) => new EdgeExecutionEnv({ cwd }),
});
