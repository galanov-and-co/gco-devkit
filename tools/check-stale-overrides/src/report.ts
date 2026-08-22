/**
 * Rendering the report.
 *
 * Every entry prints, including the skipped ones, and every skip prints its
 * reason. A checker whose unchecked half is invisible reads as full coverage,
 * which is the failure this rewrite exists to remove.
 */

import type { CheckReport, Io } from './types.js';

export function printReport(report: CheckReport, io: Io): void {
  io.log('');
  io.log('Suppression Staleness Check');
  io.log('===========================');

  for (const section of report.sections) {
    io.log('');
    io.log(section.title);
    io.log('-'.repeat(section.title.length));
    if (section.note !== undefined) io.log(`  ${section.note}`);
    for (const entry of section.entries) {
      io.log(`  ${entry.key} (${entry.specifier})`);
      io.log(`    ${entry.verdict} — ${entry.detail}`);
    }
    if (section.entries.length === 0 && section.note === undefined) io.log('  (no entries)');
  }

  const counts = { STALE: 0, 'NOT USED': 0, NEEDED: 0, SKIPPED: 0, ERROR: 0 };
  for (const section of report.sections) {
    for (const entry of section.entries) counts[entry.verdict] += 1;
  }

  io.log('');
  io.log(
    `Summary: ${String(counts.STALE)} stale, ${String(counts['NOT USED'])} not used, ` +
      `${String(counts.NEEDED)} needed, ${String(counts.SKIPPED)} skipped, ` +
      `${String(counts.ERROR)} error`,
  );

  if (report.notes.length > 0) {
    io.log('');
    io.log('Notes');
    io.log('-----');
    for (const note of report.notes) io.log(`  ${note}`);
  }

  if (report.errors.length > 0) {
    io.log('');
    io.log('Errors');
    io.log('------');
    for (const error of report.errors) io.log(`  ${error}`);
  }
}
