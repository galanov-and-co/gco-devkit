// Pi's environment in the edge build: `pi-durable`'s `ExecutionEnv` over `node:fs`, which `workerd` provides under
// `nodejs_compat` as a file system each request gets for itself. There is no shell, so `exec` answers
// `shell_unavailable`, and nothing watches files. It follows `pi-durable`'s Node environment (`pi-durable`
// `dist/env/node.js` l.72-97 for the error codes, l.933-949 for a write making its parent directories) on the
// synchronous calls of `node:fs` alone: `node:path`, `node:os` and `node:crypto` are not loaded, so paths are joined
// here and are POSIX paths.
//
// The rule: a method answers as the Node environment's does, the same value or error code and the same files
// afterwards, on Node and in `workerd`. `workerd`'s `node:fs` (measured on 1.20260815.1) departs from Node's in
// what it does with a link, a directory or a missing path, so no call here leaves that to it: `walk` resolves a
// path's links and refuses a path under a file, each method looks at what is there before it acts, and a rename is
// carried out a step at a time. tests/workers/env-matrix.ts measures every method over every state of a path, and
// tests/workers/env-edge.cases.ts holds each row to the Node environment's answer.
//
// The text from here to the imports is also in README.md and in the package's overview, word for word.
//
// What the rule is held over, what is known to differ, and what was not measured.
//
// Measured. `tests/workers/env-matrix.ts` has 863 rows, and `tests/workers/env-edge.cases.ts` holds the edge
// environment to the Node environment's answer for each row, but for the rows the known differences name:
// - The methods: `absolutePath`, `joinPath`, `readTextFile`, `readTextLines`, `readBinaryFile`, `openTextLineReader`,
//   `openBinaryReader` with and without `noFollow`, `writeFile`, `appendFile`, `truncateFile`, `flushFile`,
//   `renameFile`, `fileInfo`, `listDir`, `openDirReader`, `canonicalPath`, `exists`, `createDir` recursive and not,
//   `remove` with and without `recursive` and `force`, `createTempDir`, `createTempFile` and `exec`.
// - The entries a path names: a missing path, a file, an empty directory, a full directory, a link to each of those
//   four, and a path under a file, under a missing directory, under a link to a directory, under a link to a file and
//   under a link to a missing path. A rename takes every pair of them. More rows take a name of unusual characters, a
//   name in another case, a hard link, a link by the form of its target, a path in a directory closed to writing, and
//   a directory read page by page. The directory that is closed is the one the path is in, not the entry the path
//   names.
// - Where: on one device; on macOS 26 as a user and on Debian 12 as a user and as uid 0, both with Node 26.9.0; and in
//   `workerd` 1.20260815.1. The record, `tests/workers/env-matrix.node.json`, is macOS's. The unit tier measures the
//   Node environment again beside the edge environment on the machine it runs on.
// - What is compared: whether the method answered a value or an error, the value, the error's code, and the files
//   afterwards. An error's `message`, `path` and `cause` are not compared, and they differ.
//
// Known differences. Each line names the case that holds it: `cases` is `tests/workers/env-edge.cases.ts`, `devices`
// is `tests/unit/pi-env-edge-devices.unit.test.ts`, and a row is a row of the matrix. Where a part of a line has no
// case, the line says so.
//
// On Node and in `workerd`:
// - `~` is an ordinary name: a Worker has no home directory. Case: `cases`, "~ is an ordinary name".
// - `exec` answers `shell_unavailable` and `watch` answers `not_supported`: nothing runs a command or watches a file.
//   Cases: `cases`, "what the edge has none of".
// - A rename is carried out in steps, so it is not atomic. A directory is moved entry by entry, and a link is made
//   again at the destination. A file moved onto an entry goes into the destination's directory under a fresh name
//   first; then the destination is removed, and the fresh name becomes the destination's. A rename is refused before
//   anything is touched when its source and the directory of its destination are on two devices. So is a file moved
//   onto a file in a directory that cannot be written, and a full directory moved onto an empty directory whose
//   directory cannot be written. A failure of any other cause part-way leaves the steps done until then. A directory
//   can be half moved: each of its entries is then under the source's name or under the destination's. A file whose
//   first step fails leaves both as they were. One whose destination cannot be removed goes back under its name; when
//   that move back is refused too, the file stays under the fresh name in the destination's directory, the destination
//   stays, and the answer is the move back's refusal. One whose last step fails stays under the fresh name, with the
//   destination gone. A link's destination is removed before the link is made again, so a failure there leaves the
//   destination gone while the link keeps its name. A link whose own removal is refused after it was made again is
//   left under both names, and a destination it was moved onto is replaced. Cases: `devices`, "a rename across two
//   devices", "a rename whose source’s directory cannot be written", "a rename onto a path whose directory cannot be
//   written", "a rename that fails part-way" and "a file onto a file within one device", over a file system made up
//   for it. A later step that is refused was seen on a Node host, read by hand and held by no case: on macOS as a
//   user, a link with the flag that forbids a change to it (`uchg`), and on Linux as uid 1000, another user's entries
//   in a sticky directory. In `workerd` a rename into `/`, `/bundle` or `/dev` is refused before anything is touched.
//   Case: `cases`, "is closed to writing".
// - Two mounts of one device have one device number, so a rename between them is not refused first. A file is refused
//   there by the system's own rename, `EXDEV`, with nothing touched, as Node refuses it. A link, an empty directory
//   and a directory of links are moved, where Node refuses. A directory that holds a file is half moved. A file onto a
//   directory, a directory onto a file and a missing source keep the answers they have on one device, `is_directory`,
//   `not_directory` and `not_found`, where Node answers `unknown` there. Cases: `devices`, "a rename between two
//   mounts of one device", over a file system made up for it. On Linux this was read by hand, on two volumes of one
//   device, and the three answers in the sentence before have that reading and no case.
// - A directory that is itself closed to writing and has entries is refused, `permission_denied`, before anything is
//   touched, where Node moves it within its directory. A directory that holds a closed directory with entries is
//   refused part-way, and what was made at the destination until then stays. One that holds a closed, empty directory
//   is moved, as Node moves it. Cases: `devices`, "a rename of a directory that is itself closed to writing". Node's
//   answers were read by hand, on macOS and on Linux as a user.
// - A directory that is closed to writing and empty is moved into another directory, onto a missing path and onto an
//   empty directory, where Node refuses it, `permission_denied`. Within its own directory Node moves it too. Cases:
//   `devices`, "an empty directory is moved into another directory" and "an empty directory is moved: only the
//   directories around it are written". Node's answers were read by hand, on macOS as a user and on Linux as uid 1000.
// - A directory moved onto a missing path is a new directory there, so it has a new directory's mode and not the
//   source's. One moved onto an empty directory has that directory's mode, where Node leaves the source's. Cases:
//   `cases`, "a directory moved onto a missing path is a new directory there" and "a directory moved onto an empty
//   directory has that directory’s mode".
// - A file moved onto the directory that holds it is refused as `is_directory`, as macOS's Node refuses it. Linux's
//   Node answers `unknown`, the system's `ENOTEMPTY`. Case: `cases`, "a file moved onto the directory that holds it".
// - A full directory moved onto an empty directory in a directory closed to writing is refused, `permission_denied`,
//   as Linux's Node refuses it. macOS's Node carries the move out. Case: the row "renameFile: fullDir onto emptyDir in
//   a directory closed to writing".
// - A rename of the root directory to a missing name in a directory is refused: as `invalid` where that directory
//   is on the root's device, and as `unknown`, the refusal of two devices, where it is on another. Node answers
//   `is_directory` on macOS and `unknown` on Linux, each on one device and on two. The case takes either answer
//   from Node, so which system gives which was read by hand; on two devices that was on a second APFS volume and on
//   a `tmpfs` mount. Cases: `cases`, "a rename of the root directory"; `devices`, "the root directory moved".
// - A rename of a missing source answers `not_found`, as macOS's Node does: the source is looked at first. Linux's
//   Node answers for the destination first: `not_directory` onto a path under a file, and `unknown` onto another
//   device or inside a read-only file system. Cases: the rows "renameFile: missing onto underFile" and "renameFile:
//   missing onto underLinkToFile"; `devices`, the two cases of a missing source. Linux's answer for a device and
//   for a read-only file system was read by hand, on two `tmpfs` mounts and a read-only mount. macOS's answer for
//   both was read by hand too, on a second APFS volume and on macOS's root directory.
// - An abort is seen before a method starts. The calls are synchronous, so a method that has started runs to its end,
//   which has no case. Cases: `cases`, "an aborted context".
// - `noFollow` is a look at the path before the file is opened, not a flag of the open. A link put there between the
//   look and the open is followed, which has no case. Cases: the rows of `openBinaryReader noFollow`.
// - A path through more than 40 links is refused as `unknown`. Node's limit is the platform's: 32 on macOS, 40 on
//   Linux. Cases: `cases`, "a path through links".
// - A temporary directory is made under the environment's own temporary root, `/tmp` in a Worker, and its name is the
//   prefix and a UUID. Case: `cases`, "createTempDir and createTempFile make new paths under the temporary root".
// - A method that makes a missing directory in a read-only file system answers `unknown`, the system's `EROFS`, where
//   the Node environment's recursive `mkdir` answers `not_found`. Case: `devices`, "a missing directory in a read-only
//   file system". Node's answer was read by hand, on macOS's root directory and on a read-only mount on Linux.
// - A modification time is one the environment sets when it writes. Cases: `cases`, "modification times".
//
// In `workerd` alone, from its file system:
// - Times. `workerd` keeps no modification time of its own, so a file other code wrote, and every directory, has 0.
//   Pi's `read` tool takes a file of the same size and time after a read as before it to be unchanged, so it misses a
//   same-size rewrite the Worker's own code makes meanwhile; that is a reading of the tool's code and has no case.
//   Cases: `cases`, "a file other code wrote has the time the runtime keeps" and "a directory’s time is the
//   runtime’s".
// - Sizes. A link and a directory have the size 0, where Node gives the length of the link's target and the platform's
//   size of a directory. Case: `cases`, "a link’s size and a directory’s are the runtime’s".
// - Names. `workerd` reads a path as a file URL, in which two spellings can name one entry. The environment keeps one
//   entry for one spelled name: it gives the runtime another spelling of a name that holds a backslash, a tab, a line
//   break, a space or control character at its end, or a percent escape. The Worker's own `node:fs` does not reach
//   such an entry with the spelled name: it lists `my%20notes.txt` as `my%2520notes.txt` and opens it as
//   `my%252520notes.txt`. Three escapes are given as they are spelled, since the runtime keeps them and stores no
//   character as one of them: in upper hex, that of NUL, of the separator, and of a byte outside ASCII that is part of
//   no whole UTF-8 character (`%00`, `%2F`, `%80`). A name whose only escapes are of those, and any name without the
//   characters above, is the entry the Worker's own code reaches with that name. Cases: `cases`, "one name, one
//   entry"; `tests/workers/runtime-names.workers.test.ts`, which holds the record
//   the core's `tests/workers/runtime-names.workerd.json` to the runtime; the core's `tests/unit/runtime-names.unit.test.ts`, "an entry the
//   runtime lists under an escape it keeps".
// - Limits. A path of more than 4,096 characters as stored, where a character stored as an escape counts three for
//   each of its bytes, or of more than 48 names, is refused as `unknown`. A name has no limit of its own, where Node
//   refuses one of more than 255 bytes. Cases: `cases`, "a name of 300 characters", "a path of more than 48 names" and
//   "workerd counts a path’s length as it stores it". A directory moved to where one of its entries would pass a limit
//   is refused there, `unknown`, after the entries before it were moved, so it is half moved. Cases: `cases`, "a
//   directory moved to where its link would be the 49th name" and "a directory moved to where its file would pass
//   4,096 characters".
// - Identity. `workerd` gives an entry no identity, so a file and its hard link are two files to a rename: a rename of
//   one onto the other removes the source's name, where Node leaves both. Case: the row "renameFile: file onto its
//   hard link".
// - Link targets. `workerd` resolves a link's target when the link is made, by the text alone: a relative target from
//   `/bundle`, and a `..` against the name before it. The environment makes no link itself. A link the Worker's own
//   code made points where the runtime put it, and a rename copies that. Cases: the rows of a link with a relative
//   target or a `..` in it, with `workerd`'s answers in `tests/workers/env-matrix.workerd.json`.
// - Permissions. `workerd` keeps none: no directory is closed to writing but `/`, `/bundle` and `/dev`, where a write
//   is refused as `permission_denied`. Cases: the rows "in a directory closed to writing"; `cases`, "is closed to
//   writing".
// - Case and Unicode form. A name in another case, or in another Unicode normal form, is another entry, as on Linux.
//   On macOS both are the same entry. Cases: the row "renameFile: fullDir into itself under its name in another case";
//   `cases`, "a name in another Unicode form".
//
// Not measured. Nothing is claimed for these:
// - More than one device, but for the answers named above: a mount point inside a directory that is moved, and a
//   destination that is itself a mount point.
// - A read-only file system, but for the answers named above.
// - A rename of the root directory onto a path that exists, itself included, but for the answers named above.
// - A file system other than APFS, the Linux container's overlay file system and `tmpfs`, and Windows.
// - A permission that no line above names: a file's own mode, an access control list, a directory that cannot be read,
//   and a file flag or a sticky directory but for the two readings named above.
// - A file moved onto an entry whose path is within a fresh name's length of the system's limit for a path.
// - What a rename answers in a directory closed to writing for a source and a destination that the rows do not pair.
//   The rows pair a file and a link to a file each with a file and with a missing path, and a full directory with an
//   empty directory and with a missing path.
// - An entry that is no file, directory or link.
// - A change another process makes while a method runs.
// - Another version of Node or of `workerd`, and Cloudflare's deployed runtime.
import type { Context } from '@earendil-works/chord';
import {
  err,
  ExecutionError,
  FileError,
  LineScanner,
  ok,
  StreamDecoder,
  toError,
  type BinaryReader,
  type DirReader,
  type ExecutionEnv,
  type FileInfo,
  type FileWatcher,
  type LineScan,
  type Result,
  type ShellExecResult,
  type TextLine,
  type TextLineReader,
} from '@earendil-works/pi-durable/env';
import {
  appendFileSync,
  canWriteSync,
  closeSync,
  type FolderFiles,
  fstatSync,
  fsyncSync,
  ftruncateSync,
  lstatSync,
  mkdirSync,
  openSync,
  pathsAreUrls,
  readdirSync,
  readFileSync,
  readlinkSync,
  readSync,
  renameSync,
  rmdirSync,
  rmSync,
  RunFolder,
  type Stats,
  symlinkSync,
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

/** `name` in the directory `dir`: the root directory is `/`, and adds no separator of its own. */
const under = (dir: string, name: string): string => (dir === '/' ? `/${name}` : `${dir}/${name}`);

/**
 * `path`, an absolute one, with every link in it resolved: one in the last place only when `followLast`. A link's
 * target is taken a segment at a time, as the path is, so a `..` in it leaves the directory the segments before it
 * resolved to, which is how a file system reads it. A path under a file is refused, `not_directory`; from the first
 * missing segment on, the rest is kept as it is written, and a `..` there is refused, `not_found`. `workerd` does
 * this differently per call (its `lstatSync` finds nothing under a link to a directory, its `readdirSync` refuses
 * one, it writes nothing through a link to a missing file, and under a file it reports a missing path), so every
 * call here gets a path that asks none of it.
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
 * Opens a file that is there. `workerd`'s `openSync` makes a missing file even when it is asked only to read, so
 * the file's metadata is read first: a missing one fails there, `ENOENT`.
 */
function openExisting(file: string, flags: 'r' | 'r+'): number {
  lstatSync(file);
  return openSync(file, flags);
}

let lastStamp = 0;

/**
 * Sets `file`'s modification time to now, and later than any time set before: `workerd` keeps the time a file is
 * given and sets none when it writes. On a deployed Worker the clock moves only after I/O, by Cloudflare's word and
 * not by a measurement here (https://developers.cloudflare.com/workers/runtime-apis/performance/); in local
 * `workerd` it moves all the time. Pi's `read` tool takes a file whose size and time are the same after a read as
 * before it to be unchanged (`pi-durable` `dist/tools/read.js` l.56-58), so every write here must move the time.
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

/** Makes the directories `file`, an absolute path, is in, and returns `file` with its links resolved. */
function inItsDirectory(file: string): string {
  makeDirs(parentOf(file));
  return walk(file, true);
}

/**
 * Whether two entries are one to the file system. A spelled path does not tell on Node, where a name in another
 * case or a hard link can be the same entry, so the entry's identity does. `workerd` gives every entry the identity
 * 0: there a name is one entry (the core’s src/runtime-names.ts), and a hard link is a file of its own to a rename.
 */
const sameEntry = (one: Stats, other: Stats | undefined): boolean =>
  other !== undefined && one.ino !== 0 && one.ino === other.ino && one.dev === other.dev;

/** Whether `path` is under the directory `dir`, which `stats` describes: by its path, or by an entry it is under. */
function isInside(path: string, dir: string, stats: Stats): boolean {
  for (let above = parentOf(path); ; above = parentOf(above)) {
    if (above === dir || sameEntry(stats, entryAt(above))) return true;
    if (above === '/') return false;
  }
}

/** Moves what is at `from`, which `stats` describes, to `to`, where nothing is or an empty directory. */
function move(from: string, to: string, stats: Stats): void {
  if (stats.isSymbolicLink()) {
    // `workerd`'s `renameSync` leaves a second name for the file a link points at, and no link.
    symlinkSync(readlinkSync(from), to);
    rmSync(from);
  } else if (stats.isDirectory()) {
    // `workerd`'s `renameSync` loses a directory it is given, so its entries are moved one by one.
    if (entryAt(to) === undefined) mkdirSync(to);
    for (const name of readdirSync(from))
      move(`${from}/${name}`, `${to}/${name}`, lstatSync(`${from}/${name}`));
    rmdirSync(from);
  } else renameSync(from, to);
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

/** An open file descriptor that closes once, whatever closing it throws. */
class Opened {
  closed = false;

  constructor(
    readonly fd: number,
    readonly path: string,
    private readonly what: string,
  ) {}

  /** Runs `work` on the open file: a closed reader answers `invalid`. */
  use<T>(context: Context, work: () => T): Outcome<T> {
    return attempt(this.path, context, () => {
      if (this.closed) throw new FileError('invalid', `${this.what} is closed`, this.path);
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

class EdgeTextLineReader implements TextLineReader {
  private readonly decoder = new StreamDecoder();
  private readonly chunk = new Uint8Array(LINE_CHUNK);
  private offset = 0;
  private buffered = '';
  private ended = false;

  constructor(private readonly file: Opened) {}

  readLine(context: Context): Outcome<TextLine | undefined> {
    return this.file.use(context, () => {
      for (;;) {
        const newline = this.buffered.indexOf('\n');
        if (newline !== -1) {
          const text = this.buffered.slice(0, newline);
          this.buffered = this.buffered.slice(newline + 1);
          return { text, terminated: true };
        }
        if (this.ended) {
          if (this.buffered === '') return undefined;
          const text = this.buffered;
          this.buffered = '';
          return { text, terminated: false };
        }
        const read = readSync(this.file.fd, this.chunk, 0, this.chunk.length, this.offset);
        this.offset += read;
        if (read === 0) {
          this.buffered += this.decoder.decode();
          this.ended = true;
        } else this.buffered += this.decoder.decode(this.chunk.subarray(0, read));
      }
    });
  }

  close(): Promise<void> {
    return this.file.close();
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

/** A directory's entries as they were when it was opened, handed out in pages. */
class EdgeDirReader implements DirReader {
  private position = 0;
  private closed = false;

  constructor(
    private readonly path: string,
    /** The directory with its links resolved: where the entries are read. */
    private readonly real: string,
    private readonly names: readonly string[],
  ) {}

  next(maxEntries: number, context: Context): Outcome<{ entries: FileInfo[]; done: boolean }> {
    return attempt(this.path, context, () => {
      if (this.closed) throw new FileError('invalid', 'Directory reader is closed', this.path);
      if (!Number.isSafeInteger(maxEntries) || maxEntries <= 0)
        throw new FileError('invalid', 'maxEntries must be a positive safe integer', this.path);
      const entries: FileInfo[] = [];
      while (this.position < this.names.length && entries.length < maxEntries) {
        const name = this.names[this.position++]!;
        const entry = entryOf(under(this.path, name), under(this.real, name));
        if (entry !== undefined) entries.push(entry);
      }
      // Done is said by the page that asked for an entry past the last one, as the Node environment's reader says
      // it: a page the last entries fill says more, and the page after it is empty.
      return { entries, done: entries.length < maxEntries };
    });
  }

  close(): Promise<void> {
    this.closed = true;
    return Promise.resolve();
  }
}

/**
 * A directory entry's metadata, read at `real` and reported as `path`; none for one removed since it was listed, or
 * of a kind that is no file.
 */
function entryOf(path: string, real: string): FileInfo | undefined {
  try {
    return infoOf(path, lstatSync(real));
  } catch (error) {
    if (error instanceof FileError || (error as { code?: unknown }).code === 'ENOENT')
      return undefined;
    throw error;
  }
}

export interface EdgeEnvOptions {
  readonly cwd: string;
  /** Where temporary directories and files are made. */
  readonly tmp: string;
}

export class EdgeExecutionEnv implements ExecutionEnv {
  /** One Worker request's file system. */
  readonly id = 'edge:local';
  cwd: string;
  private readonly tmp: string;

  constructor(options: EdgeEnvOptions) {
    // Throws `RuntimeUnknownError` on a runtime whose `node:fs` does not show how it reads a path.
    pathsAreUrls();
    this.cwd = options.cwd;
    this.tmp = options.tmp;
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

  openTextLineReader(path: string, context: Context): Outcome<TextLineReader> {
    const file = this.at(path);
    return attempt(
      file,
      context,
      () =>
        new EdgeTextLineReader(
          new Opened(openExisting(walk(file, true), 'r'), file, 'Text line reader'),
        ),
    );
  }

  async readTextLines(
    path: string,
    options: { maxLines?: number } | undefined,
    context: Context,
  ): Outcome<string[]> {
    const max = options?.maxLines;
    if (max !== undefined && max <= 0) return ok([]);
    const opened = await this.openTextLineReader(path, context);
    if (!opened.ok) return opened;
    const lines: string[] = [];
    try {
      while (max === undefined || lines.length < max) {
        const line = await opened.value.readLine(context);
        if (!line.ok) return line;
        if (line.value === undefined) break;
        lines.push(line.value.text);
      }
      return ok(lines);
    } finally {
      await opened.value.close(context);
    }
  }

  readBinaryFile(path: string, context: Context): Outcome<Uint8Array> {
    const file = this.at(path);
    return attempt(file, context, () => new Uint8Array(readFileSync(walk(file, true))));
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
      const fd = openExisting(walk(file, true), 'r');
      const opened = new Opened(fd, file, 'Binary reader');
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
      const real = inItsDirectory(file);
      writeFileSync(real, content);
      stamp(real);
    });
  }

  appendFile(path: string, content: string | Uint8Array, context: Context): Outcome<void> {
    const file = this.at(path);
    return attempt(file, context, () => {
      const real = inItsDirectory(file);
      appendFileSync(real, content);
      stamp(real);
    });
  }

  truncateFile(path: string, size: number, context: Context): Outcome<void> {
    const file = this.at(path);
    return attempt(file, context, () => {
      if (!Number.isSafeInteger(size) || size < 0)
        throw new FileError('invalid', 'File size must be a non-negative safe integer', file);
      const real = walk(file, true);
      const fd = openExisting(real, 'r+');
      try {
        ftruncateSync(fd, size);
      } finally {
        closeSync(fd);
      }
      stamp(real);
    });
  }

  flushFile(path: string, context: Context): Outcome<void> {
    const file = this.at(path);
    return attempt(file, context, () => {
      const fd = openExisting(walk(file, true), 'r+');
      try {
        fsyncSync(fd);
      } finally {
        closeSync(fd);
      }
    });
  }

  renameFile(sourcePath: string, destinationPath: string, context: Context): Outcome<void> {
    const source = this.at(sourcePath);
    const destination = this.at(destinationPath);
    return attempt(source, context, () => {
      // What a rename answers is decided here, as POSIX has it, and `move` carries it out: `workerd`'s `renameSync`
      // refuses every destination that exists, `EEXIST`, and is right only for a file moved to a missing path.
      const from = walk(source, false);
      const moved = entryAt(from);
      if (moved === undefined) throw missing('rename', source);
      const to = walk(destination, false);
      if (from === to) return;
      const into = entryAt(parentOf(to));
      if (into === undefined) throw missing('rename', destination);
      // The source's device and that of the destination's directory are compared first, and the refusal is the
      // system's own, `EXDEV`: a step refused for its device later would leave the steps before it done.
      if (moved.dev !== into.dev)
        throw new FileError(
          'unknown',
          `EXDEV: cross-device link not permitted, rename '${source}'`,
          source,
        );
      const there = entryAt(to);
      if (sameEntry(moved, there)) {
        // Two names of one entry, a name in another case or a hard link: the file system's own rename knows which.
        renameSync(from, to);
        return;
      }
      if (moved.isDirectory()) {
        if (isInside(to, from, moved))
          throw new FileError('invalid', 'EINVAL: a directory cannot move into itself', source);
        if (there !== undefined && !there.isDirectory())
          throw new FileError('not_directory', 'ENOTDIR: not a directory, rename', source);
        if (there !== undefined && readdirSync(to).length > 0)
          throw new FileError('unknown', 'ENOTEMPTY: directory not empty, rename', source);
      } else if (there?.isDirectory() === true)
        throw new FileError('is_directory', 'EISDIR: illegal operation on a directory', source);
      // A move needs to write both directories, the source's and the destination's, and a directory that has
      // entries is written too when they are taken out of it: where one of these cannot be written the move is
      // refused before anything is touched. The check's own error is the answer, a read-only file system's `EROFS`
      // for one, which the Node environment answers `unknown` too. `workerd` reports a directory of its own that
      // takes no write, its `/bundle` for one, as missing to the check.
      const emptied = moved.isDirectory() && readdirSync(from).length > 0 ? [from] : [];
      for (const written of [parentOf(from), parentOf(to), ...emptied])
        try {
          canWriteSync(written);
        } catch (error) {
          if ((error as { code?: unknown }).code !== 'ENOENT') throw error;
          throw new FileError(
            'permission_denied',
            `EACCES: permission denied, rename '${source}'`,
            source,
          );
        }
      if (there === undefined || moved.isDirectory()) move(from, to, moved);
      else if (moved.isSymbolicLink()) {
        rmSync(to);
        move(from, to, moved);
      } else {
        // A file onto an entry. The destination is not removed until the file is in its directory, under a fresh
        // name: the system's rename can still refuse there, between two mounts of one device for one (`EXDEV`),
        // and then both are as they were. The fresh name becomes the destination's last.
        const fresh = under(parentOf(to), crypto.randomUUID());
        renameSync(from, fresh);
        try {
          rmSync(to);
        } catch (error) {
          renameSync(fresh, from);
          throw error;
        }
        renameSync(fresh, to);
      }
    });
  }

  fileInfo(path: string, context: Context): Outcome<FileInfo> {
    const file = this.at(path);
    return attempt(file, context, () => infoOf(file, lstatSync(walk(file, false))));
  }

  listDir(path: string, context: Context): Outcome<FileInfo[]> {
    const dir = this.at(path);
    return attempt(dir, context, () => {
      const real = walk(dir, true);
      return readdirSync(real).flatMap(
        (name) => entryOf(under(dir, name), under(real, name)) ?? [],
      );
    });
  }

  openDirReader(path: string, context: Context): Outcome<DirReader> {
    const dir = this.at(path);
    return attempt(dir, context, () => {
      const real = walk(dir, true);
      return new EdgeDirReader(dir, real, readdirSync(real));
    });
  }

  watch(_targets: unknown, _onChange: unknown, context: Context): Outcome<FileWatcher> {
    return attempt(undefined, context, () => {
      throw new FileError('not_supported', 'the edge build watches no files');
    });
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

  createDir(
    path: string,
    options: { recursive?: boolean } | undefined,
    context: Context,
  ): Outcome<void> {
    const dir = this.at(path);
    return attempt(dir, context, () => {
      if (options?.recursive !== false) {
        makeDirs(dir);
        return;
      }
      // `workerd`'s `mkdirSync` passes over a directory that is there when it is asked for that one alone.
      const entry = walk(dir, false);
      if (entryAt(entry) !== undefined)
        throw new FileError('unknown', `EEXIST: file already exists, mkdir '${dir}'`, dir);
      mkdirSync(entry);
    });
  }

  remove(
    path: string,
    options: { recursive?: boolean; force?: boolean } | undefined,
    context: Context,
  ): Outcome<void> {
    const target = this.at(path);
    return attempt(target, context, () => {
      // `workerd`'s `rmSync` passes over a missing path without `force`, refuses one under a missing directory with
      // it, and removes an empty directory without `recursive`.
      const entry = walk(target, false);
      const there = entryAt(entry);
      if (there === undefined) {
        if (options?.force === true) return;
        throw missing('rm', target);
      }
      if (there.isDirectory() && options?.recursive !== true)
        throw new FileError(
          'unknown',
          `Path is a directory: rm returned EISDIR '${target}'`,
          target,
        );
      rmSync(entry, { recursive: options?.recursive ?? false, force: options?.force ?? false });
    });
  }

  createTempDir(prefix: string | undefined, context: Context): Outcome<string> {
    return attempt(undefined, context, () => {
      mkdirSync(this.tmp, { recursive: true });
      // The name is made here: a runtime's own `mkdtempSync` reads the prefix its own way.
      const dir = `${this.tmp}/${prefix ?? 'tmp-'}${crypto.randomUUID()}`;
      mkdirSync(dir);
      return dir;
    });
  }

  async createTempFile(
    options: { prefix?: string; suffix?: string } | undefined,
    context: Context,
  ): Outcome<string> {
    const dir = await this.createTempDir('tmp-', context);
    if (!dir.ok) return dir;
    const file = `${dir.value}/${options?.prefix ?? ''}${crypto.randomUUID()}${options?.suffix ?? ''}`;
    return attempt(file, context, () => {
      writeFileSync(file, '');
      stamp(file);
      return file;
    });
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
 * The file system the edge build writes a run folder on: the core’s src/runtime-fs.ts, which gives the runtime each name so
 * that one spelled name is one entry. The edge build has no other (the core’s src/run-folder.ts).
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
  env: (cwd) => new EdgeExecutionEnv({ cwd, tmp: tmpRoot }),
});
