/**
 * An in-memory {@link Io} so every verdict path is provable without pnpm, a
 * network, or a mutated repository.
 *
 * `resolve` is the seam that makes the four verdict proofs possible: it is
 * handed the workspace file exactly as the checker just wrote it, so a test can
 * answer "what would pnpm do with the override gone" / "with this allowance
 * gone" deterministically.
 */

import { join } from 'node:path';

import type { Io, ResolveOutcome } from '../src/types.js';

export class FakeIo implements Io {
  readonly files = new Map<string, string>();
  readonly logs: string[] = [];
  readonly unreadable = new Set<string>();
  /** The workspace file as it stood at each `resolve` call, in order. */
  readonly resolveCalls: string[] = [];
  versions: Record<string, string[]> = {};
  registryError: string | null = null;

  constructor(
    private readonly root: string,
    private readonly resolveImpl: (workspaceYaml: string, io: FakeIo) => ResolveOutcome = () => ({
      ok: true,
      resolutionPerformed: true,
    }),
  ) {}

  seed(relativePath: string, content: string): this {
    this.files.set(join(this.root, relativePath), content);
    return this;
  }

  read(relativePath: string): string | undefined {
    return this.files.get(join(this.root, relativePath));
  }

  get output(): string {
    return this.logs.join('\n');
  }

  exists(filePath: string): boolean {
    return this.files.has(filePath);
  }

  readFile(filePath: string): string {
    if (this.unreadable.has(filePath)) throw new Error('EACCES: permission denied');
    const content = this.files.get(filePath);
    if (content === undefined) throw new Error(`ENOENT: ${filePath}`);
    return content;
  }

  writeFile(filePath: string, content: string): void {
    this.files.set(filePath, content);
  }

  copyFile(from: string, to: string): void {
    const content = this.files.get(from);
    if (content === undefined) throw new Error(`ENOENT: ${from}`);
    this.files.set(to, content);
  }

  removeFile(filePath: string): void {
    this.files.delete(filePath);
  }

  resolve(cwd: string): ResolveOutcome {
    const yaml = this.files.get(join(cwd, 'pnpm-workspace.yaml')) ?? '';
    this.resolveCalls.push(yaml);
    return this.resolveImpl(yaml, this);
  }

  publishedVersions(packageName: string): string[] {
    if (this.registryError !== null) throw new Error(this.registryError);
    const versions = this.versions[packageName];
    if (versions === undefined) throw new Error(`404 Not Found - ${packageName}`);
    return versions;
  }

  log(line: string): void {
    this.logs.push(line);
  }
}
