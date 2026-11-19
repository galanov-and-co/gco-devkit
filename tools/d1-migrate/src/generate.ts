/**
 * `d1-migrate generate`: per schema directory, record the tree, refuse a snapshot no migration
 * names, run drizzle-kit, check the migration it wrote with the rebuild guard and, on a refusal
 * or a drizzle-kit failure, put the tree back byte for byte and stop.
 */
import { spawn } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import path from 'node:path';

import {
  checkMigration,
  type MigrationCheckResult,
  type RefusedDrop,
  type Snapshot,
} from './rebuild-guard.js';
import { discoverSchemas } from './schemas.js';
import {
  findUnnamedSnapshot,
  lastSnapshotName,
  readJournalEntries,
  recordTree,
  restoreTree,
  snapshotNameForTag,
  type TreeRecord,
} from './tree.js';

export interface DrizzleKitRun {
  /** drizzle-kit's exit code; a run ended by a signal counts as 1. */
  status: number;
  /** Everything drizzle-kit wrote to stderr. */
  stderr: string;
}

/** Runs `drizzle-kit generate` in a schema directory. */
export type RunDrizzleKit = (schemaDir: string) => Promise<DrizzleKitRun>;

export interface GenerateOptions {
  runDrizzleKit?: RunDrizzleKit;
  /** Where d1-migrate's own lines go; defaults to process.stderr. */
  writeError?: (text: string) => void;
  /** Where progress lines go; defaults to process.stdout. */
  writeOut?: (text: string) => void;
}

/**
 * The default runner: drizzle-kit with stdin and stdout inherited, so its rename prompt keeps
 * the terminal, and stderr piped, copied to d1-migrate's stderr as it arrives and kept.
 */
export function createDrizzleKitRunner(bin = 'drizzle-kit'): RunDrizzleKit {
  return (schemaDir) =>
    new Promise((resolve, reject) => {
      const child = spawn(bin, ['generate', '--config', './drizzle.config.ts'], {
        cwd: schemaDir,
        stdio: ['inherit', 'inherit', 'pipe'],
      });
      let stderr = '';
      child.stderr.on('data', (chunk: Buffer) => {
        process.stderr.write(chunk);
        stderr += chunk.toString('utf8');
      });
      child.on('error', reject);
      child.on('close', (code) => {
        resolve({ status: code ?? 1, stderr });
      });
    });
}

/** A stderr line drizzle-kit prints for an error it catches and exits 0 on. */
const ERROR_LINE = /^[A-Za-z]*Error( \[[A-Z0-9_]+\])?:/;
const PROMPT_LINE = 'Error: Interactive prompts require a TTY terminal';
const SPLIT_FILLS =
  'Undo one of the two changes in schema.ts, run db:generate, redo it, run db:generate again.';
const SEE_HOW_TO = 'See "Referenced tables" in the D1 how-to.';

function nothingWritten(schema: string, ways: string[]): string {
  return [`Nothing was written for ${schema}.`, ...ways].join(' ');
}

function dropLines(drop: RefusedDrop): { line: string; way: string }[] {
  const t = drop.table;
  return drop.referencing.map((r) => {
    switch (drop.kind) {
      case 'rebuilt-self-referencing':
        return {
          line: `\`${t}\` is rebuilt and references itself, which in D1 deletes or nulls its rows that reference another row, or fails`,
          way: SEE_HOW_TO,
        };
      case 'rebuilt-referenced':
        return {
          line: `\`${t}\` is rebuilt while \`${r}\` references it, which in D1 deletes or nulls their rows, or fails`,
          way: SEE_HOW_TO,
        };
      case 'rebuilt-key-added-first':
        return {
          line: `\`${t}\` is rebuilt after \`${r}\` gains its key to it, which in D1 deletes or nulls their rows, or fails`,
          way: `Make the change that rebuilds \`${t}\` in one db:generate run and add \`${r}\`'s key in the next.`,
        };
      case 'dropped-still-referenced':
        return {
          line: `\`${t}\` is dropped while \`${r}\` references it, which in D1 deletes or nulls their rows, or fails`,
          way: `Remove \`${r}\`'s key to \`${t}\`, or \`${r}\` itself, in one db:generate run and drop \`${t}\` in the next.`,
        };
    }
  });
}

/** The refusal message for a checked migration, or undefined when it is accepted. */
export function refusalMessage(
  schema: string,
  file: string,
  result: MigrationCheckResult,
): string | undefined {
  if (result.unrecognised !== undefined) {
    return [
      `d1-migrate: cannot check ${file}: a migration this check cannot read`,
      `  ${result.unrecognised}`,
      nothingWritten(schema, ['Open an issue on galanov-and-co/gco-devkit with this message.']),
    ].join('\n');
  }
  const lines: string[] = [];
  const ways: string[] = [];
  const way = (w: string): void => {
    if (!ways.includes(w)) ways.push(w);
  };
  for (const fill of result.fills) {
    lines.push(
      `  \`${fill.table}\` is rebuilt and fills \`${fill.column}\`, which it lacks before this migration`,
    );
    way(SPLIT_FILLS);
  }
  for (const drop of result.drops) {
    for (const { line, way: w } of dropLines(drop)) {
      lines.push(`  ${line}`);
      way(w);
    }
  }
  for (const index of result.indexes) {
    lines.push(
      `  \`${index.table}\` is rebuilt after \`CREATE INDEX ${index.index}\`, and the rebuild drops that index`,
    );
    way(`Make the index change and the change that rebuilds ${index.table} in two db:generate runs.`);
  }
  if (lines.length === 0) return undefined;
  return [`d1-migrate: refused ${file}`, ...lines, nothingWritten(schema, ways)].join('\n');
}

