/**
 * The quality report (phase-9-translate.md Design "Quality checks"): with `--experimental-quality-checks` on,
 * `--quality-report <path>` writes one JSON record per line, outside the catalogs and the lockfile, for the drill to
 * read (phase-12-drill.md "Quality checks"). This module writes the call records; each check in this directory adds
 * its own.
 */
import { appendFileSync, existsSync, readFileSync, writeFileSync } from 'node:fs';

import type { Reply, Request } from '../client.js';

export interface QualityReport {
  write(record: Readonly<Record<string, unknown>>): void;
}

/**
 * A report at `file`. Given the run's go-ahead id, the report opens with a `go-ahead` record naming it, and a run
 * resumed under the same id adds to that report instead of emptying it; a report for another id, or none, is
 * emptied first.
 */
export function qualityReport(file: string, goAhead?: string): QualityReport {
  const header = goAhead === undefined ? undefined : JSON.stringify({ type: 'go-ahead', id: goAhead });
  if (header === undefined || !existsSync(file) || readFileSync(file, 'utf8').split('\n', 1)[0] !== header) {
    writeFileSync(file, header === undefined ? '' : `${header}\n`);
  }
  return { write: (record) => appendFileSync(file, `${JSON.stringify(record)}\n`) };
}

/** Characters as a reader counts them: code points. */
export const characters = (text: string): number => [...text].length;

/**
 * A first-pass translate call's or first review call's record: its cell, output tokens, the UTF-8 bytes of the
 * English its items carried (a review's are the English each translation is judged against) and its response's
 * characters. `extra` holds each check's fields.
 */
export function callRecord(request: Request, reply: Reply, extra: Readonly<Record<string, unknown>> = {}): Record<string, unknown> {
  const { row, provider, model } = request.cell;
  return {
    type: 'call',
    kind: request.kind,
    language: request.language,
    row,
    provider,
    model,
    outputTokens: reply.outputTokens,
    englishBytes: request.items.reduce((n, item) => n + Buffer.byteLength(item.english, 'utf8'), 0),
    responseCharacters: characters(reply.text),
    ...extra,
  };
}
