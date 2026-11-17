import { existsSync } from 'node:fs';
import { readFile } from 'node:fs/promises';
import path from 'node:path';

import type { Rule, RuleResult } from '../types.js';

const POSTGRES_MIGRATE = '@galanov-and-co/postgres-migrate';
const GOOSE_MODULE = 'github.com/pressly/goose/v3';
/** goose as a module path at the start of a line, with the version that follows it. */
const GOOSE_LINE = /^\s*github\.com\/pressly\/goose\/v3\s+(\S+)/;
/** A go.mod directive opening a block: `require (`, `replace (`, `exclude (`, `retract (`. */
const BLOCK_OPEN = /^\s*(\w+)\s*\(\s*(?:\/\/.*)?$/;

/**
 * goose's version in a go.mod's `require` directive and its 1-based line, or undefined when it requires no
 * goose. Only a `require` line or a line inside a `require (…)` block counts: a goose line in a `replace`
 * or `exclude` block names a version the build does not require.
 */
function gooseRequirement(goMod: string): { version: string; line: number } | undefined {
  const lines = goMod.split('\n');
  let block: string | undefined;
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i]!;
    if (block !== undefined) {
      if (/^\s*\)/.test(line)) block = undefined;
      else if (block === 'require') {
        const version = GOOSE_LINE.exec(line)?.[1];
        if (version) return { version, line: i + 1 };
      }
      continue;
    }
    const opened = BLOCK_OPEN.exec(line)?.[1];
    if (opened !== undefined) {
      block = opened;
      continue;
    }
    const version = /^\s*require\s+/.test(line) ? GOOSE_LINE.exec(line.replace(/^\s*require\s+/, ''))?.[1] : undefined;
    if (version) return { version, line: i + 1 };
  }
  return undefined;
}

/**
 * Every goose a project runs is the one its installed postgres-migrate pins, in the `goose-version` file
 * it publishes: the migration image builds goose at that version, and the Go service's `Makefile` runs it.
 * A Go service's go.mod also requires goose, the library its `pkg/testutil` migrates with, and nothing
 * derives that one: this rule fails when it differs from the pin, so a bump on either side (a lockfile
 * refresh, the project's own gomod update) fails the project's CI instead of migrating test databases
 * with one goose and real ones with another.
 */
export const gooseVersionRule: Rule = {
  name: 'goose-version',
  async run(projectRoot, manifest) {
    const db = manifest.spec.databases.find((d) => d.type === 'postgres');
    if (!db) return [];

    const requiring: { file: string; version: string; line: number }[] = [];
    for (const component of manifest.spec.components.filter((c) => c.type === 'go')) {
      const file = path.posix.join(component.path, 'go.mod');
      let goMod: string;
      try {
        goMod = await readFile(path.join(projectRoot, file), 'utf-8');
      } catch {
        continue; // a missing go.mod is the scaffold rule's to report
      }
      const required = gooseRequirement(goMod);
      if (required) requiring.push({ file, ...required });
    }
    if (requiring.length === 0) return [];

    const packageDir = path.posix.join(db.path, 'node_modules', POSTGRES_MIGRATE);
    const pinFile = path.posix.join(packageDir, 'goose-version');
    if (!existsSync(path.join(projectRoot, packageDir))) {
      return [
        {
          resource: db.path,
          file: path.posix.join(db.path, 'package.json'),
          message: `${POSTGRES_MIGRATE} is not installed in ${db.path}, so the goose ${requiring.map((r) => r.file).join(', ')} requires cannot be checked against the goose it pins`,
          action: 'Run pnpm install',
        },
      ];
    }
    let pinned: string;
    try {
      pinned = (await readFile(path.join(projectRoot, pinFile), 'utf-8')).trim();
    } catch {
      return [
        {
          resource: db.path,
          file: path.posix.join(packageDir, 'package.json'),
          message: `the installed ${POSTGRES_MIGRATE} publishes no goose-version, so the goose ${requiring.map((r) => r.file).join(', ')} requires is unchecked`,
          action: `Update ${POSTGRES_MIGRATE} to a release that publishes goose-version`,
          severity: 'warn',
        },
      ];
    }
    if (!/^v\d+\.\d+\.\d+$/.test(pinned)) {
      return [
        {
          resource: db.path,
          file: pinFile,
          message: `${pinFile} holds ${JSON.stringify(pinned)}, not one goose version (vX.Y.Z)`,
          action: `Reinstall ${POSTGRES_MIGRATE} (pnpm install --force)`,
        },
      ];
    }

    const results: RuleResult[] = [];
    for (const { file, version, line } of requiring) {
      if (version === pinned) continue;
      results.push({
        resource: path.posix.dirname(file),
        file,
        line,
        message:
          `go.mod requires ${GOOSE_MODULE} ${version}, but the installed ${POSTGRES_MIGRATE} pins goose ${pinned} ` +
          `(${pinFile}), the goose the migration image builds and the Makefile runs`,
        action:
          `Run "go get ${GOOSE_MODULE}@${pinned} && go mod tidy" in ${path.posix.dirname(file)}, ` +
          `or move ${POSTGRES_MIGRATE} to a release that pins ${version}`,
      });
    }
    return results;
  },
};
