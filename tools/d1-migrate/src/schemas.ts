import { existsSync, readdirSync } from 'node:fs';
import path from 'node:path';

function isCompliantSchema(dir: string): boolean {
  return (
    existsSync(path.join(dir, 'schema.ts')) &&
    existsSync(path.join(dir, 'drizzle.config.ts')) &&
    existsSync(path.join(dir, 'migrations'))
  );
}

/** The compliant schema directories under `dbRoot`, by name, in directory order. */
export function discoverSchemas(dbRoot: string): string[] {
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
