/**
 * Live Docker-stack overlay for the acceptance harness: the live `test:e2e:smoke`
 * row, under the rule that the suite tests THIS checkout's code.
 *
 * The fundamental tension this module resolves:
 *
 *   That rule mandates `useLocalDeps` — the scaffold's `@galanov-and-co/*` deps
 *   must `link:` THIS devkit checkout so the acceptance suite exercises THIS
 *   code, not published packages. But `link:` paths resolve from the
 *   *consumer*'s filesystem, and a `docker compose build` runs in an
 *   isolated build context that knows nothing about the host's parent
 *   directories. A naive live smoke run therefore fails at `pnpm install`
 *   inside the worker / d1-migrate / website image build with an
 *   ENOENT on every `link:../..` path.
 *
 * The fix: VENDOR the linked devkit packages into the scaffold (inside the
 * Docker build context), REWRITE the workspace `overrides:` to point at
 * those in-context paths, REGENERATE the lockfile against the new paths,
 * and OVERLAY each component's Dockerfile so it copies the vendored
 * directory in before `pnpm install` runs.
 *
 * Critically, NONE of this happens in the canonical templates — the
 * production scaffold never sees a `.devkit-vendored/` directory or a
 * `Dockerfile.acceptance`. The overlay is built INSIDE a generated scaffold
 * by `prepareLiveStack` and the live stack is then started with
 * `docker compose -f compose.yaml -f compose.acceptance.yaml up`.
 */

