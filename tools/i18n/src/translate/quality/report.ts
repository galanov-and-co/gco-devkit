/**
 * The quality report (phase-9-translate.md Design "Quality checks"): with `--experimental-quality-checks` on,
 * `--quality-report <path>` writes one JSON record per line, outside the catalogs and the lockfile, for the drill to
 * read (phase-12-drill.md "Quality checks"). This module writes the call records; each check adds its own: the
 * reviewed items and their spans (error-report.ts), the plants and their outcomes (plants.ts).
 */
import { appendFileSync, writeFileSync } from 'node:fs';

import type { Reply, Request } from '../client.js';

export interface QualityReport {
  write(record: Readonly<Record<string, unknown>>): void;
}

/** A report at `file`, emptied first. */
export function qualityReport(file: string): QualityReport {
  writeFileSync(file, '');
  return { write: (record) => appendFileSync(file, `${JSON.stringify(record)}\n`) };
}

/** Characters as a reader counts them: code points. */
export const characters = (text: string): number => [...text].length;

/**
 * A first-pass translate call's or first review call's record: its cell, output tokens, the UTF-8 bytes of the
 * English its items carried (a review's are the English each translation is judged against) and its response's
 * characters. `extra` holds each check's fields (a review's span-list characters, a call's plant count).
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
