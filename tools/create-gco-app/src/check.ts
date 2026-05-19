import { readFile, readdir } from 'node:fs/promises';
import { existsSync } from 'node:fs';
import { createHash } from 'node:crypto';
import path from 'node:path';
import { parse } from 'smol-toml';
import type { Component } from './engine/template.js';
import type { DatabaseResource, DatabaseType, ProjectManifest } from './manifest/read.js';

// ─── Types ────────────────────────────────────────────────────────────────────

export interface CheckResult {
  component: string;
  file: string;
  line?: number;
  message: string;
  action: string;
}

// ─── Placeholder asset hashes ─────────────────────────────────────────────────

/**
 * SHA256 hashes of the template placeholder asset files.
 * A file whose hash matches its entry here is still using the template default.
 * Kept in sync with actual template files via the hash drift test.
 */
export const PLACEHOLDER_ASSET_HASHES: Record<string, string> = {
  'logo.svg': 'c42cbe0a928053b2cb49f84ae70ecf3c6a62b17bea6f6ea8b51b41666c5d78e4',
  'logo.png': '541c4b3237775042f5b2bf5fb250a5c8d56c98017de24f33e7743fbe75fa83f8',
  'favicon.svg': 'c7d1448fdd50279d8ceb9591060ed8508efa60e2e8a7f6c0f990912274299e61',
  'favicon.ico': 'f81038a765dda7e31507d3cbe6e3ff22d0491092494e087caa96b1fae37c6bb1',
  'favicon-96x96.png': '93736bdb674182012d81039d9624be26686d42fce48d51387fc0e468a26b8586',
  'apple-touch-icon.png': 'cba79dca00d93a3ab1691c4260bd649ad63074d63111bfbbf2d1b4bb9de91b5c',
  'web-app-manifest-192x192.png': 'cc7f83731c8563095d73e836876f4ee73f427d57423b9c14b87f9099c43985f4',
  'web-app-manifest-512x512.png': '7f5b4d754ebb6a28970fc3d3ce6e817c12b4e0a7b97fa0ce68a57fa6d8773154',
};

// ─── Category 1: Config placeholders ─────────────────────────────────────────

export async function checkConfigPlaceholders(
  componentDir: string,
  componentType: Component['type'],
  componentName: string,
): Promise<CheckResult[]> {
  const results: CheckResult[] = [];

  if (componentType === 'worker') {
    const wranglerPath = path.join(componentDir, 'wrangler.toml');
    if (!existsSync(wranglerPath)) return results;

    const lines = (await readFile(wranglerPath, 'utf-8')).split('\n');
    for (let i = 0; i < lines.length; i++) {
      if (lines[i]!.includes('placeholder-replace-with-')) {
        results.push({
          component: componentName,
          file: 'wrangler.toml',
          line: i + 1,
          message: 'D1 database ID is a placeholder',
          action: 'Create the D1 database with `wrangler d1 create <name>` and replace the placeholder ID',
        });
      }
    }
  }

  if (componentType === 'frontend') {
    const envPath = path.join(componentDir, '.env');
    if (!existsSync(envPath)) return results;

    const lines = (await readFile(envPath, 'utf-8')).split('\n');
    for (let i = 0; i < lines.length; i++) {
      const line = lines[i]!.trim();
      if (line && !line.startsWith('#') && line.includes('=') && line.endsWith('=')) {
        const key = line.split('=')[0]!;
        results.push({
          component: componentName,
          file: '.env',
          line: i + 1,
          message: `Environment variable ${key} has no value`,
          action: `Set ${key} in your .env file`,
        });
      }
    }
  }

  return results;
}

// ─── Category 2: Asset/branding checks ───────────────────────────────────────

async function sha256File(filePath: string): Promise<string> {
  const data = await readFile(filePath);
  return createHash('sha256').update(data).digest('hex');
}

export async function checkAssets(
  componentDir: string,
  componentName: string,
): Promise<CheckResult[]> {
  const results: CheckResult[] = [];
  const publicDir = path.join(componentDir, 'public');

  for (const [filename, expectedHash] of Object.entries(PLACEHOLDER_ASSET_HASHES)) {
    const filePath = path.join(publicDir, filename);

    if (!existsSync(filePath)) {
      results.push({
        component: componentName,
        file: `public/${filename}`,
        message: 'Asset file is missing',
        action: `Add ${filename} to the public/ directory`,
      });
      continue;
    }

    const actualHash = await sha256File(filePath);
    if (actualHash === expectedHash) {
      const isFavicon = filename.startsWith('favicon') || filename.startsWith('apple-touch') || filename.startsWith('web-app-manifest');
      const assetType = filename.startsWith('logo') ? 'logo' : 'favicon';
      results.push({
        component: componentName,
        file: `public/${filename}`,
        message: `Still using template placeholder ${assetType}`,
        action: isFavicon
          ? 'Generate favicons at https://realfavicongenerator.net/'
          : 'Replace with your project logo',
      });
    }
  }

  return results;
}

