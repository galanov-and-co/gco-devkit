#!/usr/bin/env tsx
/**
 * CLI entry for the pseudo-locale gate status report.
 *
 *   pnpm i18n:pseudo:status   print every pseudo-locale gate's armed/disarmed
 *                             state, and fail when an applicable one is missing
 *
 * Thin, following `scripts/i18n/leak-sweep-cli.ts`: the verdicts live in
 * `pseudo-status.ts`, which reads nothing off disk. What is left here is the
 * gathering — the declaration, the frontend mode, this component's script names
 * and which gate files exist — and the EXIT CODE, which is the only part a
 * pipeline can act on. `pseudo-status.unit.test.ts` spawns this file rather than
 * calling the module, because deleting the failing exit code below would leave a
 * report that cannot fail, and a report that cannot fail is not a defence.
 *
 * `process.exitCode` rather than `process.exit()`: on a pipe a write is
 * asynchronous, and `process.exit()` can cut the report this script prints.
 */

import { access, readFile } from 'node:fs/promises';
import path from 'node:path';
import process from 'node:process';

import { readDeclaration } from './pseudo-catalog.ts';
import { GATES, formatReport, statusFor } from './pseudo-status.ts';
import { detectFrontendMode } from '../frontend-mode.ts';

const LABEL = 'i18n:pseudo:status';

/** Script names declared by this component's own `package.json`. */
async function readScriptNames(componentDir: string): Promise<string[]> {
  const raw = await readFile(path.join(componentDir, 'package.json'), 'utf-8');
  const parsed = JSON.parse(raw) as { scripts?: Record<string, unknown> };
  return Object.keys(parsed.scripts ?? {});
}

/**
 * Which of the registry's file-backed gates exist. Probed one by one from the
 * registry rather than by listing a directory, so a gate that moves to a new
 * path is reported missing instead of being matched by a stale glob.
 */
async function presentFiles(componentDir: string): Promise<string[]> {
  const wanted = GATES.filter((gate) => gate.requires.kind === 'file').map(
    (gate) => gate.requires.name,
  );
  const found: string[] = [];
  for (const relative of wanted) {
    try {
      await access(path.join(componentDir, relative));
      found.push(relative);
    } catch {
      // Absent — reported by `statusFor`, which owns the wording.
    }
  }
  return found;
}

try {
  const componentDir = process.cwd();
  // The declaration is read FIRST, on its own, and that ordering is the error
  // message. `readDeclaration` walks up for the manifest and throws naming the
  // searched root — "this is not a scaffolded project" — while a concurrent
  // read of `src/config/frontend-mode.ts` rejects sooner with a bare ENOENT and
  // would win the race, sending the reader to the wrong file.
  const declaration = await readDeclaration(componentDir);
  const [mode, scripts, files] = await Promise.all([
    detectFrontendMode(componentDir),
    readScriptNames(componentDir),
    presentFiles(componentDir),
  ]);

  const report = statusFor({ declaration, mode, scripts, files });
  const stream = report.status === 'armed' ? process.stdout : process.stderr;
  stream.write(`${LABEL}: ${formatReport(report)}\n`);

  if (report.status !== 'armed') process.exitCode = 1;
} catch (error) {
  // Exit 2, distinct from the exit 1 a disarmed gate produces: this is the
  // report being unable to answer — no manifest, an unreadable `package.json`,
  // a frontend mode it cannot parse — not an answer of "disarmed".
  process.stderr.write(`${LABEL}: ${error instanceof Error ? error.message : String(error)}\n`);
  process.exitCode = 2;
}
