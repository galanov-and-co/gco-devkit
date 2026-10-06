// The run folder, `<root>/agent/<runId>/` (D16; root is `os.tmpdir()` on the server). Created with the first file
// written, so a run with none leaves nothing behind. The package never deletes it.
// Paths are joined as strings: `node:fs` is on the edge allowlist and `node:path` is not (D21, D29).
//
// This module loads no file system. The build that makes a run folder hands it one, and there is no default: the
// server build hands Node's own `node:fs`, which reads a path as it is (src/host.server.ts), and the edge build
// hands src/runtime-fs.ts, which asks how the runtime reads a path and gives it each name so that one spelled name
// is one entry (src/harnesses/pi/env-edge.ts). So a file is found again under the path returned here, whatever
// its name, and the server build asks the file system nothing before it writes.

/**
 * The calls a run makes on the file system of the build that made it: the two a run folder is written with, and the
 * read of a file a session names by its path (a reference image, src/media.ts).
 */
export interface FolderFiles {
  mkdirSync(path: string, options: { recursive: true }): unknown;
  writeFileSync(path: string, data: Uint8Array): void;
  readFileSync(path: string): Uint8Array;
}

/** The last segment of `name`, split on `/` and `\\`, as `path.basename` reads a file name. */
// `split` always returns at least one segment.
const baseName = (name: string): string => name.split(/[\\/]/).pop()!;
const joinPath = (...parts: string[]): string =>
  parts.map((part, i) => (i === 0 ? part.replace(/\/+$/, '') : part)).join('/');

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

  /** Writes one file and returns its path; the name is reduced to its base name and numbered. */
  write(name: string, data: Uint8Array): string {
    this.files.mkdirSync(this.path, { recursive: true });
    const file = joinPath(this.path, `${++this.count}-${baseName(name) || 'file'}`);
    this.files.writeFileSync(file, data);
    return file;
  }
}
