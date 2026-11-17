#!/usr/bin/env node
/**
 * D1 migration runner.
 *
 * Discovers compliant schema directories under the current working directory
 * and applies/generates/checks migrations via wrangler and drizzle-kit.
 *
 * Usage: d1-migrate [local|staging|production|status|generate|check]
 */
import { execFileSync } from 'node:child_process';
import { existsSync, readdirSync } from 'node:fs';
import path from 'node:path';

function isCompliantSchema(dir: string): boolean {
  return (
    existsSync(path.join(dir, 'schema.ts')) &&
    existsSync(path.join(dir, 'drizzle.config.ts')) &&
    existsSync(path.join(dir, 'migrations'))
  );
}

function discoverSchemas(dbRoot: string): string[] {
  const entries = readdirSync(dbRoot, { withFileTypes: true });
  const schemas: string[] = [];
  for (const entry of entries) {
    if (!entry.isDirectory()) continue;
    const schemaDir = path.join(dbRoot, entry.name);
    const hasMigrations = existsSync(path.join(schemaDir, 'migrations'));
    const compliant = isCompliantSchema(schemaDir);
    if (hasMigrations && !compliant) {
      console.warn(
        `Warning: "${entry.name}" has migrations/ but is missing schema.ts or drizzle.config.ts — skipping.`,
      );
      continue;
    }
    if (compliant) schemas.push(entry.name);
  }
  return schemas;
}

const dbRoot = process.cwd();
const dbName = path.basename(dbRoot);

const rawArgs = process.argv.slice(2);

/**
 * Resolve the local wrangler persist directory.
 *
 * Local D1 state (miniflare) must land where every worker bound to this D1
 * reads it. The migrate container and those workers all standardize on one
 * shared `--persist-to` path. A `--persist-to <dir>` CLI flag wins over the
 * `D1_PERSIST_DIR` env var; if neither is set, wrangler uses its default.
 */
function resolvePersistDir(args: string[]): string | undefined {
  const flagIndex = args.indexOf('--persist-to');
  if (flagIndex !== -1 && args[flagIndex + 1]) {
    return args[flagIndex + 1];
  }
  const envDir = process.env['D1_PERSIST_DIR'];
  return envDir && envDir.length > 0 ? envDir : undefined;
}

const persistDir = resolvePersistDir(rawArgs);

/** Positional args with `--persist-to <dir>` stripped out. */
const positionalArgs = rawArgs.filter((arg, i) => {
  if (arg === '--persist-to') return false;
  if (i > 0 && rawArgs[i - 1] === '--persist-to') return false;
  return true;
});

const command = positionalArgs[0] ?? 'local';

/** `--persist-to <dir>` argv fragment for local commands, empty otherwise. */
const persistFlags = persistDir ? ['--persist-to', persistDir] : [];

const schemas = discoverSchemas(dbRoot);

if (schemas.length === 0) {
  console.error(
    `No schema directories found. Run \`create-gco-app add schema ${dbName} <name>\` to add one.`,
  );
  process.exit(1);
}

if (command === 'generate' || command === 'check') {
  for (const schema of schemas) {
    console.log(`drizzle-kit ${command}: ${schema}`);
    // drizzle-kit resolves the config's relative `schema` / `out` paths against
    // the CURRENT WORKING DIRECTORY, not the config file's location. Run it
    // FROM the schema directory so `schema: './schema.ts'` and `out:
    // './migrations'` resolve to that schema's real files — otherwise `check`
    // silently validates a non-existent (auto-created, empty) folder and always
    // reports success, and `generate` cannot find the schema.
    execFileSync('drizzle-kit', [command, '--config', './drizzle.config.ts'], {
      stdio: 'inherit',
      cwd: path.join(dbRoot, schema),
    });
  }
  process.exit(0);
}

if (command === 'status') {
  for (const schema of schemas) {
    const binding = `DB_${schema.toUpperCase()}`;
    console.log(`Schema: ${schema} (binding: ${binding})`);
    execFileSync(
      'wrangler',
      ['d1', 'migrations', 'list', binding, '--local', ...persistFlags],
      { stdio: 'inherit' },
    );
  }
  process.exit(0);
}

// `--persist-to` only applies to local (miniflare) state; staging/production
// run `--remote` against the real D1, where a persist dir is meaningless.
const envFlags: Record<string, string[]> = {
  local: ['--local', ...persistFlags],
  staging: ['--remote', '--env', 'staging'],
  production: ['--remote', '--env', 'production'],
};

const flags = envFlags[command];
if (!flags) {
  console.error(
    `Unknown command: "${command}". Use: local | staging | production | status | generate | check`,
  );
  process.exit(1);
}

for (const schema of schemas) {
  const binding = `DB_${schema.toUpperCase()}`;
  console.log(`Applying migrations: ${schema} (binding: ${binding})`);
  execFileSync('wrangler', ['d1', 'migrations', 'apply', binding, ...flags], {
    stdio: 'inherit',
  });
}
