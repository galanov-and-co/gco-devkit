#!/usr/bin/env node
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import net from 'node:net';
import path from 'node:path';
import semver from 'semver';

import { bakeWorkaroundEnv, readComposeShortVersion } from './compose-bake-workaround.js';

// ---------------------------------------------------------------------------
// Types
// ---------------------------------------------------------------------------

/** Dynamic map of HOST_*_PORT env var names to their default port numbers. */
export type PortMap = Record<string, number>;

const PRIMARY_HOST_PORT_KEY = 'HOST_PORT';
const COMPOSE_PROJECT_NAME_KEY = 'COMPOSE_PROJECT_NAME';
const ALLOW_EXTERNAL_PROJECT_NAME_KEY = 'STACK_ALLOW_EXTERNAL_COMPOSE_PROJECT_NAME';
const STACK_ROOT_KEY = 'STACK_ROOT';
const GCO_SPEC_FILENAME = '.gco.spec.json';

// ---------------------------------------------------------------------------
// Port auto-discovery from compose YAML
// ---------------------------------------------------------------------------

/**
 * Regex matching `${HOST_PORT:-<default>}` or `${HOST_<NAME>_PORT:-<default>}`
 * inside compose ports entries. Extracts the env var name and the default port value.
 */
const HOST_PORT_PATTERN = /\$\{(HOST_(?:\w+_)?PORT):-(\d+)}/g;

/**
 * Parses raw compose YAML text for `${HOST_*_PORT:-<default>}` patterns.
 * Returns a map of env var names to their default port values.
 */
export function discoverPorts(yamlText: string): PortMap {
  const ports: PortMap = {};
  for (const match of yamlText.matchAll(HOST_PORT_PATTERN)) {
    const key = match[1];
    const rawDefault = match[2];
    if (!key || !rawDefault) continue;
    const defaultPort = parseInt(rawDefault, 10);
    if (!isNaN(defaultPort)) {
      ports[key] = defaultPort;
    }
  }
  return ports;
}

// ---------------------------------------------------------------------------
// Port naming validation
// ---------------------------------------------------------------------------

/**
 * Regex matching bare host:container port mappings that do NOT use HOST_*_PORT.
 * Matches lines like `- "8080:80"` or `- "6379:6379"` but not commented lines.
 * Skips lines that contain `${HOST_` (those use the pattern correctly).
 */
const BARE_PORT_PATTERN = /^[ \t]*-\s*"?((?:\d+\.\d+\.\d+\.\d+:)?\d+:\d+)"?\s*$/gm;

/**
 * Validates that all host port mappings in compose YAML use the `${HOST_*_PORT:-...}` pattern.
 * Throws an error with an actionable message if bare port mappings are found.
 * Ignores commented-out lines and container-only port entries (no host mapping).
 */
