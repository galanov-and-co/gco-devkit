#!/usr/bin/env node
/**
 * The Build & Test shard map, ci-test-shards.json (gco-devkit#1149).
 *
 *   node ci-test-shards.mjs check                   every workspace package with a test script is in exactly one shard
 *   node ci-test-shards.mjs filter <shard>          the pnpm --filter value that selects that shard's packages
 *   node ci-test-shards.mjs vitest-shard <shard>    the vitest --shard value for a split package's shard, or nothing
 *   node ci-test-shards.mjs vitest-file <shard>     the file of a `<dir>:<file>` shard, or nothing
 *   node ci-test-shards.mjs vitest-exclude <shard>  the file every other shard holding that `<dir>` leaves out, or nothing
 *
 * A package too slow for one shard is split: `"packages/x@1/2"` in one shard and `"packages/x@2/2"` in another,
 * each the only entry of its shard. Its test script passes `GCO_VITEST_SHARD` to vitest's `--shard`, so the
 * shards run disjoint halves of its test files.
 *
 * One test file that would set a shard's time on its own runs alone: `"tools/x:src/slow.test.ts"` is the only entry
 * of its shard, which `filter` reads as `tools/x`, and the rest of `tools/x` keeps a plain or split entry elsewhere.
 * devkit-ci.yml's "Run tests" step exports `GCO_VITEST_FILE` (`vitest-file`) and `GCO_VITEST_EXCLUDE`
 * (`vitest-exclude`) beside `GCO_VITEST_SHARD`. The package's test script appends `${GCO_VITEST_FILE}` as vitest's
 * positional file filter, so that shard runs only the file; its vitest config appends `GCO_VITEST_EXCLUDE`, when set,
 * to the `exclude` of the project holding the file, so every other shard leaves it out. vitest's CLI `--exclude` would
 * not do: it reaches only the root config's `exclude`, never an inline project's. A `dir` has at most one such entry,
 * and a shard holds at most one `dir` that has one, so `GCO_VITEST_EXCLUDE` names one file.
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
  if (start < 0)
    throw new ShardError('pnpm-workspace.yaml has no block-form top-level packages key');
  const globs = [];
  for (const line of lines.slice(start + 1)) {
    if (!line.trim() || line.trimStart().startsWith('#')) continue;
    if (!/^\s/.test(line)) break;
    const item = /^\s+-\s+(?:"([^"]+)"|'([^']+)'|([^\s#"']+))\s*(#.*)?$/.exec(line);
    if (!item) throw new ShardError(`cannot read pnpm-workspace.yaml packages entry: ${line}`);
    const glob = item[1] ?? item[2] ?? item[3];
    if (!/^[\w.-]+(\/[\w.-]+)*(\/\*)?$/.test(glob)) {
      throw new ShardError(
        `unsupported pnpm-workspace.yaml packages entry "${glob}"; teach ci-test-shards.mjs to read it`,
      );
    }
    globs.push(glob);
  }
  if (globs.length === 0) throw new ShardError('pnpm-workspace.yaml lists no packages');
  return globs;
}

/** Workspace package directories (relative, sorted) whose package.json declares a non-empty test script. */
export function testablePackages(root) {
  return Object.keys(testScripts(root)).sort();
}

/** The directories (relative) that pnpm-workspace.yaml's `packages:` globs match. */
export function workspaceDirs(root) {
  const globs = workspaceGlobs(readFileSync(join(root, 'pnpm-workspace.yaml'), 'utf8'));
  return globs.flatMap((glob) => {
    if (!glob.endsWith('/*')) return [glob];
    const parent = glob.slice(0, -2);
    if (!existsSync(join(root, parent))) return [];
    return readdirSync(join(root, parent), { withFileTypes: true })
      .filter((entry) => entry.isDirectory())
      .map((entry) => `${parent}/${entry.name}`);
  });
}

/** Each workspace package directory with a non-empty test script, mapped to that script. */
export function testScripts(root) {
  const scripts = {};
  for (const dir of workspaceDirs(root)) {
    const file = join(root, dir, 'package.json');
    if (!existsSync(file)) continue;
    const test = JSON.parse(readFileSync(file, 'utf8')).scripts?.test;
    if (typeof test === 'string' && test.trim() !== '') scripts[dir] = test;
  }
  return scripts;
}

/** The shard map's `shards` object, shape-checked. */
export function readShards(map) {
  const shards = map?.shards;
  if (shards === null || typeof shards !== 'object' || Array.isArray(shards)) {
    throw new ShardError('ci-test-shards.json has no "shards" object');
  }
  for (const [name, dirs] of Object.entries(shards)) {
    if (!/^[a-z0-9][a-z0-9-]*$/.test(name))
      throw new ShardError(`shard name "${name}" is not lowercase-kebab`);
    if (!Array.isArray(dirs) || dirs.some((d) => typeof d !== 'string')) {
      throw new ShardError(`shard "${name}" is not a list of package directories`);
    }
  }
  return shards;
}

