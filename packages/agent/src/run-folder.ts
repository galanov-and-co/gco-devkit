// The run folder, `<root>/agent/<runId>/` (D16; root is `os.tmpdir()` on the server). Created with the first file
// written, so a run with none leaves nothing behind. The package never deletes it.
// Paths are joined as strings: `node:fs` is on the edge allowlist and `node:path` is not (D21, D29). The files are
// written through src/runtime-fs.ts, so a file is found again under the path returned here, whatever its name.
import { mkdirSync, writeFileSync } from './runtime-fs.js';

/** The last segment of `name`, split on `/` and `\\`, as `path.basename` reads a file name. */
// `split` always returns at least one segment.
const baseName = (name: string): string => name.split(/[\\/]/).pop()!;
const joinPath = (...parts: string[]): string =>
  parts.map((part, i) => (i === 0 ? part.replace(/\/+$/, '') : part)).join('/');

export class RunFolder {
  readonly path: string;
  private count = 0;

  constructor(root: string, runId: string) {
    this.path = joinPath(root, 'agent', runId);
  }

  /** Writes one file and returns its path; the name is reduced to its base name and numbered. */
  write(name: string, data: Uint8Array): string {
    mkdirSync(this.path, { recursive: true });
    const file = joinPath(this.path, `${++this.count}-${baseName(name) || 'file'}`);
    writeFileSync(file, data);
    return file;
  }
}
