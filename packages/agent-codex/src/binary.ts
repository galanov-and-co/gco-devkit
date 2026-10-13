// The Codex binary (D14): never `codex` from PATH. `@openai/codex` aliases one platform package per target
// (`@openai/codex-<platform>` = `npm:@openai/codex@<version>-<platform>`), each a dependency of `@openai/codex`, not of
// ours, so it is resolved from `@openai/codex`'s own location, and `vendor/<triple>/bin/codex` is spawned by its
// absolute path. A missing package is an immediate error naming it.
import { createRequire } from 'node:module';
import { dirname, join } from 'node:path';

/** Each `<platform>-<arch>` Codex ships a binary for: its package and its target triple (`bin/codex.js`). */
export const CODEX_PLATFORMS: Readonly<
  Record<string, { readonly pkg: string; readonly triple: string }>
> = {
  'linux-x64': { pkg: '@openai/codex-linux-x64', triple: 'x86_64-unknown-linux-musl' },
  'linux-arm64': { pkg: '@openai/codex-linux-arm64', triple: 'aarch64-unknown-linux-musl' },
  'darwin-x64': { pkg: '@openai/codex-darwin-x64', triple: 'x86_64-apple-darwin' },
  'darwin-arm64': { pkg: '@openai/codex-darwin-arm64', triple: 'aarch64-apple-darwin' },
  'win32-x64': { pkg: '@openai/codex-win32-x64', triple: 'x86_64-pc-windows-msvc' },
  'win32-arm64': { pkg: '@openai/codex-win32-arm64', triple: 'aarch64-pc-windows-msvc' },
};

export interface BinaryOptions {
  readonly platform?: string;
  readonly arch?: string;
  /** Resolves a module id from `@openai/codex`'s location, as `require.resolve` does. */
  readonly resolve?: (id: string) => string;
}

function fromCodexPackage(id: string): string {
  const own = createRequire(import.meta.url);
  return createRequire(own.resolve('@openai/codex/package.json')).resolve(id);
}

/** The absolute path of the pinned Codex binary for this machine; throws naming the package when it is missing. */
export function codexBinary(options: BinaryOptions = {}): string {
  const platform = options.platform ?? process.platform;
  const key = `${platform}-${options.arch ?? process.arch}`;
  const target = CODEX_PLATFORMS[key];
  if (target === undefined) throw new Error(`there is no Codex binary for ${key}`);
  let manifest: string;
  try {
    manifest = (options.resolve ?? fromCodexPackage)(`${target.pkg}/package.json`);
  } catch {
    throw new Error(
      `the Codex binary package ${target.pkg} is not installed: it is an optional dependency of @openai/codex, which @galanov-and-co/agent pins`,
    );
  }
  const name = platform === 'win32' ? 'codex.exe' : 'codex';
  return join(dirname(manifest), 'vendor', target.triple, 'bin', name);
}
