#!/usr/bin/env node
/**
 * D1 migration runner.
 *
 * Discovers compliant schema directories under the current working directory
 * and applies/generates/checks migrations via wrangler and drizzle-kit.
 *
 * Usage: d1-migrate [local|staging|production|status|generate|check]
 */
import { existsSync, readdirSync } from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';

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
const command = process.argv[2] ?? 'local';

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
    execFileSync('drizzle-kit', [command, '--config', `./${schema}/drizzle.config.ts`], {
      stdio: 'inherit',
    });
  }
  process.exit(0);
}

if (command === 'status') {
  for (const schema of schemas) {
    const binding = `DB_${schema.toUpperCase()}`;
    console.log(`Schema: ${schema} (binding: ${binding})`);
    execFileSync('wrangler', ['d1', 'migrations', 'list', binding, '--local'], {
      stdio: 'inherit',
    });
  }
  process.exit(0);
}

const envFlags: Record<string, string[]> = {
  local: ['--local'],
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