// ─── Category 3: SEO readiness ────────────────────────────────────────────────

async function grepInDir(
  dir: string,
  pattern: string,
  globPattern: RegExp,
): Promise<{ file: string; line: number }[]> {
  const hits: { file: string; line: number }[] = [];

  async function walk(current: string, relBase: string): Promise<void> {
    let entries;
    try {
      entries = await readdir(current, { withFileTypes: true });
    } catch {
      return;
    }
    for (const entry of entries) {
      const relPath = relBase ? `${relBase}/${entry.name}` : entry.name;
      const absPath = path.join(current, entry.name);
      if (entry.isDirectory()) {
        await walk(absPath, relPath);
      } else if (globPattern.test(entry.name)) {
        const content = await readFile(absPath, 'utf-8').catch(() => '');
        const lines = content.split('\n');
        for (let i = 0; i < lines.length; i++) {
          if (lines[i]!.includes(pattern)) {
            hits.push({ file: relPath, line: i + 1 });
          }
        }
      }
    }
  }

  await walk(dir, '');
  return hits;
}

export async function checkSeoReadiness(
  componentDir: string,
  componentName: string,
): Promise<CheckResult[]> {
  const results: CheckResult[] = [];
  const srcDir = path.join(componentDir, 'src');
  const publicDir = path.join(componentDir, 'public');

  if (existsSync(srcDir)) {
    const descHits = await grepInDir(srcDir, '__PLACEHOLDER_SITE_DESCRIPTION__', /\.(astro|tsx|ts|html)$/);
    for (const hit of descHits) {
      results.push({
        component: componentName,
        file: `src/${hit.file}`,
        line: hit.line,
        message: 'Meta description is placeholder',
        action: 'Replace __PLACEHOLDER_SITE_DESCRIPTION__ with your site description',
      });
    }
  }

  const webmanifestPath = path.join(publicDir, 'site.webmanifest');
  if (existsSync(webmanifestPath)) {
    const content = await readFile(webmanifestPath, 'utf-8');
    const lines = content.split('\n');
    for (let i = 0; i < lines.length; i++) {
      if (lines[i]!.includes('__PLACEHOLDER_THEME_COLOR__')) {
        results.push({
          component: componentName,
          file: 'public/site.webmanifest',
          line: i + 1,
          message: 'Theme color is placeholder',
          action: 'Replace __PLACEHOLDER_THEME_COLOR__ with your brand color (e.g. #4f46e5)',
        });
        break;
      }
    }
  }

  return results;
}

// ─── Category 4: DB resource checks ──────────────────────────────────────────

function isCompliantSchema(schemaDir: string, type: DatabaseType): boolean {
  if (type === 'd1') {
    return (
      existsSync(path.join(schemaDir, 'schema.ts')) &&
      existsSync(path.join(schemaDir, 'drizzle.config.ts')) &&
      existsSync(path.join(schemaDir, 'migrations'))
    );
  }
  return existsSync(path.join(schemaDir, 'schema.sql')) && existsSync(path.join(schemaDir, 'migrations'));
}

async function readD1TopLevelBindings(wranglerPath: string): Promise<string[]> {
  if (!existsSync(wranglerPath)) return [];
  const content = await readFile(wranglerPath, 'utf-8');
  const config = parse(content) as Record<string, unknown>;
  const bindings = (config['d1_databases'] as Array<{ binding: string }> | undefined) ?? [];
  return bindings.map((b) => b.binding);
}

