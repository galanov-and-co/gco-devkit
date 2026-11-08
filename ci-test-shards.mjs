#!/usr/bin/env node
/**
 * The Build & Test shard map, ci-test-shards.json (gco-devkit#1149).
 *
 *   node ci-test-shards.mjs check           every workspace package with a test script is in exactly one shard
 *   node ci-test-shards.mjs filter <shard>  the pnpm --filter value that selects that shard's packages
 *
 * Node built-ins only, so CI can run the check before pnpm install.
 */
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = dirname(fileURLToPath(import.meta.url));

export class ShardError extends Error {}

/** The `packages:` globs of pnpm-workspace.yaml. Only the block form and `dir` / `dir/*` entries are read. */
export function workspaceGlobs(source) {
  const lines = source.replace(/\r\n/g, '\n').split('\n');
  const start = lines.findIndex((line) => /^packages:\s*(#.*)?$/.test(line));
  if (start < 0) throw new ShardError('pnpm-workspace.yaml has no block-form top-level packages key');
  const globs = [];
  for (const line of lines.slice(start + 1)) {
    if (!line.trim() || line.trimStart().startsWith('#')) continue;
    if (!/^\s/.test(line)) break;
    const item = /^\s+-\s+(?:"([^"]+)"|'([^']+)'|([^\s#"']+))\s*(#.*)?$/.exec(line);
    if (!item) throw new ShardError(`cannot read pnpm-workspace.yaml packages entry: ${line}`);
    const glob = item[1] ?? item[2] ?? item[3];
    if (!/^[\w.-]+(\/[\w.-]+)*(\/\*)?$/.test(glob)) {
      throw new ShardError(`unsupported pnpm-workspace.yaml packages entry "${glob}"; teach ci-test-shards.mjs to read it`);
    }
    globs.push(glob);
  }
  if (globs.length === 0) throw new ShardError('pnpm-workspace.yaml lists no packages');
  return globs;
}

/** Workspace package directories (relative, sorted) whose package.json declares a non-empty test script. */
export function testablePackages(root) {
  const globs = workspaceGlobs(readFileSync(join(root, 'pnpm-workspace.yaml'), 'utf8'));
  const dirs = globs.flatMap((glob) => {
    if (!glob.endsWith('/*')) return [glob];
    const parent = glob.slice(0, -2);
    if (!existsSync(join(root, parent))) return [];
    return readdirSync(join(root, parent), { withFileTypes: true })
      .filter((entry) => entry.isDirectory())
      .map((entry) => `${parent}/${entry.name}`);
  });
  return dirs
    .filter((dir) => {
      const file = join(root, dir, 'package.json');
      if (!existsSync(file)) return false;
      const test = JSON.parse(readFileSync(file, 'utf8')).scripts?.test;
      return typeof test === 'string' && test.trim() !== '';
    })
    .sort();
}

/** The shard map's `shards` object, shape-checked. */
export function readShards(map) {
  const shards = map?.shards;
  if (shards === null || typeof shards !== 'object' || Array.isArray(shards)) {
    throw new ShardError('ci-test-shards.json has no "shards" object');
  }
  for (const [name, dirs] of Object.entries(shards)) {
    if (!/^[a-z0-9][a-z0-9-]*$/.test(name)) throw new ShardError(`shard name "${name}" is not lowercase-kebab`);
    if (!Array.isArray(dirs) || dirs.some((d) => typeof d !== 'string')) {
      throw new ShardError(`shard "${name}" is not a list of package directories`);
    }
  }
  return shards;
}

/** Every way the map disagrees with the workspace; empty when each testable package is in exactly one shard. */
export function shardProblems(testable, map) {
  const shards = readShards(map);
  const problems = [];
  const owners = new Map();
  for (const [name, dirs] of Object.entries(shards)) {
    if (dirs.length === 0) problems.push(`shard "${name}" lists no packages`);
    for (const dir of dirs) owners.set(dir, [...(owners.get(dir) ?? []), name]);
  }
  for (const dir of testable) {
    const names = owners.get(dir) ?? [];
    if (names.length === 0) problems.push(`${dir} has a test script and is in no shard`);
    if (names.length > 1) problems.push(`${dir} is in ${names.length} shards: ${names.join(', ')}`);
  }
  for (const dir of owners.keys()) {
    if (!testable.includes(dir)) problems.push(`${dir} is in a shard but is no workspace package with a test script`);
  }
  return problems;
}

/** The pnpm --filter value that selects exactly one shard's packages. */
export function shardFilter(map, name) {
  const dirs = readShards(map)[name];
  if (dirs === undefined) throw new ShardError(`ci-test-shards.json has no shard "${name}"`);
  if (dirs.length === 0) throw new ShardError(`shard "${name}" lists no packages`);
  return dirs.length === 1 ? `./${dirs[0]}` : `./{${dirs.join(',')}}`;
}

function main([command, arg]) {
  const map = JSON.parse(readFileSync(join(ROOT, 'ci-test-shards.json'), 'utf8'));
  if (command === 'check') {
    const testable = testablePackages(ROOT);
    const problems = shardProblems(testable, map);
    if (problems.length > 0) {
      for (const p of problems) console.error(`ci-test-shards: ${p}`);
      console.error('ci-test-shards: assign every package with a test script to exactly one shard in ci-test-shards.json');
      return 1;
    }
    console.log(`ci-test-shards: ${testable.length} packages with a test script, each in exactly one of ${Object.keys(map.shards).length} shards`);
    return 0;
  }
  if (command === 'filter' && arg) {
    console.log(shardFilter(map, arg));
    return 0;
  }
  console.error('usage: node ci-test-shards.mjs check | filter <shard>');
  return 2;
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try {
    process.exitCode = main(process.argv.slice(2));
  } catch (error) {
    if (!(error instanceof ShardError)) throw error;
    console.error(`ci-test-shards: ${error.message}`);
    process.exitCode = 2;
  }
}
