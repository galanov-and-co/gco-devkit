// Generates the Codex app-server protocol types from the pinned binary (D14; phase-4-codex.md step 2):
// `codex app-server generate-ts --experimental`, written to src/harnesses/codex/protocol, or to the directory given as
// the first argument (the regeneration test's temp dir). The binary is the platform package `@openai/codex` aliases,
// resolved as src/harnesses/codex/binary.ts resolves it, never `codex` on PATH. It runs with an empty temp
// CODEX_HOME, so nothing of the user's config reaches the output. The generated files are committed as they come;
// `protocol/package.json` is ours and survives (it scopes the extensionless generated imports as CommonJS).
import { execFileSync } from 'node:child_process';
import { cpSync, mkdtempSync, readdirSync, rmSync } from 'node:fs';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const TRIPLES = {
  'linux-x64': 'x86_64-unknown-linux-musl',
  'linux-arm64': 'aarch64-unknown-linux-musl',
  'darwin-x64': 'x86_64-apple-darwin',
  'darwin-arm64': 'aarch64-apple-darwin',
  'win32-x64': 'x86_64-pc-windows-msvc',
  'win32-arm64': 'aarch64-pc-windows-msvc',
};

const here = dirname(fileURLToPath(import.meta.url));
const key = `${process.platform}-${process.arch}`;
const triple = TRIPLES[key];
if (triple === undefined) throw new Error(`no Codex binary for ${key}`);
const own = createRequire(import.meta.url);
const codexRequire = createRequire(own.resolve('@openai/codex/package.json'));
const manifest = codexRequire.resolve(`@openai/codex-${key}/package.json`);
const binary = join(
  dirname(manifest),
  'vendor',
  triple,
  'bin',
  process.platform === 'win32' ? 'codex.exe' : 'codex',
);

const out = resolve(process.argv[2] ?? join(here, '..', 'src', 'harnesses', 'codex', 'protocol'));
const scratch = mkdtempSync(join(tmpdir(), 'codex-protocol-'));
try {
  const generated = join(scratch, 'out');
  execFileSync(binary, ['app-server', 'generate-ts', '--experimental', '--out', generated], {
    env: { PATH: process.env.PATH ?? '', HOME: scratch, CODEX_HOME: scratch },
    stdio: ['ignore', 'ignore', 'inherit'],
    timeout: 120_000,
  });
  for (const entry of readdirSync(out, { withFileTypes: true })) {
    if (entry.name !== 'package.json') rmSync(join(out, entry.name), { recursive: true });
  }
  cpSync(generated, out, { recursive: true });
} finally {
  rmSync(scratch, { recursive: true, force: true });
}