function readRecorded(record: TreeRecord, rel: string): string | undefined {
  return record.files.get(rel)?.toString('utf8');
}

function readJson(file: string): unknown {
  try {
    return JSON.parse(readFileSync(file, 'utf8'));
  } catch {
    return undefined;
  }
}

/**
 * Checks the migration drizzle-kit just wrote in one schema directory (Design steps 3-9).
 * Returns the refusal message, or undefined when there is nothing to refuse.
 */
function checkNewMigration(schema: string, schemaDir: string, record: TreeRecord): string | undefined {
  const journalRel = path.join('migrations', 'meta', '_journal.json');
  const before = readJournalEntries(readRecorded(record, journalRel)) ?? [];
  const lastIdx = before.reduce((max, entry) => Math.max(max, Number(entry.idx)), -1);
  const journalPath = path.join(schemaDir, journalRel);
  const after = existsSync(journalPath)
    ? readJournalEntries(readFileSync(journalPath, 'utf8'))
    : [];
  const unrecognised = (file: string, reason: string): string =>
    refusalMessage(schema, file, { fills: [], indexes: [], drops: [], unrecognised: reason }) ?? '';
  if (after === undefined) return unrecognised(path.join(schema, journalRel), 'the journal does not parse');
  const badIdx = [...before, ...after].find((entry) => !Number.isInteger(entry.idx));
  if (badIdx) {
    return unrecognised(
      path.join(schema, 'migrations', `${String(badIdx.tag)}.sql`),
      `its journal entry has idx ${JSON.stringify(badIdx.idx)}, which is not a whole number`,
    );
  }
  const added = after.filter((entry) => Number(entry.idx) > lastIdx);
  if (added.length === 0) return undefined;
  const entry = added[0];
  const file = path.join(schema, 'migrations', `${entry?.tag ?? ''}.sql`);
  if (added.length > 1 || !entry) return unrecognised(file, 'more than one new journal entry');

  const metaPrefix = path.join('migrations', 'meta') + path.sep;
  const recordedSnapshots = [...record.files.keys()]
    .filter((rel) => rel.startsWith(metaPrefix) && !rel.slice(metaPrefix.length).includes(path.sep))
    .map((rel) => rel.slice(metaPrefix.length));
  const previousName = lastSnapshotName(recordedSnapshots);
  let previousSnapshot: Snapshot | null = null;
  if (previousName !== undefined) {
    try {
      previousSnapshot = JSON.parse(
        readRecorded(record, metaPrefix + previousName) ?? '',
      ) as Snapshot;
    } catch {
      return unrecognised(file, `the previous snapshot meta/${previousName} does not parse`);
    }
  }
  const newSnapshot = readJson(
    path.join(schemaDir, 'migrations', 'meta', snapshotNameForTag(entry.tag)),
  ) as Snapshot | undefined;
  if (!newSnapshot?.tables) return unrecognised(file, 'the new snapshot is missing or does not parse');
  const sqlPath = path.join(schemaDir, 'migrations', `${entry.tag}.sql`);
  if (!existsSync(sqlPath)) return unrecognised(file, 'the migration file is missing');
  const result = checkMigration({
    sql: readFileSync(sqlPath, 'utf8'),
    breakpoints: entry.breakpoints !== false,
    previousSnapshot,
    newSnapshot,
  });
  return refusalMessage(schema, file, result);
}

/**
 * Generates every schema directory under `dbRoot` in turn. Returns the exit code: 0 when every
 * schema generated or had nothing to generate; otherwise the first failure's code, the tree of
 * the failed schema restored and the remaining schemas not generated.
 */
export async function generate(dbRoot: string, options: GenerateOptions = {}): Promise<number> {
  const runDrizzleKit = options.runDrizzleKit ?? createDrizzleKitRunner();
  const writeError = options.writeError ?? ((text: string) => process.stderr.write(`${text}\n`));
  const writeOut = options.writeOut ?? ((text: string) => process.stdout.write(`${text}\n`));
  for (const schema of discoverSchemas(dbRoot)) {
    writeOut(`drizzle-kit generate: ${schema}`);
    const schemaDir = path.join(dbRoot, schema);
    const record = recordTree(schemaDir);
    const unnamed = findUnnamedSnapshot(path.join(schemaDir, 'migrations'));
    if (unnamed !== undefined) {
      writeError(
        [
          `d1-migrate: \`meta/${unnamed}\` belongs to no migration, and db:generate diffs against it`,
          nothingWritten(schema, [
            'Delete that snapshot or restore its migration, then run db:generate again.',
          ]),
        ].join('\n'),
      );
      return 1;
    }
    const run = await runDrizzleKit(schemaDir);
    const errorLines = run.stderr.split(/\r?\n/).filter((line) => ERROR_LINE.test(line));
    if (run.status !== 0 || errorLines.length > 0) {
      restoreTree(record);
      const lines = [`d1-migrate: drizzle-kit failed for ${schema}`, nothingWritten(schema, [])];
      if (errorLines.some((line) => line.startsWith(PROMPT_LINE))) {
        lines.push(
          'drizzle-kit asks whether a table or column was renamed: run db:generate in an interactive terminal.',
        );
      }
      writeError(lines.join('\n'));
      return run.status !== 0 ? run.status : 1;
    }
    const refusal = checkNewMigration(schema, schemaDir, record);
    if (refusal !== undefined) {
      restoreTree(record);
      writeError(refusal);
      return 1;
    }
  }
  return 0;
}