import { spawn } from 'node:child_process';
import { cp, mkdir, readFile, realpath, stat, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { parse as parseYaml, stringify as stringifyYaml } from 'yaml';

import { routedHealthPaths, waitForRoutedHealth, type RouteWait } from './live-stack-routes.js';
import {
  ACCEPTANCE_LIVE_STACK_TIMEOUT_ENV,
  acceptanceLiveStackBuildConcurrency,
  acceptanceLiveStackTimeoutMs,
} from './live-stack-timeout.js';
import { nodeReleaseAgeDeps } from '../../src/release-age/node-deps.js';
import { installWithReleaseAgeRetry, type ReleaseAgeDeps } from '../../src/release-age/retry.js';
import { BUILDX_BUILDER_ENV, emptyAcceptanceBuilder } from './build-cache.js';
import { composeBuildEnv } from './compose-build-env.js';
import { composeHostPortVars, freeComposeHostPorts } from './free-port.js';

/** Stat-or-undefined: returns `undefined` on any error (file missing, …). */
async function statOrUndefined(target: string): Promise<Awaited<ReturnType<typeof stat>> | undefined> {
  try {
    return await stat(target);
  } catch {
    return undefined;
  }
}

/**
 * Run a command, capture stdout+stderr (`output`) and stdout alone, never
 * throw on non-zero exit.
 */
function runCapture(
  cmd: string,
  args: string[],
  opts: { cwd: string; timeoutMs?: number; env?: Record<string, string> },
): Promise<{ exitCode: number; output: string; stdout: string; timedOut: boolean }> {
  const timeoutMs = opts.timeoutMs ?? 5 * 60_000;
  return new Promise((resolve, reject) => {
    let output = '';
    let stdout = '';
    let timedOut = false;
    const child = spawn(cmd, args, {
      cwd: opts.cwd,
      env: { ...process.env, ...opts.env },
      shell: false,
      // No stdin (gco-devkit#1272): a prompt sees EOF and fails with its own
      // message instead of waiting out the timeout.
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    const timer = setTimeout(() => {
      timedOut = true;
      child.kill('SIGKILL');
    }, timeoutMs);
    child.stdout?.on('data', (chunk: Buffer) => {
      output += chunk.toString('utf-8');
      stdout += chunk.toString('utf-8');
    });
    child.stderr?.on('data', (chunk: Buffer) => {
      output += chunk.toString('utf-8');
    });
    child.on('error', (err) => {
      clearTimeout(timer);
      reject(
        new Error(
          `Failed to spawn "${cmd} ${args.join(' ')}" in ${opts.cwd}: ${err.message}`,
        ),
      );
    });
    child.on('close', (code) => {
      clearTimeout(timer);
      resolve({
        exitCode: code ?? (timedOut ? 124 : 1),
        output,
        stdout,
        timedOut,
      });
    });
  });
}

/**
 * The services `docker compose ps --all --format json` reports unhealthy, sorted.
 * Compose prints one JSON object per line; older releases print one array.
 * Output it cannot read gives none, so a diagnostic never masks the failure.
 */
export function unhealthyServices(psJson: string): string[] {
  const text = psJson.trim();
  let rows: unknown[] = [];
  try {
    rows = text.startsWith('[')
      ? (JSON.parse(text) as unknown[])
      : text
          .split('\n')
          .filter((line) => line.trim() !== '')
          .map((line) => JSON.parse(line) as unknown);
  } catch {
    return [];
  }
  const names = rows.flatMap((row) => {
    if (row === null || typeof row !== 'object') return [];
    const { Service: service, Health: health } = row as Record<string, unknown>;
    return health === 'unhealthy' && typeof service === 'string' ? [service] : [];
  });
  return [...new Set(names)].sort();
}

/** Sanitize an npm package name into a filesystem-safe directory segment. */
function sanitizePackageName(name: string): string {
  // `@scope/pkg` → `scope__pkg`; replace any remaining non-safe chars.
  return name.replace(/^@/, '').replace(/\//g, '__').replace(/[^a-zA-Z0-9._-]/g, '_');
}

/** Convert a path to POSIX form (forward slashes — required in YAML/compose). */
function toPosix(p: string): string {
  return p.split(path.sep).join('/');
}

/** Read + parse a YAML file; returns the parsed document (or `{}`). */
async function readYamlObject(file: string): Promise<Record<string, unknown>> {
  try {
    const raw: unknown = parseYaml(await readFile(file, 'utf-8'));
    if (raw && typeof raw === 'object' && !Array.isArray(raw)) {
      return raw as Record<string, unknown>;
    }
  } catch {
    // fall through
  }
  return {};
}

interface VendoredEntry {
  /** Package name (`@galanov-and-co/foo`). */
  name: string;
  /** Sanitised directory segment (`galanov-and-co__foo`). */
  dirName: string;
  /** Absolute source path on the host. */
  src: string;
}

/**
 * Read `pnpm-workspace.yaml` `overrides:` for `link:<relPath>` entries whose
 * resolved absolute path is OUTSIDE `projectDir`. These are the host-checkout
 * links that need vendoring so Docker can see them.
 */
async function collectLinkedOverrides(projectDir: string): Promise<{
  overrides: Record<string, string>;
  toVendor: VendoredEntry[];
  workspaceDoc: Record<string, unknown>;
}> {
  const wsPath = path.join(projectDir, 'pnpm-workspace.yaml');
  const wsDoc = await readYamlObject(wsPath);
  const overridesRaw = wsDoc['overrides'];
  const overrides: Record<string, string> = {};
  if (overridesRaw && typeof overridesRaw === 'object' && !Array.isArray(overridesRaw)) {
    for (const [k, v] of Object.entries(overridesRaw as Record<string, unknown>)) {
      if (typeof v === 'string') overrides[k] = v;
    }
  }
  const toVendor: VendoredEntry[] = [];
  for (const [name, spec] of Object.entries(overrides)) {
    if (!spec.startsWith('link:')) continue;
    const relOrAbs = spec.slice('link:'.length);
    const absSrc = path.resolve(projectDir, relOrAbs);
    const rel = path.relative(projectDir, absSrc);
    // OUTSIDE `projectDir` ⇔ relative path starts with `..` or is absolute.
    const isOutside = rel.startsWith('..') || path.isAbsolute(rel);
    if (!isOutside) continue;
    const dirName = sanitizePackageName(name);
    toVendor.push({ name, dirName, src: absSrc });
  }
  return { overrides, toVendor, workspaceDoc: wsDoc };
}

/**
 * Files/dirs to omit when copying a host package into `.devkit-vendored/`.
 *
 * `node_modules` MUST be excluded — pnpm will resolve the linked package's
 * deps via the consumer scaffold's own node_modules (link semantics), and
 * copying the host's nested store wastes minutes per vendor and breaks the
 * docker image's pnpm install.
 *
 * `.git`/`.turbo` are pure noise (VCS metadata + turbo cache).
 *
 * We deliberately KEEP `dist/`, `build/`, `.astro/` etc. — many linked
 * packages (e.g. `@galanov-and-co/d1-migrate`, `@galanov-and-co/gco-doctor`)
 * ship `dist/<cli>.js` as the published entry point. Excluding `dist`
 * makes their `bin`/`main`/`exports` paths point at non-existent files
 * and the consumer fails at RUNTIME (Cannot find module .../dist/...).
 */
const EXCLUDE_NAMES = new Set([
  'node_modules',
  '.turbo',
  '.git',
]);

/** Recursive copy of a single linked-package source into the scaffold. */
async function vendorPackage(entry: VendoredEntry, vendoredDir: string): Promise<void> {
  const dst = path.join(vendoredDir, entry.dirName);
  await mkdir(path.dirname(dst), { recursive: true });
  await cp(entry.src, dst, {
    recursive: true,
    dereference: true,
    errorOnExist: false,
    force: true,
    filter: (src) => {
      const base = path.basename(src);
      if (EXCLUDE_NAMES.has(base)) return false;
      return true;
    },
  });
}

/**
 * A `workspace:` peer range as `pnpm publish` writes it: `workspace:^` and
 * `workspace:~` take the named package's version behind the prefix,
 * `workspace:*` the version itself, and any other `workspace:<range>` the range.
 */
export function publishedPeerRange(spec: string, version: string): string {
  const range = spec.slice('workspace:'.length);
  if (range === '^' || range === '~') return `${range}${version}`;
  if (range === '*') return version;
  return range;
}

/**
 * Give each vendored package's `workspace:` peer ranges the published form.
 * Overrides replace a dependency's range, never a peer's, and a vendored copy is
 * a `file:` package outside the devkit workspace, so pnpm reads `workspace:^`
 * there as the unsatisfiable range `^` (`@galanov-and-co/agent-claude`'s peer on
 * `@galanov-and-co/agent`, which every scaffold's root installs) and the re-lock
 * fails with ERR_PNPM_PEER_DEP_ISSUES under `strictPeerDependencies`.
 */
async function publishVendoredPeerRanges(toVendor: VendoredEntry[], vendoredDir: string): Promise<void> {
  const versions = new Map<string, string>();
  for (const entry of toVendor) {
    const pkg = JSON.parse(await readFile(path.join(entry.src, 'package.json'), 'utf-8')) as { version?: string };
    if (pkg.version) versions.set(entry.name, pkg.version);
  }
  for (const entry of toVendor) {
    const pkgPath = path.join(vendoredDir, entry.dirName, 'package.json');
    const pkg = JSON.parse(await readFile(pkgPath, 'utf-8')) as { peerDependencies?: Record<string, string> };
    let changed = false;
    for (const [name, spec] of Object.entries(pkg.peerDependencies ?? {})) {
      if (!spec.startsWith('workspace:')) continue;
      const version = versions.get(name);
      if (version === undefined) {
        throw new Error(
          `live-stack: ${entry.name} peers on ${name} as ${spec}, and ${name} is not vendored, so its version is unknown`,
        );
      }
      pkg.peerDependencies![name] = publishedPeerRange(spec, version);
      changed = true;
    }
    if (changed) await writeFile(pkgPath, `${JSON.stringify(pkg, null, 2)}\n`, 'utf-8');
  }
}

/** The package an override key targets: `lib` for `lib`, `lib@^1`, `cli>lib` and `cli@1>lib@^1`. */
function overrideTarget(key: string): string {
  // pnpm's own delimiter: a `>` after a space, `|` or `@` belongs to a version range (`lib@>=1`).
  const child = key.split(/(?<=[^ |@])>/).at(-1) ?? key;
  const version = child.indexOf('@', 1);
  return version === -1 ? child : child.slice(0, version);
}

/** Rewrite `pnpm-workspace.yaml` `overrides:` to point at `./.devkit-vendored/…`. */
async function rewriteOverridesToVendored(
  projectDir: string,
  workspaceDoc: Record<string, unknown>,
  toVendor: VendoredEntry[],
): Promise<void> {
  const wsPath = path.join(projectDir, 'pnpm-workspace.yaml');
  const existingOverridesRaw = workspaceDoc['overrides'];
  const overrides: Record<string, string> =
    existingOverridesRaw && typeof existingOverridesRaw === 'object' && !Array.isArray(existingOverridesRaw)
      ? Object.fromEntries(
          Object.entries(existingOverridesRaw as Record<string, unknown>)
            .filter((kv): kv is [string, string] => typeof kv[1] === 'string'),
        )
      : {};
  // `file:`, not `link:`: pnpm installs a `file:` directory's own dependencies, and a `link:` target gets none.
  // The vendored copies carry no `node_modules`, so under `link:` a vendored CLI run inside the image (the Worker's
  // `gco-i18n sync`) cannot resolve its own imports (`Cannot find package '@galanov-and-co/i18n'`).
  // An absolute path, never `file:./`: when a component lacks a required peer the root depends on, the scaffold's
  // pnpm (11.1.2) installs it there under the root's specifier verbatim, so a relative one resolves from the
  // component (`ERR_PNPM_LINKED_PKG_DIR_NOT_FOUND` at `edge/workers/api/.devkit-vendored/…`). The lockfile still
  // records each package's directory relative to the root, which is what the image's frozen install reads; the
  // real path keeps it there, because pnpm relates it to the root's real path (macOS `/var` is `/private/var`).
  const realProjectDir = await realpath(projectDir);
  // A narrower key (`i18n-cli>i18n: catalog:`) wins over the bare one, so it would put the registry's copy beside the
  // vendored one.
  const vendored = new Set(toVendor.map((entry) => entry.name));
  for (const key of Object.keys(overrides)) {
    if (vendored.has(overrideTarget(key))) delete overrides[key];
  }
  for (const entry of toVendor) {
    overrides[entry.name] = `file:${toPosix(path.join(realProjectDir, '.devkit-vendored', entry.dirName))}`;
  }
  workspaceDoc['overrides'] = overrides;
  await writeFile(wsPath, stringifyYaml(workspaceDoc), 'utf-8');
}

/**
 * Regenerate the lockfile against the rewritten `overrides:`. Must run in the
 * scaffold root so pnpm sees the workspace declaration.
 *
 * It resolves under the scaffold's own maturity gate: no `--config.*` flag and
 * no environment of its own, either of which would relax the gate for this one
 * command where no row can see it afterwards. `live-stack-lockfile.unit.test.ts`
 * pins the call.
 */
export async function regenerateLockfile(
  projectDir: string,
  releaseAge: ReleaseAgeDeps = nodeReleaseAgeDeps({ cwd: projectDir, log: console.log }),
): Promise<void> {
  // A version still inside the release-age gate is waited out, never exempted (`src/release-age/retry.ts`).
  const result = await installWithReleaseAgeRetry(
    () =>
      runCapture('pnpm', ['install', '--lockfile-only', '--ignore-scripts'], {
        cwd: projectDir,
        timeoutMs: 10 * 60_000,
      }),
    releaseAge,
  );
  if (result.exitCode !== 0) {
    throw new Error(
      `live-stack: pnpm install --lockfile-only failed in ${projectDir} ` +
        `(exit ${result.exitCode}):\n${result.output}`,
    );
  }
}

interface ComposeServiceBuild {
  service: string;
  context: string;
  dockerfile: string;
  contextAbs: string;
  dockerfileAbs: string;
}

/**
 * Enumerate every compose service that declares a `build:` block with a
 * dockerfile, resolved to absolute paths.
 */
async function enumerateBuildServices(projectDir: string): Promise<ComposeServiceBuild[]> {
  const composePath = path.join(projectDir, 'compose.yaml');
  const doc = await readYamlObject(composePath);
  const services = doc['services'];
  if (!services || typeof services !== 'object' || Array.isArray(services)) return [];
  const out: ComposeServiceBuild[] = [];
  for (const [service, raw] of Object.entries(services as Record<string, unknown>)) {
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) continue;
    const build = (raw as Record<string, unknown>)['build'];
    if (!build || typeof build !== 'object' || Array.isArray(build)) continue;
    const context = (build as Record<string, unknown>)['context'];
    const dockerfile = (build as Record<string, unknown>)['dockerfile'];
    if (typeof context !== 'string' || typeof dockerfile !== 'string') continue;
    const contextAbs = path.resolve(projectDir, context);
    const dockerfileAbs = path.resolve(contextAbs, dockerfile);
    out.push({ service, context, dockerfile, contextAbs, dockerfileAbs });
  }
  return out;
}

/**
 * Read a Dockerfile and produce an overlay that copies `.devkit-vendored/`
 * into the image after `WORKDIR /app` and before the first pnpm install
 * step. Returns `undefined` when no pnpm install/fetch step is found
 * (Go/other) — the caller skips that service.
 *
 * It also has pnpm hard-link packages from its store. Where the store is in
 * the layer, pnpm's default on a reflink filesystem (XFS) clones each file, and
 * the layer then stores both: the website image was 6.5 GB, and 3.5 GB linked
 * (2026-12-16). The links stay inside that layer. A store on a cache mount is
 * another filesystem, which no link crosses, so there pnpm copies as before.
 *
 * The insertion point matters TWO ways:
 *  1. It must be AFTER `WORKDIR` so the relative dest `./.devkit-vendored/`
 *     resolves to `/app/.devkit-vendored/` (not `/.devkit-vendored/`). The
 *     d1 / worker / website templates all set `WORKDIR /app` AFTER an early
 *     `RUN corepack enable`, so a naive "insert before first pnpm-y RUN"
 *     puts the COPY before WORKDIR and the linked overrides land at `/`.
 *  2. It must be BEFORE the first `pnpm install`/`pnpm fetch` so the
 *     vendored override targets exist when pnpm resolves the workspace.
 *
 * Multi-line `RUN \\` continuations are handled by walking each LOGICAL
 * statement (joining `\\`-continued lines) before regex-matching for
 * `pnpm install`/`pnpm fetch`. The d1 Dockerfile uses the multi-line form
 * `RUN --mount=type=cache,id=pnpm,target=/pnpm/store \\\n    pnpm install …`,
 * which a single-line regex would miss.
 *
 * The COPY source path is relative to the BUILD CONTEXT, which for the
 * worker/d1/website services is the scaffold root (`context: .`).
 */
export function buildOverlayDockerfile(
  canonical: string,
  vendoredRelToContext: string,
): { text: string; insertedAt: number } | undefined {
  const lines = canonical.split('\n');

  // (1) First WORKDIR line — the COPY dest resolves against this.
  let workdirIdx = -1;
  for (let i = 0; i < lines.length; i++) {
    if (/^\s*WORKDIR\s+\S+/.test(lines[i] ?? '')) {
      workdirIdx = i;
      break;
    }
  }

  // (2) First RUN statement (multi-line aware) that contains
  // `pnpm install` or `pnpm fetch`. Insertion point is the FIRST line of
  // that statement so the COPY happens before the entire `RUN \\ pnpm …`
  // block executes.
  let pnpmStartIdx = -1;
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i] ?? '';
    if (!/^\s*RUN\b/.test(line)) continue;
    let joined = line.replace(/\\\s*$/, '');
    let j = i;
    while (j < lines.length - 1 && /\\\s*$/.test(lines[j] ?? '')) {
      j++;
      joined += ' ' + (lines[j] ?? '').replace(/\\\s*$/, '');
    }
    if (/\bpnpm\s+(install|fetch)\b/.test(joined)) {
      pnpmStartIdx = i;
      break;
    }
  }
  if (pnpmStartIdx === -1) return undefined;

  // Insert immediately AFTER WORKDIR (or at the pnpm-RUN if no WORKDIR
  // exists at all — extremely unusual but handled), AND always at-or-before
  // the pnpm RUN. The Math.min clamp guarantees we never push the COPY
  // PAST the pnpm install line.
  const insertAfter = workdirIdx >= 0 ? workdirIdx : pnpmStartIdx - 1;
  let insertAt = Math.min(insertAfter + 1, pnpmStartIdx);
  // Cosmetic: if the line right after WORKDIR is blank, skip over it so the
  // overlay block doesn't visually fuse into the WORKDIR statement.
  if (insertAt < lines.length && (lines[insertAt] ?? '').trim() === '') {
    insertAt = Math.min(insertAt + 1, pnpmStartIdx);
  }

  const copyLine = `COPY ${vendoredRelToContext}/ ./.devkit-vendored/`;
  const overlaid = [
    ...lines.slice(0, insertAt),
    '# T3 acceptance overlay — vendored devkit packages for `link:` overrides.',
    copyLine,
    '# Hard links from the pnpm store, not copies: a layer holds each package once, not twice.',
    'ENV pnpm_config_package_import_method=hardlink',
    ...lines.slice(insertAt),
  ].join('\n');
  return { text: overlaid, insertedAt: insertAt };
}

/**
 * Write `Dockerfile.acceptance` next to each candidate Dockerfile + emit a
 * `compose.acceptance.yaml` override that points each service at the overlay.
 * Services whose Dockerfile pattern doesn't match (Go: no pnpm step) are
 * silently skipped — they don't need vendoring.
 *
 * Returns the list of services whose Dockerfile was overlaid.
 */
async function emitOverlays(
  projectDir: string,
  buildServices: ComposeServiceBuild[],
): Promise<string[]> {
  const overlaid: string[] = [];
  const overlayServices: Record<string, unknown> = {};

  for (const svc of buildServices) {
    if (!(await statOrUndefined(svc.dockerfileAbs))) continue;
    const canonical = await readFile(svc.dockerfileAbs, 'utf-8');

    // Compute the vendored path RELATIVE TO THIS SERVICE'S BUILD CONTEXT.
    // `vendoredAbs` is always `<projectDir>/.devkit-vendored`; `contextAbs`
    // is the service's build context. For root-context services (worker,
    // website, d1) the relative path is `.devkit-vendored`. For services
    // whose context is a subdir (Go: `./server/<name>`), the relative path
    // would escape the context — those services don't need vendoring anyway
    // because their Dockerfile is Go (no pnpm install).
    const vendoredAbs = path.join(projectDir, '.devkit-vendored');
    const relFromContext = path.relative(svc.contextAbs, vendoredAbs);
    if (relFromContext.startsWith('..') || path.isAbsolute(relFromContext)) {
      // The vendored dir is OUTSIDE this build context — the overlay COPY
      // would be invalid. Skip; this service's image build doesn't need it.
      continue;
    }
    const vendoredRel = toPosix(relFromContext);

    const overlay = buildOverlayDockerfile(canonical, vendoredRel);
    if (!overlay) {
      // No pnpm/corepack step — almost certainly a Go service. Skip.
      console.warn(
        `[live-stack] no pnpm install step in ${svc.dockerfileAbs} — ` +
          `skipping overlay for service "${svc.service}". This is expected ` +
          `for Go services; if you see this for a Node service the Dockerfile ` +
          `pattern has changed and the heuristic needs updating.`,
      );
      continue;
    }

    const overlayName = path.basename(svc.dockerfile) + '.acceptance';
    const overlayPath = path.join(path.dirname(svc.dockerfileAbs), overlayName);
    await writeFile(overlayPath, overlay.text, 'utf-8');

    // compose.acceptance.yaml uses the dockerfile path AS THE COMPOSE FILE
    // RECORDED IT — i.e. relative to the build context, same shape as the
    // canonical entry but with `.acceptance` appended.
    const dockerfileOverride =
      path.dirname(svc.dockerfile) === '.'
        ? overlayName
        : toPosix(path.join(path.dirname(svc.dockerfile), overlayName));
    overlayServices[svc.service] = { build: { dockerfile: dockerfileOverride } };
    overlaid.push(svc.service);
  }

  const composeOverlayPath = path.join(projectDir, 'compose.acceptance.yaml');
  if (Object.keys(overlayServices).length === 0) {
    // Emit an empty-but-valid compose file so `docker compose -f` doesn't
    // error out. A `services: {}` block keeps the file legal.
    await writeFile(composeOverlayPath, 'services: {}\n', 'utf-8');
  } else {
    await writeFile(
      composeOverlayPath,
      stringifyYaml({ services: overlayServices }),
      'utf-8',
    );
  }

  return overlaid;
}

/**
 * Ensure `.dockerignore` does NOT exclude `.devkit-vendored/`. The canonical
 * `.dockerignore` has no entry for it, but a future change could add
 * `node_modules/` style globs that match into vendored packages. Adding an
 * EXPLICIT `!.devkit-vendored/` is defensive and idempotent.
 */
async function pinDockerIgnore(projectDir: string): Promise<void> {
  const dockerignorePath = path.join(projectDir, '.dockerignore');
  // A host-installed scaffold's component `node_modules/` holds links to the host's devkit checkout, which a
  // component `COPY` would lay over the image's install (`Could not resolve "@galanov-and-co/i18n/registry"` at
  // `wrangler dev`). The template's `**/node_modules/` entry keeps them out; the sentinel repeats it, for a project
  // whose file lacks it, right before the vendored packages' negation.
  const sentinel = '**/node_modules/\n!.devkit-vendored/';
  let content = '';
  try {
    content = await readFile(dockerignorePath, 'utf-8');
  } catch {
    // No .dockerignore — create one with just the sentinel.
    await writeFile(
      dockerignorePath,
      '# T3 acceptance overlay — never ignore the vendored devkit packages.\n' +
        sentinel +
        '\n',
      'utf-8',
    );
    return;
  }
  if (content.includes(sentinel)) return;
  const suffix =
    (content.endsWith('\n') ? '' : '\n') +
    '\n# T3 acceptance overlay — never ignore the vendored devkit packages.\n' +
    sentinel +
    '\n';
  await writeFile(dockerignorePath, content + suffix, 'utf-8');
}

/** Public result of `prepareLiveStack`. */
export interface PreparedLiveStack {
  /** Names of devkit packages vendored into `.devkit-vendored/`. */
  readonly vendored: string[];
  /** Compose service keys whose Dockerfile was overlaid. */
  readonly services: string[];
}

/**
 * Prepare an Option-C overlay inside a generated scaffold so its
 * `docker compose build` can resolve `useLocalDeps` `link:` overrides.
 *
 * STEPS (each is idempotent):
 *  1. Parse `pnpm-workspace.yaml` `overrides:` for host-absolute `link:` paths.
 *  2. Copy each linked source into `<projectDir>/.devkit-vendored/<name>`
 *     (excluding `node_modules`, `.turbo`, `.git`), its `workspace:` peer
 *     ranges in their published form.
 *  3. Rewrite the workspace `overrides:` to point at the vendored paths.
 *  4. Regenerate the lockfile so `--frozen-lockfile` succeeds in image builds.
 *  5. For each compose service with a Dockerfile, emit `Dockerfile.acceptance`
 *     adding `COPY .devkit-vendored/` and pnpm's hard-link setting before the
 *     first `pnpm install`.
 *  6. Emit `compose.acceptance.yaml` pointing each overlaid service at its
 *     overlay Dockerfile.
 *  7. Pin `.devkit-vendored/` as `!`-listed in `.dockerignore`.
 */
export async function prepareLiveStack(projectDir: string): Promise<PreparedLiveStack> {
  // (1)
  const { toVendor, workspaceDoc } = await collectLinkedOverrides(projectDir);
  if (toVendor.length === 0) {
    // Nothing to do — the scaffold has no host `link:` overrides. Still emit
    // an empty compose overlay so `startLiveStack` can `-f` it uniformly.
    await writeFile(path.join(projectDir, 'compose.acceptance.yaml'), 'services: {}\n', 'utf-8');
    return { vendored: [], services: [] };
  }

  // (2)
  const vendoredDir = path.join(projectDir, '.devkit-vendored');
  await mkdir(vendoredDir, { recursive: true });
  for (const entry of toVendor) {
    await vendorPackage(entry, vendoredDir);
  }
  await publishVendoredPeerRanges(toVendor, vendoredDir);

  // (3)
  await rewriteOverridesToVendored(projectDir, workspaceDoc, toVendor);

  // (4)
  await regenerateLockfile(projectDir);

  // (5) + (6)
  const buildServices = await enumerateBuildServices(projectDir);
  const overlaidServices = await emitOverlays(projectDir, buildServices);

  // (7)
  await pinDockerIgnore(projectDir);

  return {
    vendored: toVendor.map((e) => e.name),
    services: overlaidServices,
  };
}

/** Public result of `startLiveStack`. */
export interface StartedLiveStack {
  /** The docker-compose project name (`-p`); pass to `stopLiveStack`. */
  readonly projectName: string;
  /** What the routed-health poll saw for each path after `up --wait`. */
  readonly routes: readonly RouteWait[];
  /**
   * The host port behind every `${HOST_…PORT:-…}` the compose file publishes,
   * as environment. Pass it to every later `docker compose` call on this
   * project, and to anything that reaches the stack (`HOST_PORT` is Traefik's).
   */
  readonly hostPorts: Readonly<Record<string, string>>;
  /** Traefik's origin on the host: `http://localhost:<HOST_PORT>`. */
  readonly origin: string;
}

/**
 * Derive the docker-compose project name for a given scaffold. Stable per
 * scaffold + PID, so a test can pre-compute the name BEFORE attempting
 * `startLiveStack` and pass it to `stopLiveStack` even when `up` failed
 * partway (e.g. one service crashed, leaving siblings running).
 */
export function liveStackProjectName(projectDir: string): string {
  return `acceptance-${path.basename(projectDir)}-${process.pid}`;
}

/**
 * Build the stack's images `acceptanceLiveStackBuildConcurrency()` services
 * at a time. `up --build` builds them all at once, four `pnpm install` steps
 * at 0.55–1.05 GiB each among them: the BuildKit container peaked at 3.9 GiB
 * and ran a shared 4.8 GiB Docker Desktop VM out of memory. One at a time it
 * peaked at 2.0 GiB (2026-10-04). Compose v5 builds through bake, which
 * ignores `COMPOSE_PARALLEL_LIMIT`, so only the services named per
 * `compose build` call bound it.
 */
interface LiveStackBuild {
  /** `docker compose` and its project and file flags. */
  readonly compose: readonly string[];
  /** When the stack's setup budget ends, in `Date.now()` time. */
  readonly deadline: number;
  /** The image file's build environment ({@link composeBuildEnv}). */
  readonly env: Record<string, string>;
  /** Each build's duration is appended here, for the setup report. */
  readonly timings: string[];
  /** The services the caller builds again ({@link startLiveStack}). */
  readonly rebuilds: readonly string[] | undefined;
}

async function buildLiveStackImages(projectDir: string, build: LiveStackBuild): Promise<void> {
  const { compose, deadline, env, timings, rebuilds } = build;
  const config = await runCapture(
    'docker',
    [...compose, 'config', '--format', 'json'],
    { cwd: projectDir, timeoutMs: 60_000 },
  );
  if (config.exitCode !== 0) {
    throw new Error(
      `live-stack: docker compose config failed in ${projectDir} ` +
        `(exit ${config.exitCode}):\n${config.output.slice(-3000)}`,
    );
  }
  const { services } = JSON.parse(config.stdout) as {
    services: Record<string, { build?: unknown }>;
  };
  const built = Object.keys(services).filter(
    (name) => services[name]?.build !== undefined,
  );
  const unbuilt = rebuilds?.filter((name) => !built.includes(name)) ?? [];
  if (unbuilt.length > 0) {
    throw new Error(`live-stack: ${unbuilt.join(', ')} in \`rebuilds\`, but ${projectDir} builds only ${built.join(', ')}`);
  }
  const concurrency = acceptanceLiveStackBuildConcurrency();
  const batches = (names: readonly string[], cacheUnread: boolean): { batch: readonly string[]; cacheUnread: boolean }[] =>
    Array.from({ length: Math.ceil(names.length / concurrency) }, (_, i) => ({
      batch: names.slice(i * concurrency, (i + 1) * concurrency),
      cacheUnread,
    }));
  const order =
    rebuilds === undefined
      ? batches(built, false)
      : [
          ...batches(built.filter((name) => !rebuilds.includes(name)), true),
          ...batches(built.filter((name) => rebuilds.includes(name)), false),
        ];
  for (const { batch, cacheUnread } of order) {
    const started = Date.now();
    const result = await runCapture('docker', [...compose, 'build', ...batch], {
      cwd: projectDir,
      timeoutMs: Math.max(deadline - Date.now(), 1),
      env,
    });
    timings.push(`build ${batch.join(' ')} ${seconds(started)}`);
    if (result.exitCode !== 0) {
      throw new Error(
        `live-stack: docker compose build ${batch.join(' ')} ${failure(result)} in ` +
          `${projectDir} (exit ${result.exitCode}; ${timings.join(', ')}):\n${result.output.slice(-3000)}`,
      );
    }
    if (cacheUnread) {
      const emptied = Date.now();
      await emptyAcceptanceBuilder(process.env[BUILDX_BUILDER_ENV], `after building ${batch.join(' ')}`);
      timings.push(`prune ${seconds(emptied)}`);
    }
  }
}

/** Whole seconds since `started`, as `<n> s`. */
function seconds(started: number): string {
  return `${String(Math.round((Date.now() - started) / 1000))} s`;
}

/** How a setup step ended: killed at the live-stack deadline, or failed on its own. */
function failure(result: { timedOut: boolean }): string {
  return result.timedOut
    ? `hit the live-stack setup deadline (${ACCEPTANCE_LIVE_STACK_TIMEOUT_ENV}) and was killed`
    : 'failed';
}

/**
 * Build the live stack's images (`buildLiveStackImages`), then bring it up
 * with `docker compose up -d --wait --no-build`,
 * applying both the canonical `compose.yaml` and the overlay
 * `compose.acceptance.yaml`. Throws on a non-zero exit; the caller's
 * `afterAll` should still call `stopLiveStack` with the same
 * `liveStackProjectName(projectDir)` to clean up any partially-started
 * containers.
 *
 * `projectName` is unique per invocation (`acceptance-<dirname>-<pid>`) so
 * parallel CI runs do not collide on container names.
 *
 * `up --wait` returning is not the stack being reachable: Traefik adds a
 * healthchecked service's router only after the healthy event, and a request
 * in between gets Traefik's 404 (gco-devkit#552). So this then polls every
 * routed health path in `compose.yaml` through Traefik until each answers
 * 2xx, and throws naming the paths that did not within `routeTimeoutMs`.
 *
 * `rebuilds` names every service the caller builds again after this returns.
 * Those build last and keep their build cache; the builder is emptied after
 * each batch of the others, whose layers nothing reads again once the image is
 * in the daemon's store. Left out, every layer stays in the cache beside the
 * images, the same layers twice.
 *
 * No port is fixed: every `${HOST_…PORT:-<default>}` the compose file
 * publishes gets a free host port (`opts.hostPorts`, or chosen here), so two
 * stacks on one box never collide. Traefik listens on `HOST_PORT`, as the
 * compose file and the e2e package's global setup both read it.
 */
export async function startLiveStack(
  projectDir: string,
  opts: {
    timeoutMs?: number;
    routeTimeoutMs?: number;
    /** Host ports to publish on; default: a free one per variable. */
    hostPorts?: Readonly<Record<string, string>>;
    /** The services the caller builds again; default: any, so no cache is dropped. */
    rebuilds?: readonly string[];
  } = {},
): Promise<StartedLiveStack> {
  const projectName = liveStackProjectName(projectDir);
  const composeText = await readFile(path.join(projectDir, 'compose.yaml'), 'utf-8');
  const hostPorts = opts.hostPorts ?? (await freeComposeHostPorts(composeText));
  // A variable left to its default binds the fixed port this exists to avoid.
  // `HOST_PORT` is required: the route poll below reaches Traefik on it.
  const unmapped = [...new Set(['HOST_PORT', ...composeHostPortVars(composeText)])].filter(
    (name) => hostPorts[name] === undefined,
  );
  if (unmapped.length > 0) {
    throw new Error(
      `live-stack: no host port for ${unmapped.join(', ')} in ${projectDir}/compose.yaml; ` +
        'every published port must be a free one, never its default',
    );
  }
  // The engine turn first: whatever it takes counts against neither the
  // stack's deadline nor the setup report.
  const buildEnv = await composeBuildEnv();
  const setupStarted = Date.now();
  const budgetMs = opts.timeoutMs ?? acceptanceLiveStackTimeoutMs();
  const deadline = setupStarted + budgetMs;
  // Each step's duration, so a setup killed at the deadline shows where the time went.
  const timings: string[] = [];
  const compose = [
    'compose',
    '-p',
    projectName,
    '-f',
    'compose.yaml',
    '-f',
    'compose.acceptance.yaml',
  ];
  await buildLiveStackImages(projectDir, { compose, deadline, env: buildEnv, timings, rebuilds: opts.rebuilds });
  // `--no-build`: an image the loop above did not build fails here by name,
  // rather than Compose building it alongside the stack's other services.
  const upStarted = Date.now();
  const result = await runCapture('docker', [...compose, 'up', '-d', '--wait', '--no-build'], {
    cwd: projectDir,
    timeoutMs: Math.max(deadline - Date.now(), 1),
    env: { ...hostPorts },
  });
  timings.push(`up ${seconds(upStarted)}`);
  if (result.exitCode !== 0) {
    // `docker compose up --wait` reports only the service lifecycle in its
    // own failure output (for example, "postgres-migrate-main ... exit 1").
    // The actionable error is in the one-shot service's container log, so
    // collect it before the caller's `afterAll` tears the partially started
    // project down. Diagnostics must never mask the original `up` failure.
    const [status, logs] = await Promise.allSettled([
      runCapture('docker', [...compose, 'ps', '--all'], {
        cwd: projectDir,
        timeoutMs: 30_000,
      }),
      runCapture(
        'docker',
        [
          ...compose,
          'logs',
          '--no-color',
          '--tail',
          '200',
          // The one-shot migration service of the `full-multi-stack` shape:
          // its one Postgres database, which both Go services bind. Its two
          // D1s make every worker binding ambiguous, so no worker migrates a
          // D1 and no `worker-d1-migrate-*` service exists here — naming one
          // would make `compose logs` exit non-zero and cost us the postgres
          // logs too, which is the diagnostic we actually need. The database
          // and its schemas job come first: a failed `schemas-main` printed
          // nothing of its own without them (gco-devkit#1255).
          'postgres-main',
          'schemas-main',
          'postgres-migrate-main',
        ],
        { cwd: projectDir, timeoutMs: 30_000 },
      ),
    ]);
    const formatDiagnostic = (
      label: string,
      capture: PromiseSettledResult<Awaited<ReturnType<typeof runCapture>>>,
      tail: number,
    ): string => {
      if (capture.status === 'rejected') {
        const reason =
          capture.reason instanceof Error ? capture.reason.message : String(capture.reason);
        return `${label} capture failed: ${reason}`;
      }
      return `${label} (exit ${capture.value.exitCode}):\n${capture.value.output.slice(-tail)}`;
    };
    // A long-running service that never turned healthy prints its reason only in its
    // own log, which the fixed list above does not name (packed run 44182296011: both
    // Go services `(unhealthy)` and nothing to say why).
    const unhealthy = await runCapture('docker', [...compose, 'ps', '--all', '--format', 'json'], {
      cwd: projectDir,
      timeoutMs: 30_000,
    }).then(
      (ps) => (ps.exitCode === 0 ? unhealthyServices(ps.stdout) : []),
      () => [],
    );
    const unhealthyLogs =
      unhealthy.length === 0
        ? ''
        : '\n\n' +
          formatDiagnostic(
            `unhealthy ${unhealthy.join(', ')} logs --tail 200`,
            (
              await Promise.allSettled([
                runCapture('docker', [...compose, 'logs', '--no-color', '--tail', '200', ...unhealthy], {
                  cwd: projectDir,
                  timeoutMs: 30_000,
                }),
              ])
            )[0],
            12_000,
          );
    throw new Error(
      `live-stack: docker compose up ${failure(result)} in ${projectDir} ` +
        `(exit ${result.exitCode}; ${timings.join(', ')}):\n${result.output.slice(-3000)}\n\n` +
        `${formatDiagnostic('compose ps --all', status, 3000)}\n\n` +
        formatDiagnostic('postgres, schemas and migration logs --tail 200', logs, 12_000) +
        unhealthyLogs,
    );
  }
  const paths = routedHealthPaths(composeText);
  if (paths.length === 0) {
    // Every live-stack scenario routes a healthchecked service. An empty set
    // means the derivation no longer reads this compose file, and waiting on
    // nothing would bring the race back without a word.
    throw new Error(
      `live-stack: no Traefik-routed service with an HTTP healthcheck found in ${projectDir}/compose.yaml; ` +
        'cannot wait for routes before the smoke run',
    );
  }
  // The process environment wins over the project's `.env` in Compose, so a
  // `.env` naming `HOST_PORT` cannot move Traefik off the port polled here.
  const origin = `http://localhost:${hostPorts['HOST_PORT']}`;
  const routes = await waitForRoutedHealth(origin, paths, {
    timeoutMs: opts.routeTimeoutMs ?? 60_000,
  });
  console.info(
    `live-stack: ${projectName} set up in ${seconds(setupStarted)} of a ` +
      `${String(Math.round(budgetMs / 1000))} s budget (${timings.join(', ')})`,
  );
  return { projectName, routes, hostPorts, origin };
}

/**
 * Stop and DELETE volumes + orphans for a running live stack. Looks up the
 * stack BY PROJECT NAME ONLY (no `-f`), so cleanup works even after the
 * scaffold's compose files have been deleted (e.g. when `cleanupDir` ran
 * before the docker stack was torn down). Surfaces any failure via console
 * (so it's visible in test output) but never throws — an `afterAll` cleanup
 * must not mask the test's own failure.
 */
export async function stopLiveStack(
  projectDir: string,
  projectName: string,
): Promise<void> {
  const result = await runCapture(
    'docker',
    [
      'compose',
      '-p',
      projectName,
      'down',
      '-v',
      '--remove-orphans',
      // The project name carries the PID, so every run builds its own images.
      // Without this, one e2e live-stack run left 8 `acceptance-*` images
      // (~9 GB) behind (gco-devkit#552). `local` removes only the images this
      // project built, never a pulled base image.
      '--rmi',
      'local',
      '--timeout',
      '10',
    ],
    { cwd: projectDir, timeoutMs: 3 * 60_000 },
  );
  if (result.exitCode !== 0) {
    console.warn(
      `[live-stack] docker compose down failed for project "${projectName}" ` +
        `(exit ${result.exitCode}). Output (tail):\n` +
        result.output.slice(-2000),
    );
  }
}
