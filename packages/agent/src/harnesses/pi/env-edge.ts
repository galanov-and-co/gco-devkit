// Pi's environment in the edge build: `pi-durable`'s `ExecutionEnv` over `node:fs`, which `workerd` provides under
// `nodejs_compat` as a file system each request gets for itself. There is no shell, so `exec` answers
// `shell_unavailable`, and nothing watches files. It follows `pi-durable`'s Node environment (`pi-durable`
// `dist/env/node.js` l.72-97 for the error codes, l.933-949 for a write making its parent directories) on the
// synchronous calls of `node:fs` alone: `node:path`, `node:os` and `node:crypto` are not loaded, so paths are joined
// here and are POSIX paths, and `~` is an ordinary name, there being no home directory.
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
  closeSync,
  fstatSync,
  fsyncSync,
  ftruncateSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  openSync,
  readdirSync,
  readFileSync,
  readSync,
  realpathSync,
  renameSync,
  rmSync,
  statSync,
  writeFileSync,
  type Stats,
} from 'node:fs';

import type { PiHost } from './adapter.js';
import { RunFolder } from '../../run-folder.js';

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

/** The absolute path `path` names from `cwd`: a `file:` URL is read as its path. */
function resolvePath(cwd: string, path: string): string {
  let named = path;
  if (named.startsWith('file://')) {
    try {
      named = decodeURIComponent(new URL(named).pathname);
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

/**
 * Opens a file that is there. `workerd`'s `openSync` makes a missing file even when it is asked only to read
 * (measured on `workerd` 1.20260815.1), so the file's metadata is read first: a missing one fails there, `ENOENT`.
 */
function openExisting(file: string, flags: 'r' | 'r+'): number {
  statSync(file);
  return openSync(file, flags);
}

/** Whether `path` names something that is not a directory: a file or a link. */
function isFile(path: string): boolean {
  try {
    return !lstatSync(path).isDirectory();
  } catch {
    return false;
  }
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
    private readonly names: readonly string[],
  ) {}

  next(maxEntries: number, context: Context): Outcome<{ entries: FileInfo[]; done: boolean }> {
    return attempt(this.path, context, () => {
      if (this.closed) throw new FileError('invalid', 'Directory reader is closed', this.path);
      if (!Number.isSafeInteger(maxEntries) || maxEntries <= 0)
        throw new FileError('invalid', 'maxEntries must be a positive safe integer', this.path);
      const entries: FileInfo[] = [];
      while (this.position < this.names.length && entries.length < maxEntries) {
        const entry = entryOf(`${this.path}/${this.names[this.position++]!}`);
        if (entry !== undefined) entries.push(entry);
      }
      return { entries, done: this.position >= this.names.length };
    });
  }

  close(): Promise<void> {
    this.closed = true;
    return Promise.resolve();
  }
}

/** A directory entry's metadata; none for one removed since it was listed, or of a kind that is no file. */
function entryOf(path: string): FileInfo | undefined {
  try {
    return infoOf(path, lstatSync(path));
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
    return Promise.resolve(ok(normalize(parts.filter((part) => part !== '').join('/'))));
  }

  readTextFile(path: string, context: Context): Outcome<string> {
    const file = this.at(path);
    return attempt(file, context, () => readFileSync(file, 'utf8'));
  }

  openTextLineReader(path: string, context: Context): Outcome<TextLineReader> {
    const file = this.at(path);
    return attempt(
      file,
      context,
      () => new EdgeTextLineReader(new Opened(openExisting(file, 'r'), file, 'Text line reader')),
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
    return attempt(file, context, () => new Uint8Array(readFileSync(file)));
  }

  openBinaryReader(
    path: string,
    options: { noFollow?: boolean } | undefined,
    context: Context,
  ): Outcome<BinaryReader> {
    const file = this.at(path);
    return attempt(file, context, () => {
      // The link is checked before the open, so not atomically: `node:fs` flags differ between the runtimes.
      if (options?.noFollow === true && lstatSync(file).isSymbolicLink())
        throw new FileError('invalid', 'Refusing to follow a symbolic link', file);
      const fd = openExisting(file, 'r');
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
      mkdirSync(parentOf(file), { recursive: true });
      writeFileSync(file, content);
    });
  }

  appendFile(path: string, content: string | Uint8Array, context: Context): Outcome<void> {
    const file = this.at(path);
    return attempt(file, context, () => {
      mkdirSync(parentOf(file), { recursive: true });
      appendFileSync(file, content);
    });
  }

  truncateFile(path: string, size: number, context: Context): Outcome<void> {
    const file = this.at(path);
    return attempt(file, context, () => {
      if (!Number.isSafeInteger(size) || size < 0)
        throw new FileError('invalid', 'File size must be a non-negative safe integer', file);
      const fd = openExisting(file, 'r+');
      try {
        ftruncateSync(fd, size);
      } finally {
        closeSync(fd);
      }
    });
  }

  flushFile(path: string, context: Context): Outcome<void> {
    const file = this.at(path);
    return attempt(file, context, () => {
      // A directory is refused by its metadata: not every runtime refuses to open one for writing.
      if (lstatSync(file).isDirectory())
        throw new FileError('is_directory', 'Is a directory', file);
      const fd = openExisting(file, 'r+');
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
      // A missing source fails here, and a file at the destination is removed first: `workerd`'s `renameSync`
      // refuses a destination that exists, `EEXIST`, where Node replaces it (measured on `workerd` 1.20260815.1).
      const moved = lstatSync(source);
      if (source !== destination && !moved.isDirectory() && isFile(destination))
        rmSync(destination);
      renameSync(source, destination);
    });
  }

  fileInfo(path: string, context: Context): Outcome<FileInfo> {
    const file = this.at(path);
    return attempt(file, context, () => infoOf(file, lstatSync(file)));
  }

  listDir(path: string, context: Context): Outcome<FileInfo[]> {
    const dir = this.at(path);
    return attempt(dir, context, () =>
      readdirSync(dir).flatMap((name) => entryOf(`${dir}/${name}`) ?? []),
    );
  }

  openDirReader(path: string, context: Context): Outcome<DirReader> {
    const dir = this.at(path);
    return attempt(dir, context, () => new EdgeDirReader(dir, readdirSync(dir)));
  }

  watch(_targets: unknown, _onChange: unknown, context: Context): Outcome<FileWatcher> {
    return attempt(undefined, context, () => {
      throw new FileError('not_supported', 'the edge build watches no files');
    });
  }

  canonicalPath(path: string, context: Context): Outcome<string> {
    const file = this.at(path);
    return attempt(file, context, () => realpathSync(file));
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
      mkdirSync(dir, { recursive: options?.recursive ?? true });
    });
  }

  remove(
    path: string,
    options: { recursive?: boolean; force?: boolean } | undefined,
    context: Context,
  ): Outcome<void> {
    const target = this.at(path);
    return attempt(target, context, () => {
      // `workerd`'s `rmSync` passes over a missing path without `force` (measured on `workerd` 1.20260815.1).
      if (options?.force !== true) lstatSync(target);
      rmSync(target, { recursive: options?.recursive ?? false, force: options?.force ?? false });
    });
  }

  createTempDir(prefix: string | undefined, context: Context): Outcome<string> {
    return attempt(undefined, context, () => {
      mkdirSync(this.tmp, { recursive: true });
      return mkdtempSync(`${this.tmp}/${prefix ?? 'tmp-'}`);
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
      return file;
    });
  }

  /** A Worker has no shell and starts no process. */
  exec(): Promise<Result<ShellExecResult, ExecutionError>> {
    return Promise.resolve(
      err(new ExecutionError('shell_unavailable', 'the edge build has no shell')),
    );
  }

  cleanup(): Promise<void> {
    return Promise.resolve();
  }
}

/**
 * The edge build's host: a run's sessions work in its run folder under `tmpRoot`, so a relative path a tool is given
 * names a file there, and transcripts stay in memory, a Worker having no directory that outlives its request.
 */
export const edgeHost = (tmpRoot: string): PiHost => ({
  build: 'edge',
  cwd: (run) => new RunFolder(tmpRoot, run.runId).path,
  env: (cwd) => new EdgeExecutionEnv({ cwd, tmp: tmpRoot }),
});