export async function checkDatabaseResource(
  projectRoot: string,
  db: DatabaseResource,
): Promise<CheckResult[]> {
  const results: CheckResult[] = [];
  const dbDir = path.join(projectRoot, db.path);
  const label = db.path;

  if (!existsSync(dbDir)) {
    results.push({
      component: label,
      file: db.path,
      message: `Database directory is missing`,
      action: `Run "add database ${db.type} ${db.name}" to recreate it`,
    });
    return results;
  }

  // Check each manifest-listed schema for compliance
  const complianceMarkers = db.type === 'd1' ? 'schema.ts, drizzle.config.ts, migrations/' : 'schema.sql, migrations/';
  for (const schemaName of db.schemas) {
    const schemaDir = path.join(dbDir, schemaName);
    if (!existsSync(schemaDir)) {
      results.push({
        component: label,
        file: `${db.path}/${schemaName}`,
        message: `Schema directory "${schemaName}" is missing`,
        action: `Run "add schema ${db.name} ${schemaName}" to recreate it`,
      });
    } else if (!isCompliantSchema(schemaDir, db.type)) {
      results.push({
        component: label,
        file: `${db.path}/${schemaName}`,
        message: `Schema "${schemaName}" is missing compliance markers (${complianceMarkers})`,
        action: `Add the missing files or run "add schema ${db.name} ${schemaName}"`,
      });
    }
  }

  // Discover compliant dirs not registered in the manifest
  let entries: { name: string; isDirectory(): boolean }[] = [];
  try {
    entries = await readdir(dbDir, { withFileTypes: true });
  } catch {
    // directory unreadable — skip discovery
  }

  const registeredSchemas = new Set(db.schemas);
  for (const entry of entries) {
    if (!entry.isDirectory() || registeredSchemas.has(entry.name)) continue;
    if (isCompliantSchema(path.join(dbDir, entry.name), db.type)) {
      results.push({
        component: label,
        file: `${db.path}/${entry.name}`,
        message: `Unregistered schema directory "${entry.name}" found on disk`,
        action: `Run "add schema ${db.name} ${entry.name}" to register it`,
      });
    }
  }

  // D1 only: validate wrangler.toml bindings
  if (db.type === 'd1') {
    const wranglerPath = path.join(dbDir, 'wrangler.toml');
    const boundNames = await readD1TopLevelBindings(wranglerPath);
    const boundSet = new Set(boundNames);

    // Scan for placeholder IDs that still need to be replaced
    if (existsSync(wranglerPath)) {
      const lines = (await readFile(wranglerPath, 'utf-8')).split('\n');
      for (let i = 0; i < lines.length; i++) {
        if (lines[i]!.includes('placeholder-replace-with-')) {
          results.push({
            component: label,
            file: 'wrangler.toml',
            line: i + 1,
            message: 'D1 database ID is a placeholder',
            action: 'Create the D1 database with `wrangler d1 create <name>` and replace the placeholder ID',
          });
        }
      }
    }

    for (const schemaName of db.schemas) {
      const expected = `DB_${schemaName.toUpperCase()}`;
      if (!boundSet.has(expected)) {
        results.push({
          component: label,
          file: 'wrangler.toml',
          message: `Schema "${schemaName}" has no D1 binding "${expected}"`,
          action: `Run "add schema ${db.name} ${schemaName}" to add the missing binding`,
        });
      }
    }

    for (const bindingName of boundNames) {
      if (!bindingName.startsWith('DB_')) continue;
      const schemaName = bindingName.slice(3).toLowerCase();
      if (!existsSync(path.join(dbDir, schemaName))) {
        results.push({
          component: label,
          file: 'wrangler.toml',
          message: `Binding "${bindingName}" has no corresponding schema directory "${schemaName}"`,
          action: 'Remove the stale binding from wrangler.toml',
        });
      }
    }
  }

  return results;
}

// ─── Orchestrator ─────────────────────────────────────────────────────────────

export async function checkProject(
  projectRoot: string,
  manifest: ProjectManifest,
): Promise<Map<string, CheckResult[]>> {
  const resultsByPath = new Map<string, CheckResult[]>();

  for (const component of manifest.spec.components) {
    const componentDir = path.join(projectRoot, component.path);
    const label = component.path;
    const issues: CheckResult[] = [];

    issues.push(...await checkConfigPlaceholders(componentDir, component.type, label));

    if (component.type === 'frontend') {
      issues.push(...await checkAssets(componentDir, label));
      issues.push(...await checkSeoReadiness(componentDir, label));
    }

    resultsByPath.set(label, issues);
  }

  for (const db of manifest.spec.databases) {
    resultsByPath.set(db.path, await checkDatabaseResource(projectRoot, db));
  }

  return resultsByPath;
}

// ─── Output formatting ────────────────────────────────────────────────────────

export function formatResults(
  projectName: string,
  resultsByPath: Map<string, CheckResult[]>,
): { output: string; hasIssues: boolean } {
  const lines: string[] = [];
  const resourceCount = resultsByPath.size;

  lines.push(`Checking project: ${projectName} (${resourceCount} resource${resourceCount !== 1 ? 's' : ''})`);
  lines.push('');

  let totalIssues = 0;
  let resourcesWithIssues = 0;

  for (const [resourcePath, issues] of resultsByPath) {
    lines.push(resourcePath);

    if (issues.length === 0) {
      lines.push('  ✓ All checks passed');
    } else {
      resourcesWithIssues++;
      totalIssues += issues.length;
      for (const issue of issues) {
        const location = issue.line != null ? `${issue.file}:${issue.line}` : issue.file;
        lines.push(`  ✗ ${location} — ${issue.message}`);
        lines.push(`      → ${issue.action}`);
      }
    }

    lines.push('');
  }

  if (totalIssues === 0) {
    lines.push('All checks passed');
  } else {
    lines.push(`Summary: ${totalIssues} issue${totalIssues !== 1 ? 's' : ''} in ${resourcesWithIssues} resource${resourcesWithIssues !== 1 ? 's' : ''}`);
  }

  return { output: lines.join('\n'), hasIssues: totalIssues > 0 };
}
