// `pnpm db:generate`: for each object class `src/worker.generated.ts` lists, drizzle-kit writes the class's next
// migration from its config (`drizzle/<Class>.config.ts`) into `drizzle/<Class>/`, then the object post-step
// (`object-post-step.mjs`) makes it fit an object. The class's directory is recorded first; when drizzle-kit fails,
// or prints an error it catches and exits 0 on, or the post-step refuses, the directory is put back byte for byte
// and the run stops with a non-zero exit, so the refused migration's `.sql`, snapshot, journal entry and
// `migrations.js` are as they were.
import {
  findUnnamedSnapshot,
  recordTree,
  restoreTree,
} from '@galanov-and-co/d1-migrate/rebuild-guard';
import { spawn } from 'node:child_process';
import { existsSync, mkdirSync } from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

import { PostStepRefusal, postStepClass } from './object-post-step.mjs';

/**
 * A stderr line drizzle-kit 0.31.11 prints for an error it catches before exiting 0: `<Name>Error: …` or
 * `<Name>Error [<CODE>]: …` (the rename prompt without a terminal, a merge-conflicted journal or snapshot, a schema
 * import Node refuses).
 */
export const ERROR_LINE = /^[A-Za-z]*Error( \[[A-Z0-9_]+\])?:/;

/**
 * @typedef {{ status: number, stderr: string }} DrizzleKitRun
 * @typedef {(run: { cwd: string, config: string }) => Promise<DrizzleKitRun>} RunDrizzleKit
 */

/**
 * drizzle-kit `generate` from the host's directory, stdin and stdout inherited so its rename prompt keeps the
 * terminal, stderr piped, copied through as it arrives and kept.
 * @type {RunDrizzleKit}
 */
export const runDrizzleKit = ({ cwd, config }) =>
  new Promise((resolve, reject) => {
    const bin = path.join(
      cwd,
      'node_modules',
      '.bin',
      process.platform === 'win32' ? 'drizzle-kit.cmd' : 'drizzle-kit',
    );
    const child = spawn(bin, ['generate', '--config', config], {
      cwd,
      stdio: ['inherit', 'inherit', 'pipe'],
    });
    let stderr = '';
    child.stderr.on('data', (chunk) => {
      process.stderr.write(chunk);
      stderr += chunk.toString('utf8');
    });
    child.on('error', reject);
    child.on('close', (code) => resolve({ status: code ?? 1, stderr }));
  });

/**
 * @typedef {{ hostDir?: string, classes?: readonly string[], runDrizzleKit?: RunDrizzleKit,
 *   writeError?: (text: string) => void, writeOut?: (text: string) => void }} DbGenerateOptions
 */

/** @param {string} className */
const nothingWritten = (className) => `Nothing was written for ${className}.`;

/**
 * Generates every listed class in turn. Returns the exit code: 0 when each class generated or had nothing to
 * generate; otherwise the first failure's, that class's directory restored and the remaining classes not run.
 * @param {DbGenerateOptions} [options]
 * @returns {Promise<number>}
 */
export async function dbGenerate(options = {}) {
  const hostDir = options.hostDir ?? process.cwd();
  const run = options.runDrizzleKit ?? runDrizzleKit;
  const writeError = options.writeError ?? ((text) => process.stderr.write(`${text}\n`));
  const writeOut = options.writeOut ?? ((text) => process.stdout.write(`${text}\n`));
  const classes =
    options.classes ??
    /** @type {{ classes: readonly string[] }} */ (
      await import(pathToFileURL(path.join(hostDir, 'src', 'worker.generated.ts')).href)
    ).classes;

  for (const className of classes) {
    const config = `drizzle/${className}.config.ts`;
    const label = `drizzle/${className}`;
    const dir = path.join(hostDir, label);
    writeOut(`db:generate: ${className}`);
    /** @type {{ withoutRowid?: string[] }} */
    const loaded = await import(pathToFileURL(path.join(hostDir, config)).href);
    if (!existsSync(dir)) mkdirSync(dir, { recursive: true });
    const record = recordTree(dir);
    const unnamed = findUnnamedSnapshot(dir);
    if (unnamed !== undefined) {
      writeError(
        [
          `db:generate: \`${label}/meta/${unnamed}\` belongs to no migration, and drizzle-kit diffs against it`,
          `${nothingWritten(className)} Delete that snapshot or restore its migration, then run db:generate again.`,
        ].join('\n'),
      );
      return 1;
    }
    const result = await run({ cwd: hostDir, config });
    const errorLines = result.stderr.split(/\r?\n/).filter((line) => ERROR_LINE.test(line));
    if (result.status !== 0 || errorLines.length > 0) {
      restoreTree(record);
      const lines = [`db:generate: drizzle-kit failed for ${className}`, nothingWritten(className)];
      if (
        errorLines.some((line) =>
          line.startsWith('Error: Interactive prompts require a TTY terminal'),
        )
      ) {
        lines.push(
          'drizzle-kit asks whether a table or column was renamed: run db:generate in an interactive terminal.',
        );
      }
      writeError(lines.join('\n'));
      return result.status !== 0 ? result.status : 1;
    }
    try {
      await postStepClass({ dir, withoutRowid: loaded.withoutRowid ?? [], label });
    } catch (error) {
      restoreTree(record);
      if (!(error instanceof PostStepRefusal)) throw error;
      writeError(
        [
          `db:generate: ${error.lines[0] ?? ''}`,
          ...error.lines.slice(1),
          nothingWritten(className),
        ].join('\n'),
      );
      return 1;
    }
  }
  return 0;
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? '').href) {
  process.exitCode = await dbGenerate();
}