export function validatePortNaming(yamlText: string): void {
  // Strip commented lines before checking
  const uncommented = yamlText
    .split('\n')
    .filter((line) => !/^\s*#/.exec(line))
    .join('\n');

  const violations: string[] = [];
  for (const match of uncommented.matchAll(BARE_PORT_PATTERN)) {
    const portMapping = match[1];
    if (portMapping) {
      violations.push(portMapping);
    }
  }

  if (violations.length > 0) {
    const details = violations
      .map((v) => {
        const parts = v.split(':');
        const hostPort = parts[parts.length - 2];
        const containerPort = parts[parts.length - 1];
        return (
          `  Port "${v}" does not use HOST_*_PORT pattern.\n` +
          `  Use "\${HOST_<NAME>_PORT:-${hostPort}}:${containerPort}" instead.`
        );
      })
      .join('\n');

    throw new Error(
      `Port naming convention violation in compose.yaml:\n${details}\n\n` +
        'All host port mappings must use the ${HOST_*_PORT:-<default>} pattern\n' +
        'to enable automatic port conflict resolution.',
    );
  }
}

// ---------------------------------------------------------------------------
// Docker Compose version check
// ---------------------------------------------------------------------------

const MIN_COMPOSE_VERSION = '2.22.0';

/**
 * Parses the `docker compose version` output and validates v2.22+ is installed.
 * Throws an error with upgrade instructions if the version is too old or unparseable.
 */
export function parseComposeVersion(versionOutput: string): void {
  const versionMatch = /v?(\d+\.\d+\.\d+)/.exec(versionOutput);
  if (!versionMatch?.[1]) {
    throw new Error(
      `Could not parse Docker Compose version from: ${versionOutput}\n` +
        'Run "docker compose version" to check your installation.',
    );
  }

  const version = versionMatch[1];
  if (!semver.gte(version, MIN_COMPOSE_VERSION)) {
    throw new Error(
      `Docker Compose v2.22+ is required for file watching (--watch).\n` +
        `Current version: v${version}\n` +
        'Update: https://docs.docker.com/compose/install/',
    );
  }
}

// ---------------------------------------------------------------------------
// Compose args builder
// ---------------------------------------------------------------------------

/**
 * Builds the final args array for `docker compose up`.
 * Adds `--watch` unless `-d` or `--detach` is present in extra args.
 */
export function buildComposeArgs(extraArgs: string[]): string[] {
  const hasDetach = extraArgs.includes('-d') || extraArgs.includes('--detach');
  if (hasDetach) {
    return [...extraArgs];
  }
  return [...extraArgs, '--watch'];
}

// ---------------------------------------------------------------------------
// Startup output formatting
// ---------------------------------------------------------------------------

/**
 * Returns a clickable localhost URL for the primary stack entrypoint.
 */
export function formatPrimaryUrl(ports: PortMap): string | null {
  const hostPort = ports[PRIMARY_HOST_PORT_KEY];
  if (typeof hostPort !== 'number' || isNaN(hostPort)) {
    return null;
  }
  return `http://localhost:${hostPort}`;
}

/**
 * Formats stack startup lines shown before `docker compose up`.
 */
export function formatPortSummaryLines(ports: PortMap): string[] {
  const lines: string[] = [];
  const primaryUrl = formatPrimaryUrl(ports);
  if (primaryUrl) {
    lines.push(`Local URL: ${primaryUrl}`);
  }
  lines.push('Ports:');
  for (const [key, port] of Object.entries(ports)) {
    lines.push(`  ${key}=${port}`);
  }
  return lines;
}

/**
 * Formats startup lines for the already-running flow using local config values.
 */
export function formatConfigPortSummaryLines(ports: PortMap): string[] {
  return [
    ...formatPortSummaryLines(ports),
    'Note: displayed ports are based on local config (.env + compose defaults).',
  ];
}

/**
 * Returns a warning when COMPOSE_PROJECT_NAME is set in the environment.
 *
 * The environment outranks `.env`, so an externally set value replaces the name derived from this
 * checkout — a deliberate override, and the one way to put two checkouts back in one project.
 */
export function getComposeProjectNamePreflightWarning(
  derivedName: string,
  env: NodeJS.ProcessEnv = process.env,
): string | null {
  const composeProjectName = env[COMPOSE_PROJECT_NAME_KEY]?.trim();
  if (!composeProjectName) {
    return null;
  }

  if (composeProjectName === derivedName) {
    return null;
  }

  if (env[ALLOW_EXTERNAL_PROJECT_NAME_KEY]?.trim() === '1') {
    return null;
  }

  return (
    `Warning: ${COMPOSE_PROJECT_NAME_KEY} is set in the environment to "${composeProjectName}".\n` +
    `The environment outranks .env, so this overrides "${derivedName}", the project name derived ` +
    'from this checkout path.\n' +
    'Every checkout started with this value shares one Compose project, and so shares its ' +
    'containers, volumes and networks.\n' +
    `If this is intentional, set ${ALLOW_EXTERNAL_PROJECT_NAME_KEY}=1 to suppress this warning.`
  );
}

// ---------------------------------------------------------------------------
// Compose project name derivation
// ---------------------------------------------------------------------------

/** Characters Compose does not accept in a project name. */
const INVALID_PROJECT_NAME_CHARS = /[^a-z0-9_-]+/g;
/** A Compose project name must start with an alphanumeric character. */
const LEADING_NON_ALPHANUMERIC = /^[^a-z0-9]+/;
const TRAILING_SEPARATORS = /[-_]+$/;
const PROJECT_NAME_DIGEST_LENGTH = 8;
const PROJECT_NAME_FALLBACK_BASE = 'stack';

/**
 * Sanitises a directory basename into the alphabet Compose accepts for a project name:
 * lowercase alphanumerics, `-` and `_`, starting with an alphanumeric.
 * Falls back to a fixed base when nothing usable survives.
 */
export function sanitiseProjectNameBase(basename: string): string {
  const sanitised = basename
    .toLowerCase()
    .replace(INVALID_PROJECT_NAME_CHARS, '-')
    .replace(LEADING_NON_ALPHANUMERIC, '')
    .replace(TRAILING_SEPARATORS, '');

  return sanitised.length > 0 ? sanitised : PROJECT_NAME_FALLBACK_BASE;
}

/**
 * Derives a Compose project name unique to this checkout: the sanitised directory basename
 * followed by a short digest of the checkout's absolute path.
 *
 * Two checkouts of one repository can share a basename — two clones under different parents do, and
 * so do the per-runner `_work/<repo>/<repo>` checkouts of two self-hosted runners. The basename
 * alone — Compose's own default — then makes Compose treat them as a single project and share their
 * containers, volumes, networks and built image tags. The path digest is what separates them. It is
 * deterministic, so `up` and `down` resolve the same project, and so does a `docker compose` command
 * typed by hand in either checkout.
 */
export function deriveProjectName(projectRoot: string): string {
  const absolutePath = path.resolve(projectRoot);
  const digest = createHash('sha256')
    .update(absolutePath)
    .digest('hex')
    .slice(0, PROJECT_NAME_DIGEST_LENGTH);

  return `${sanitiseProjectNameBase(path.basename(absolutePath))}-${digest}`;
}

/** Outcome of reconciling the derived project name against the one stored in `.env`. */
export interface ComposeProjectNameResolution {
  /**
   * The name `.env` carries after reconciliation — the stored one whenever `.env` already carries
   * one, otherwise the derived one just written. This is not necessarily the name Compose
   * resolves: an exported `COMPOSE_PROJECT_NAME` outranks the file. Use
   * {@link resolveEffectiveProjectName} for the name Compose actually uses.
   */
  projectName: string;
  /** True when the derived name was written to `.env`. */
  written: boolean;
  /** Set when `.env` stores a name other than the derived one. */
  warning: string | null;
}

/**
 * Ensures `.env` carries a COMPOSE_PROJECT_NAME, writing the derived name only when absent.
 *
 * A stored value is never overwritten, so a developer can pin one. A stored value that disagrees
 * with the derived one — a `.env` copied between checkouts — is reported instead, because it
 * silently puts both checkouts back in a single Compose project.
 */
export function ensureComposeProjectName(
  envPath: string,
  derivedName: string,
): ComposeProjectNameResolution {
  const storedName = readEnvValue(envPath, COMPOSE_PROJECT_NAME_KEY);

  if (storedName === null) {
    appendEnvEntry(envPath, COMPOSE_PROJECT_NAME_KEY, derivedName);
    return { projectName: derivedName, written: true, warning: null };
  }

  if (storedName === derivedName) {
    return { projectName: storedName, written: false, warning: null };
  }

  return {
    projectName: storedName,
    written: false,
    warning:
      `Warning: .env pins ${COMPOSE_PROJECT_NAME_KEY}="${storedName}", but this checkout derives ` +
      `"${derivedName}".\n` +
      'A .env copied from another checkout puts both in one Compose project, sharing their ' +
      'containers, volumes and networks.\n' +
      `Remove the ${COMPOSE_PROJECT_NAME_KEY} line from ${envPath} to restore per-checkout ` +
      'isolation, or keep it if the shared project is deliberate.',
  };
}

/**
 * Resolves the project name Compose will actually use, applying Compose's own precedence:
 * an exported `COMPOSE_PROJECT_NAME` outranks `.env`, which outranks the derived name.
 *
 * `ensureComposeProjectName` reconciles the last two. This applies the environment on top of that,
 * so what is reported to the developer is the name Compose resolves rather than the name `.env`
 * happens to hold.
 */
export function resolveEffectiveProjectName(
  envFileProjectName: string,
  env: NodeJS.ProcessEnv = process.env,
): string {
  const fromEnvironment = env[COMPOSE_PROJECT_NAME_KEY]?.trim();
  return fromEnvironment ? fromEnvironment : envFileProjectName;
}

// ---------------------------------------------------------------------------
// Port availability check
// ---------------------------------------------------------------------------

/**
 * Checks whether a TCP port is free by attempting to bind a server to it.
 * Returns true if the port is available, false if it is already in use.
 */
export function checkPortFree(port: number): Promise<boolean> {
  return new Promise((resolve) => {
    const server = net.createServer();
    server.once('error', () => resolve(false));
    server.listen(port, '0.0.0.0', () => {
      server.close(() => resolve(true));
    });
  });
}

// ---------------------------------------------------------------------------
// .env upsert
// ---------------------------------------------------------------------------

/**
 * Upserts HOST_*_PORT values in a .env file.
 * Existing HOST_*_PORT lines are removed; new values are appended.
 * All other lines are preserved unchanged.
 * Creates the file if it does not exist.
 */
export function upsertEnvPorts(envPath: string, ports: PortMap): void {
  const existing = fs.existsSync(envPath) ? fs.readFileSync(envPath, 'utf8') : '';
  const portKeySet = new Set<string>(Object.keys(ports));

  const preserved = existing
    .split('\n')
    .filter((line) => {
      const key = line.split('=')[0]?.trim();
      return key === undefined || !portKeySet.has(key);
    })
    .join('\n');

  const newEntries = Object.entries(ports)
    .map(([key, value]) => `${key}=${value}`)
    .join('\n');

  // Ensure there is a newline separator between preserved content and new entries
  const separator = preserved.length > 0 && !preserved.endsWith('\n') ? '\n' : '';
  fs.writeFileSync(envPath, `${preserved}${separator}${newEntries}\n`);
}

/**
 * Appends a `KEY=value` entry to a .env file, creating the file if it does not exist.
 * All existing content is preserved unchanged.
 */
function appendEnvEntry(envPath: string, key: string, value: string): void {
  const existing = fs.existsSync(envPath) ? fs.readFileSync(envPath, 'utf8') : '';
  const separator = existing.length > 0 && !existing.endsWith('\n') ? '\n' : '';
  fs.writeFileSync(envPath, `${existing}${separator}${key}=${value}\n`);
}

// ---------------------------------------------------------------------------
// Read .env
// ---------------------------------------------------------------------------

/** A value wrapped in one matched pair of single or double quotes. */
const QUOTED_ENV_VALUE = /^(['"])([\s\S]*)\1$/;

/**
 * Strips one matched pair of surrounding quotes, as Compose's own `.env` parser does.
 *
 * Compose reads `COMPOSE_PROJECT_NAME="name"` as `name`. Comparing the derived name against the
 * raw `"name"` instead would report a mismatch — and warn about a shared Compose project — for a
 * checkout that is in fact correctly pinned and correctly isolated.
 */
function stripSurroundingQuotes(value: string): string {
  return QUOTED_ENV_VALUE.exec(value)?.[2] ?? value;
}

/**
 * Reads a single `KEY=value` entry from a .env file, or null when the key is absent or empty.
 * A repeated key resolves to its last assignment, matching Compose's own .env precedence, and a
 * quoted value is unquoted the way Compose unquotes it.
 */
export function readEnvValue(envPath: string, key: string): string | null {
  if (!fs.existsSync(envPath)) {
    return null;
  }

  let resolved: string | null = null;
  const content = fs.readFileSync(envPath, 'utf8');
  for (const line of content.split('\n')) {
    const eqIndex = line.indexOf('=');
    if (eqIndex === -1) continue;
    if (line.slice(0, eqIndex).trim() !== key) continue;
    const value = stripSurroundingQuotes(line.slice(eqIndex + 1).trim());
    if (value.length > 0) {
      resolved = value;
    }
  }

  return resolved;
}

/**
 * Reads HOST_*_PORT values from a .env file, falling back to discovered defaults.
 */
function readPortsFromEnv(envPath: string, defaults: PortMap): PortMap {
  const ports: PortMap = { ...defaults };

  if (!fs.existsSync(envPath)) {
    return ports;
  }

  const validKeys = new Set(Object.keys(defaults));
  const content = fs.readFileSync(envPath, 'utf8');
  for (const line of content.split('\n')) {
    const eqIndex = line.indexOf('=');
    if (eqIndex === -1) continue;
    const key = line.slice(0, eqIndex).trim();
    const value = line.slice(eqIndex + 1).trim();
    if (validKeys.has(key)) {
      const parsed = parseInt(value, 10);
      if (!isNaN(parsed)) {
        ports[key] = parsed;
      }
    }
  }

  return ports;
}

// ---------------------------------------------------------------------------
// Offset finder
// ---------------------------------------------------------------------------

const MAX_OFFSET_ATTEMPTS = 200;

/**
 * Finds a port offset (1-200) such that all service ports at
 * `defaults[key] + offset` are simultaneously free.
 *
 * Accepts an injectable `checkFn` for testing.
 * Offset 0 is tried first (use existing ports if all are free).
 */
export async function findFreeOffset(
  defaults: PortMap,
  checkFn: (port: number) => Promise<boolean> = checkPortFree,
): Promise<number> {
  const entries = Object.entries(defaults);

  // Try offset 0 first (current configured ports are all free)
  const allFreeAtZero = await Promise.all(entries.map(([, port]) => checkFn(port))).then(
    (results) => results.every(Boolean),
  );

  if (allFreeAtZero) {
    return 0;
  }

  // Try random offsets between 1 and 200
  for (let attempt = 0; attempt < MAX_OFFSET_ATTEMPTS; attempt++) {
    const offset = Math.floor(Math.random() * 200) + 1;
    const checks = await Promise.all(entries.map(([, port]) => checkFn(port + offset)));
    if (checks.every(Boolean)) {
      return offset;
    }
  }

  throw new Error(
    `Could not find a free port offset after ${MAX_OFFSET_ATTEMPTS} attempts. ` +
      'Free up some ports and retry.',
  );
}

// ---------------------------------------------------------------------------
// Compose include parsing
// ---------------------------------------------------------------------------

/**
 * Regex matching compose `include` entries.
 * Handles both simple string form (`- compose.server.yaml`) and
 * object form (`- path: compose.server.yaml`).
 */
const INCLUDE_SIMPLE_PATTERN = /^include:\s*\n((?:\s+-\s+.+\n?)*)/m;
const INCLUDE_ENTRY_PATTERN = /^\s+-\s+(?:path:\s*)?(.+)$/gm;

/**
 * Parses `include` entries from raw compose YAML text.
 * Returns an array of file paths referenced by the include directive.
 */
export function parseIncludes(yamlText: string): string[] {
  const blockMatch = INCLUDE_SIMPLE_PATTERN.exec(yamlText);
  if (!blockMatch?.[1]) return [];

  const block = blockMatch[1];
  const paths: string[] = [];
  for (const match of block.matchAll(INCLUDE_ENTRY_PATTERN)) {
    const entry = match[1]?.trim();
    if (entry) {
      paths.push(entry);
    }
  }
  return paths;
}

// ---------------------------------------------------------------------------
// Compose file resolution
// ---------------------------------------------------------------------------

/**
 * Reads compose YAML content from COMPOSE_FILE env var (colon-separated paths)
 * or defaults to `compose.yaml` in the project root (following `include` directives).
 */
function readComposeYaml(projectRoot: string): string {
  const composeFile = process.env['COMPOSE_FILE'];

  if (composeFile) {
    const files = composeFile.split(':');
    return files
      .map((f) => {
        const resolved = path.isAbsolute(f) ? f : path.join(projectRoot, f);
        return fs.readFileSync(resolved, 'utf8');
      })
      .join('\n');
  }

  const mainPath = path.join(projectRoot, 'compose.yaml');
  const mainContent = fs.readFileSync(mainPath, 'utf8');

  const includes = parseIncludes(mainContent);
  const includedContents = includes.map((f) => {
    const resolved = path.isAbsolute(f) ? f : path.join(projectRoot, f);
    return fs.readFileSync(resolved, 'utf8');
  });

  return [mainContent, ...includedContents].join('\n');
}

// ---------------------------------------------------------------------------
// Project root resolution
// ---------------------------------------------------------------------------

function assertProjectRoot(projectRoot: string): void {
  const specPath = path.join(projectRoot, GCO_SPEC_FILENAME);
  if (!fs.existsSync(specPath)) {
    throw new Error(
      `${STACK_ROOT_KEY} must point to a GCO project root containing ${GCO_SPEC_FILENAME}. ` +
        `Missing: ${specPath}`,
    );
  }

  const composePath = path.join(projectRoot, 'compose.yaml');
  if (!fs.existsSync(composePath)) {
    throw new Error(`GCO project root is missing compose.yaml: ${composePath}`);
  }
}

/**
 * Finds the GCO project root from the current directory.
 *
 * The command may run inside a generated app nested in another Git repository,
 * so Git root is deliberately not used as the stack root.
 */
export function findProjectRoot(
  startDir = process.cwd(),
  env: NodeJS.ProcessEnv = process.env,
): string {
  const explicitRoot = env[STACK_ROOT_KEY]?.trim();
  if (explicitRoot) {
    const resolved = path.resolve(explicitRoot);
    assertProjectRoot(resolved);
    return resolved;
  }

  let current = path.resolve(startDir);
  while (true) {
    if (fs.existsSync(path.join(current, GCO_SPEC_FILENAME))) {
      assertProjectRoot(current);
      return current;
    }

    const parent = path.dirname(current);
    if (parent === current) {
      throw new Error(
        `Could not find ${GCO_SPEC_FILENAME} from ${path.resolve(startDir)}. ` +
          `Run ${STACK_ROOT_KEY}=<project-root> start-stack if you need to override root detection.`,
      );
    }
    current = parent;
  }
}

// ---------------------------------------------------------------------------
// Compose helpers
// ---------------------------------------------------------------------------

/**
 * Returns true if any Docker Compose service is currently running.
 */
function isComposeRunning(projectRoot: string): boolean {
  const result = spawnSync('docker', ['compose', 'ps', '--status', 'running', '--quiet'], {
    cwd: projectRoot,
    encoding: 'utf8',
  });
  const stdout = result.stdout ?? '';
  return stdout.trim().length > 0;
}

/**
 * Checks Docker Compose version by running `docker compose version --short`, and returns the
 * version string as printed.
 */
function checkComposeVersion(): string {
  const version = readComposeShortVersion();
  parseComposeVersion(version ?? '');
  return version ?? '';
}

/**
 * Runs `docker compose up`. `extraEnv` is added to the inherited environment — the only way to
 * hand Buildx a variable, which it never reads from `.env`.
 */
function execComposeUp(projectRoot: string, args: string[], extraEnv: Record<string, string>): void {
  const result = spawnSync('docker', ['compose', 'up', ...args], {
    cwd: projectRoot,
    stdio: 'inherit',
    env: { ...process.env, ...extraEnv },
  });
  if (result.status !== null && result.status !== 0) {
    process.exit(result.status);
  }
  if (result.signal) {
    process.kill(process.pid, result.signal);
  }
}

// ---------------------------------------------------------------------------
// Main
// ---------------------------------------------------------------------------

/** Exported for tests; `argv` is the arguments after the script path. */
export async function main(argv: string[] = process.argv.slice(2)): Promise<void> {
  // Strip pnpm's '--' separator (pnpm stack:up -- -d passes ['--', '-d'])
  const extraArgs = argv.filter((arg) => arg !== '--');
  const projectRoot = findProjectRoot();
  const envPath = path.join(projectRoot, '.env');

  // Claim a per-checkout Compose project before anything consults Docker. Every compose command
  // below resolves its project from .env, isComposeRunning included — and an unnamed project falls
  // back to the directory basename, which two checkouts of one repository share.
  const derivedProjectName = deriveProjectName(projectRoot);
  const resolvedProject = ensureComposeProjectName(envPath, derivedProjectName);
  // Report the name Compose resolves, not the name .env holds — an exported COMPOSE_PROJECT_NAME
  // outranks the file, and a printed name that disagrees with the one every subsequent compose
  // command uses is worse than none.
  console.log(`Compose project: ${resolveEffectiveProjectName(resolvedProject.projectName)}`);
  if (resolvedProject.written) {
    console.log(`Wrote ${COMPOSE_PROJECT_NAME_KEY}=${derivedProjectName} to ${envPath}`);
  }
  if (resolvedProject.warning) {
    console.warn(resolvedProject.warning);
  }

  const composeProjectWarning = getComposeProjectNamePreflightWarning(derivedProjectName);

  if (composeProjectWarning) {
    console.warn(composeProjectWarning);
  }

  // Check Docker Compose version (v2.22+ required for --watch)
  const composeVersion = checkComposeVersion();
  // TEMPORARY (gco-devkit#1100, retired by gco-devkit#1109): remove once a Compose release carrying
  // docker/compose#14325 ships.
  const upEnv = bakeWorkaroundEnv(composeVersion);
  if (Object.keys(upEnv).length > 0) {
    console.warn(
      `Compose ${composeVersion}: setting BUILDX_BAKE_ENTITLEMENTS_FS=0 for this run, which switches off ` +
        "bake's filesystem entitlement checks, until a Compose release carries docker/compose#14325.",
    );
  }

  // Auto-discover ports from compose YAML
  const yamlContent = readComposeYaml(projectRoot);
  validatePortNaming(yamlContent);
  const defaults = discoverPorts(yamlContent);
  const currentPorts = readPortsFromEnv(envPath, defaults);

  // If the stack is already running, ports belong to our own containers — skip check.
  if (isComposeRunning(projectRoot)) {
    console.log('Stack is already running. Starting compose (ports owned by our containers)...');
    for (const line of formatConfigPortSummaryLines(currentPorts)) {
      console.log(line);
    }
    console.log('\n');
    execComposeUp(projectRoot, buildComposeArgs(extraArgs), upEnv);
    return;
  }

  const offset = await findFreeOffset(currentPorts);

  if (offset === 0) {
    // All ports are free — start directly
    for (const line of formatPortSummaryLines(currentPorts)) {
      console.log(line);
    }
    console.log('\n');

    execComposeUp(projectRoot, buildComposeArgs(extraArgs), upEnv);
    return;
  }

  // Ports are busy — shift and update .env
  const newPorts: PortMap = {};
  for (const [key, defaultPort] of Object.entries(defaults)) {
    newPorts[key] = defaultPort + offset;
  }

  upsertEnvPorts(envPath, newPorts);

  console.log(`Port conflict — applied offset +${offset}:`);
  for (const line of formatPortSummaryLines(newPorts)) {
    console.log(line);
  }
  console.log(`Written to ${envPath}`);

  execComposeUp(projectRoot, buildComposeArgs(extraArgs), upEnv);
}

// Only run when executed directly (not when imported by tests).
// tsx sets process.argv[1] to the script path; vitest sets it to its own runner path.
const argv1 = process.argv[1] ?? '';
if (
  argv1.endsWith('start-stack.ts') ||
  argv1.endsWith('start-stack.js') ||
  argv1.endsWith('index.ts') ||
  argv1.endsWith('index.js')
) {
  main().catch((error: unknown) => {
    console.error(`Failed: ${error instanceof Error ? error.message : String(error)}`);
    process.exit(1);
  });
}
