/**
 * The emitted page shell, read once, with a refusal that names what it read.
 *
 * Three unit suites installed the shell with their own copy of the same helper, and every copy read
 * `sheet.html` on EVERY call -- 42 times in `viewer-grades.unit.test.ts` alone -- then degraded a
 * non-matching parse to `''` with `?? ''`. An empty shell surfaces about forty lines later as
 * `no #sheet in the shell`, which names neither the file nor the read, and on 2026-09-28 that is
 * how 23 of 70 tests failed once in CI (galanov-and-co/gco-devkit#626, job 108842486954) at a
 * commit touching nothing in this package, while the same file passed 70/70 locally and in the
 * next CI run at the next commit. The cause of that run is still unknown; what is certain is that
 * the suite could not say what it had read, so this helper says it: one read, and a refusal
 * carrying the path, the byte count and which section failed to parse.
 */
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

export const VIEWER_DIR = path.join(
  path.dirname(fileURLToPath(import.meta.url)),
  '..',
  'src',
  'viewer',
);
export const SHEET_PATH = path.join(VIEWER_DIR, 'sheet.html');

let cached: string | undefined;
let reads = 0;

/**
 * How many times the shell has actually been read off disk in this module instance. Exported so
 * that `page-shell.unit.test.ts` can assert the caching: two reads of an unchanging file return
 * equal strings, and `toBe` on a primitive cannot tell them apart, so the first version of that
 * test passed with the cache deleted. Wrapping `node:fs` with `vi.mock` did not work either -- the
 * spy never saw this module's reads -- so the count is kept here, where the read is.
 */
export function sheetReads(): number {
  return reads;
}

/**
 * `src/viewer/sheet.html`, read once per module instance. Nothing in this package writes that file
 * -- the build copies it into `dist/` -- so re-reading it per call bought nothing and cost every
 * test in a file a dependency on the checkout still being intact at that instant.
 */
export function sheetHtml(): string {
  if (cached === undefined) {
    cached = readFileSync(SHEET_PATH, 'utf8');
    reads += 1;
  }
  return cached;
}

function section(html: string, tag: 'head' | 'body'): string {
  const inner = new RegExp(`<${tag}[^>]*>([\\s\\S]*)</${tag}>`, 'u').exec(html)?.[1];
  if (inner === undefined) {
    throw new Error(
      `${SHEET_PATH}: read ${String(html.length)} bytes with no <${tag}> section in them. ` +
        'The shell is a tracked file that nothing in this package writes, so a read that does not ' +
        'parse means the file or the checkout was disturbed, not that the viewer changed.',
    );
  }
  return inner;
}

const SRC_SCRIPT = /<script\b[^>]*\bsrc=[^>]*><\/script>/gu;

/**
 * Installs `html` into `doc`, minus the module script. Separate from `installShell` only so that
 * `page-shell.unit.test.ts` can hand it a shell that does not parse: a refusal nothing exercises
 * is the refusal that regresses, and this one exists because its predecessor stayed silent.
 */
export function installShellInto(doc: Document, html: string): void {
  doc.head.innerHTML = section(html, 'head').replace(SRC_SCRIPT, '');
  doc.body.innerHTML = section(html, 'body').replace(SRC_SCRIPT, '');
}

/** Installs the emitted page shell into `doc`, minus the module script. */
export function installShell(doc: Document): void {
  installShellInto(doc, sheetHtml());
}
