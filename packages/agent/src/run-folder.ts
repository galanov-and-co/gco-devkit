// The run folder, `<root>/agent/<runId>/` (D16; root is `os.tmpdir()` on the server). Created with the first file
// written, so a run with none leaves nothing behind. The package never deletes it.
// Paths are joined as strings: `node:fs` is on the edge allowlist and `node:path` is not (D21, D29).
//
// This module loads no file system. The build that makes a run folder hands it one, and there is no default: the
// server build hands Node's own `node:fs` (src/host.server.ts), and the edge build hands src/runtime-fs.ts, which
// refuses a path holding `%` or `\` (`@galanov-and-co/agent-pi` brings it for a Worker). A file's name here holds
// neither: its base name is taken past the last `/` or `\`, and a `%` in it is written `_`. So a file is found again
// under the path returned here, whatever name it was given.

/**
 * The calls a run makes on the file system of the build that made it: the two a run folder is written with, and the
 * three a file a session names by its path is read with (a reference image, src/run-jobs.ts).
 */
export interface FolderFiles {
  mkdirSync(path: string, options: { recursive: true }): unknown;
  writeFileSync(path: string, data: Uint8Array): void;
  /** An absolute path with every link in it resolved. Throws where the path names nothing. */
  realpathSync(path: string): string;
  /** What a path names, a link followed. Throws where it names nothing. */
  statSync(path: string): { isFile(): boolean; readonly size: number };
  /** A file's bytes, read without holding the event loop where a read can wait; rejects when `signal` aborts. */
  readFile(path: string, signal: AbortSignal): Promise<Uint8Array>;
}

/** The last segment of `name`, split on `/` and `\`, as `path.basename` reads a file name. */
// `split` always returns at least one segment.
const baseName = (name: string): string => name.split(/[\\/]/).pop()!;
const joinPath = (...parts: string[]): string =>
  parts.map((part, i) => (i === 0 ? part.replace(/\/+$/, '') : part)).join('/');

/** Whether the resolved path `path` is `folder`, itself resolved, or lies inside it. */
const inside = (path: string, folder: string): boolean =>
  path === folder || path.startsWith(folder.endsWith('/') ? folder : `${folder}/`);

/**
 * Reads a file a session named by `path`, for a session that works in `folders[0]`: a relative path names a file
 * there. Every link is resolved first, and the file must then lie inside one of `folders`, be a regular file and
 * hold `maxBytes` at most, each checked before it is read. Resolves with `undefined` for a path that fails any of
 * this, whatever the reason, so that a caller's answer tells a session nothing of what is at a path it may not
 * read. Rejects when `signal` aborts.
 */
export async function readInside(
  files: FolderFiles,
  path: string,
  options: {
    readonly folders: readonly [string, ...string[]];
    readonly maxBytes: number;
    readonly signal: AbortSignal;
  },
): Promise<Uint8Array | undefined> {
  const { folders } = options;
  let real: string;
  try {
    real = files.realpathSync(path.startsWith('/') ? path : joinPath(folders[0], path));
    // A folder that is not there, as a run folder nothing was written to, holds no file.
    const allowed = folders.some((folder) => {
      try {
        return inside(real, files.realpathSync(folder));
      } catch {
        return false;
      }
    });
    const stats = files.statSync(real);
    if (!allowed || !stats.isFile() || stats.size > options.maxBytes) return undefined;
  } catch {
    return undefined;
  }
  let data: Uint8Array;
  try {
    data = await files.readFile(real, options.signal);
  } catch {
    options.signal.throwIfAborted();
    return undefined;
  }
  options.signal.throwIfAborted();
  // The file may have grown since it was measured.
  return data.byteLength > options.maxBytes ? undefined : data;
}

export class RunFolder {
  readonly path: string;
  private count = 0;

  constructor(
    root: string,
    runId: string,
    private readonly files: FolderFiles,
  ) {
    this.path = joinPath(root, 'agent', runId);
  }

  /** Writes one file and returns its path; the name is reduced to its base name, `%` written `_`, and numbered. */
  write(name: string, data: Uint8Array): string {
    this.files.mkdirSync(this.path, { recursive: true });
    const base = baseName(name).replaceAll('%', '_') || 'file';
    const file = joinPath(this.path, `${++this.count}-${base}`);
    this.files.writeFileSync(file, data);
    return file;
  }
}
