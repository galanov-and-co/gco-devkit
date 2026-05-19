import { readFile, writeFile } from 'node:fs/promises';
import { stringify, parse } from 'smol-toml';

interface D1Binding {
  binding: string;
  database_name: string;
  database_id: string;
  migrations_dir: string;
  [key: string]: unknown;
}

interface WranglerConfig {
  d1_databases?: D1Binding[];
  env?: Record<string, { d1_databases?: D1Binding[]; [key: string]: unknown }>;
  [key: string]: unknown;
}

function makeBinding(
  schemaName: string,
  dbName: string,
  envSuffix: string,
  database_name: string,
  database_id: string,
): D1Binding {
  return {
    binding: `DB_${schemaName.toUpperCase()}`,
    database_name: envSuffix ? `${dbName}-db-${envSuffix}` : database_name,
    database_id,
    migrations_dir: `./${schemaName}/migrations`,
  };
}

/**
 * Add a [[d1_databases]] binding for a new schema to an existing wrangler.toml.
 * Copies database_name/database_id from the existing public binding per environment.
 * If public binding values are still placeholders, uses them as-is.
 * No-op if the binding already exists.
 */
export async function addD1SchemaBinding(
  wranglerPath: string,
  schemaName: string,
  dbName: string,
): Promise<void> {
  const content = await readFile(wranglerPath, 'utf-8');
  const config = parse(content) as unknown as WranglerConfig;

  const bindingName = `DB_${schemaName.toUpperCase()}`;

  // Top-level bindings (local)
  const topBindings: D1Binding[] = config.d1_databases ?? [];
  if (!topBindings.some((b) => b.binding === bindingName)) {
    const publicBinding = topBindings.find((b) => b.binding === 'DB_PUBLIC');
    const database_name = publicBinding?.database_name ?? `${dbName}-db`;
    const database_id =
      publicBinding?.database_id ?? 'placeholder-replace-with-actual-id';
    topBindings.push(makeBinding(schemaName, dbName, '', database_name, database_id));
    config.d1_databases = topBindings;
  }

  // Env blocks (staging, production, etc.)
  if (config.env) {
    for (const [envName, envBlock] of Object.entries(config.env)) {
      const envBindings: D1Binding[] = envBlock.d1_databases ?? [];
      if (!envBindings.some((b) => b.binding === bindingName)) {
        const publicEnvBinding = envBindings.find((b) => b.binding === 'DB_PUBLIC');
        const database_name = publicEnvBinding?.database_name ?? `${dbName}-db-${envName}`;
        const database_id =
          publicEnvBinding?.database_id ?? 'placeholder-replace-with-actual-id';
        envBindings.push(makeBinding(schemaName, dbName, '', database_name, database_id));
        config.env[envName] = { ...envBlock, d1_databases: envBindings };
      }
    }
  }

  await writeFile(wranglerPath, stringify(config as Record<string, unknown>), 'utf-8');
}