/**
 * `packages/x@1/2` → { dir: 'packages/x', part: 1, of: 2 }; `tools/x:src/a.test.ts` → { dir: 'tools/x', file:
 * 'src/a.test.ts' }; a plain entry has neither.
 */
export function parseEntry(entry) {
  const single = /^([^:@]+):([^:@]+)$/.exec(entry);
  if (single) return { dir: single[1], file: single[2] };
  const split = /^(.+)@([1-9]\d*)\/([1-9]\d*)$/.exec(entry);
  if (!split) return { dir: entry };
  return { dir: split[1], part: Number(split[2]), of: Number(split[3]) };
}

/**
 * Every way the map disagrees with the workspace; empty when each testable package is in exactly one shard, or,
 * split, has each part 1..n of one count n in exactly one shard. `scripts` maps a directory to its test script.
 */
export function shardProblems(testable, map, scripts = {}) {
  const shards = readShards(map);
  const problems = [];
  const owners = new Map();
  /** `dir` → its `<dir>:<file>` entries, each with its shard. */
  const singles = new Map();
  for (const [name, entries] of Object.entries(shards)) {
    if (entries.length === 0) problems.push(`shard "${name}" lists no packages`);
    for (const entry of entries) {
      const parsed = parseEntry(entry);
      if (parsed.part !== undefined && entries.length > 1) {
        problems.push(
          `shard "${name}" holds the split entry ${entry} and others; a split entry is alone in its shard`,
        );
      }
      if (parsed.file !== undefined) {
        if (entries.length > 1) {
          problems.push(
            `shard "${name}" holds the file entry ${entry} and others; a file entry is alone in its shard`,
          );
        }
        singles.set(parsed.dir, [...(singles.get(parsed.dir) ?? []), { name, entry }]);
        continue;
      }
      owners.set(parsed.dir, [...(owners.get(parsed.dir) ?? []), { name, ...parsed }]);
    }
  }
  for (const [dir, found] of singles) {
    if (found.length > 1) {
      problems.push(
        `${dir} has ${found.length} file entries (${found.map((f) => f.entry).join(', ')}); a package has at most one, so GCO_VITEST_EXCLUDE names one file`,
      );
    }
    if (!owners.has(dir)) {
      problems.push(
        `${dir} has only the file entry ${found[0].entry}; the rest of ${dir} needs a plain or split entry in another shard`,
      );
    }
  }
  for (const [name, entries] of Object.entries(shards)) {
    const carved = [
      ...new Set(
        entries
          .map(parseEntry)
          .filter((p) => p.file === undefined && singles.has(p.dir))
          .map((p) => p.dir),
      ),
    ];
    if (carved.length > 1) {
      problems.push(
        `shard "${name}" holds ${carved.join(', ')}, which each have a file entry; a shard holds at most one, so GCO_VITEST_EXCLUDE names one file`,
      );
    }
  }
  for (const dir of testable) {
    const found = owners.get(dir) ?? [];
    if (found.length === 0) {
      if (!singles.has(dir)) problems.push(`${dir} has a test script and is in no shard`);
      continue;
    }
    const plain = found.filter((f) => f.part === undefined);
    const parts = found.filter((f) => f.part !== undefined);
    if (parts.length === 0) {
      if (plain.length > 1)
        problems.push(
          `${dir} is in ${plain.length} shards: ${plain.map((f) => f.name).join(', ')}`,
        );
      continue;
    }
    const of = parts[0].of;
    const want = Array.from({ length: of }, (_, i) => i + 1).join(',');
    const have = parts
      .map((f) => f.part)
      .sort((a, b) => a - b)
      .join(',');
    if (plain.length > 0 || parts.some((f) => f.of !== of) || have !== want) {
      problems.push(
        `${dir} is in shards ${found.map((f) => f.name).join(', ')}; a split package has parts 1..n of one n, each once, and no plain entry`,
      );
    } else if (!(scripts[dir] ?? '').includes('GCO_VITEST_SHARD')) {
      problems.push(
        `${dir} is split but its test script never reads GCO_VITEST_SHARD, so every part would run all of it`,
      );
    }
  }
  for (const dir of new Set([...owners.keys(), ...singles.keys()])) {
    if (!testable.includes(dir))
      problems.push(`${dir} is in a shard but is no workspace package with a test script`);
  }
  return problems;
}

/**
 * Every `<dir>:<file>` entry whose file does not exist under `root`, or whose path holds a character outside
 * `[A-Za-z0-9_./-]`: the package's test script appends `${GCO_VITEST_FILE}` unquoted, so a space would split it and
 * a glob character would expand.
 */
export function fileEntryProblems(map, root) {
  const problems = [];
  for (const entries of Object.values(readShards(map))) {
    for (const entry of entries) {
      const { dir, file } = parseEntry(entry);
      if (file === undefined) continue;
      if (!/^[\w./-]+$/.test(file)) {
        problems.push(
          `${entry} names a file with a character outside [A-Za-z0-9_./-]; the test script passes it unquoted`,
        );
      } else if (!existsSync(join(root, dir, file))) {
        problems.push(`${entry} names a file that is not in ${dir}`);
      }
    }
  }
  return problems;
}

/** Everything `check` reports for the workspace at `root` and `map`: the shard rules and the file entries. */
export function checkProblems(root, map) {
  const scripts = testScripts(root);
  return [...shardProblems(Object.keys(scripts).sort(), map, scripts), ...fileEntryProblems(map, root)];
}

/** The pnpm --filter value that selects exactly one shard's packages. */
export function shardFilter(map, name) {
  const dirs = readShards(map)[name];
  if (dirs === undefined) throw new ShardError(`ci-test-shards.json has no shard "${name}"`);
  if (dirs.length === 0) throw new ShardError(`shard "${name}" lists no packages`);
  const paths = dirs.map((entry) => parseEntry(entry).dir);
  return paths.length === 1 ? `./${paths[0]}` : `./{${paths.join(',')}}`;
}

/** The vitest --shard value (`i/n`) of a shard holding a split package, or '' for an unsplit shard. */
export function vitestShard(map, name) {
  const dirs = readShards(map)[name];
  if (dirs === undefined) throw new ShardError(`ci-test-shards.json has no shard "${name}"`);
  const parsed = dirs.map(parseEntry).find((p) => p.part !== undefined);
  return parsed ? `${parsed.part}/${parsed.of}` : '';
}

/** The file of a `<dir>:<file>` shard, relative to its `dir`, or '' for any other shard. */
export function vitestFile(map, name) {
  const dirs = readShards(map)[name];
  if (dirs === undefined) throw new ShardError(`ci-test-shards.json has no shard "${name}"`);
  return dirs.map(parseEntry).find((p) => p.file !== undefined)?.file ?? '';
}

/**
 * The file a shard leaves out because a `<dir>:<file>` shard runs it: the file of the one `dir` in this shard that
 * has such an entry elsewhere, or ''. A shard that would need two is refused, as `check` refuses the map.
 */
export function vitestExclude(map, name) {
  const shards = readShards(map);
  const dirs = shards[name];
  if (dirs === undefined) throw new ShardError(`ci-test-shards.json has no shard "${name}"`);
  const files = new Map();
  for (const entry of Object.values(shards).flat()) {
    const { dir, file } = parseEntry(entry);
    if (file !== undefined) files.set(dir, file);
  }
  const carved = [
    ...new Set(
      dirs
        .map(parseEntry)
        .filter((p) => p.file === undefined && files.has(p.dir))
        .map((p) => p.dir),
    ),
  ];
  if (carved.length > 1) {
    throw new ShardError(
      `shard "${name}" holds ${carved.join(', ')}, which each have a file entry; GCO_VITEST_EXCLUDE names one file`,
    );
  }
  return carved.length === 1 ? files.get(carved[0]) : '';
}

function main([command, arg]) {
  const map = JSON.parse(readFileSync(join(ROOT, 'ci-test-shards.json'), 'utf8'));
  if (command === 'check') {
    const testable = testablePackages(ROOT);
    const problems = checkProblems(ROOT, map);
    if (problems.length > 0) {
      for (const p of problems) console.error(`ci-test-shards: ${p}`);
      console.error(
        'ci-test-shards: assign every package with a test script to exactly one shard in ci-test-shards.json',
      );
      return 1;
    }
    console.log(
      `ci-test-shards: ${testable.length} packages with a test script, each in exactly one of ${Object.keys(map.shards).length} shards or split across them`,
    );
    return 0;
  }
  if (command === 'filter' && arg) {
    console.log(shardFilter(map, arg));
    return 0;
  }
  if (command === 'vitest-shard' && arg) {
    console.log(vitestShard(map, arg));
    return 0;
  }
  if (command === 'vitest-file' && arg) {
    console.log(vitestFile(map, arg));
    return 0;
  }
  if (command === 'vitest-exclude' && arg) {
    console.log(vitestExclude(map, arg));
    return 0;
  }
  console.error(
    'usage: node ci-test-shards.mjs check | filter <shard> | vitest-shard <shard> | vitest-file <shard> | vitest-exclude <shard>',
  );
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
