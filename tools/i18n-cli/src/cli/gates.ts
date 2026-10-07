/**
 * The build gates (phase-10-gates.md): `bundle-inputs` and `pseudo-scan`. Each reads what a build left and never
 * the product's spec, so each runs on any component's output. Exit 0 when it checked something and found nothing,
 * 1 on findings, 2 when it could not check (a missing or empty record, a log without the upload list, nothing to
 * scan): a gate that read nothing never passes.
 */
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { parseArgs } from 'node:util';

import {
  BUNDLE_INPUT_REASONS,
  bundleInputProblems,
  inputsFromMetafile,
  inputsFromRecord,
  listFiles,
  SCRIPT_GZIP_BUDGETS,
  scanFiles,
  scriptSize,
  uploadListFromWranglerLog,
} from '@galanov-and-co/i18n/build';
import type { PseudoFinding } from '@galanov-and-co/i18n/build';

import { flags, HELP } from './args.js';

export interface GateIo {
  readonly out: (text: string) => void;
  readonly err: (text: string) => void;
}

export const BUNDLE_INPUTS_USAGE =
  'usage: gco-i18n bundle-inputs (--metafile <esbuild metafile> | --record <bundleInputsPlugin record>) [--base-dir <dir>] [--outdir <dry-run outdir> [--max-gzip <bytes>]] [--root <product>]\n';
export const PSEUDO_SCAN_USAGE = 'usage: gco-i18n pseudo-scan [--wrangler-log <WRANGLER_LOG=debug dry-run log>] [--dir <dir>]…\n';

/**
 * `bundle-inputs`: refuse a Worker script built from the product's catalogs, a built catalog, Astro's content data
 * store or FormatJS locale data, and (with `--outdir`) one whose gzip size is over `--max-gzip`, by default
 * `SCRIPT_GZIP_BUDGETS.worker` for a metafile and `.astro` for a record.
 */
export function bundleInputsCommand(argv: readonly string[], io: GateIo): number {
  const { values } = flags(BUNDLE_INPUTS_USAGE, () =>
    parseArgs({
      args: [...argv],
      options: {
        root: { type: 'string', default: '.' },
        metafile: { type: 'string' },
        record: { type: 'string' },
        'base-dir': { type: 'string' },
        outdir: { type: 'string' },
        'max-gzip': { type: 'string' },
        help: HELP,
      },
    }),
  );
  if (values.help) {
    io.out(BUNDLE_INPUTS_USAGE);
    return 0;
  }
  const maxGzip = values['max-gzip'] === undefined ? undefined : Number(values['max-gzip']);
  const usable =
    (values.metafile === undefined) !== (values.record === undefined) &&
    (values.outdir !== undefined || maxGzip === undefined) &&
    (maxGzip === undefined || (Number.isSafeInteger(maxGzip) && maxGzip > 0));
  if (!usable) {
    io.err(BUNDLE_INPUTS_USAGE);
    return 2;
  }
  const source = (values.metafile ?? values.record) as string;
  const inputs = values.metafile === undefined ? inputsFromRecord(source) : inputsFromMetafile(source);
  const options = { productRoot: path.resolve(values.root), baseDir: path.resolve(values['base-dir'] ?? '.') };
  const problems = bundleInputProblems(inputs, options);
  for (const problem of problems) io.err(`  ${problem.input} ${BUNDLE_INPUT_REASONS[problem.reason]}\n`);
  io.out(`bundle-inputs: ${inputs.length} inputs read from ${source}, ${problems.length} refused\n`);
  let over = false;
  if (values.outdir !== undefined) {
    const budget = maxGzip ?? (values.metafile === undefined ? SCRIPT_GZIP_BUDGETS.astro : SCRIPT_GZIP_BUDGETS.worker);
    const size = scriptSize(values.outdir);
    over = size.gzipBytes > budget;
    io.out(`bundle-inputs: ${size.files} script files in ${values.outdir}, ${size.bytes} bytes, ${size.gzipBytes} gzip (budget ${budget})\n`);
    if (over) io.err(`  the script is ${size.gzipBytes} bytes gzip, over its budget of ${budget}\n`);
  }
  return problems.length > 0 || over ? 1 : 0;
}

/**
 * `pseudo-scan`: refuse an upload or an exported app that carries a pseudo-locale, by path or by the transform's
 * sentinel. `--wrangler-log` scans the assets wrangler uploads; each `--dir` scans every file under it (a Worker's
 * dry-run outdir, an `expo export` directory). A path written in a file whose whole quoted string names a file the
 * same dry run ignored is not a finding (decisions.md PD-115): with `--wrangler-log`, in the upload and in each `--dir`.
 */
export function pseudoScanCommand(argv: readonly string[], io: GateIo): number {
  const { values } = flags(PSEUDO_SCAN_USAGE, () =>
    parseArgs({
      args: [...argv],
      options: { 'wrangler-log': { type: 'string' }, dir: { type: 'string', multiple: true }, help: HELP },
    }),
  );
  if (values.help) {
    io.out(PSEUDO_SCAN_USAGE);
    return 0;
  }
  const dirs = values.dir ?? [];
  if (values['wrangler-log'] === undefined && dirs.length === 0) {
    io.err(PSEUDO_SCAN_USAGE);
    return 2;
  }
  const findings: { source: string; finding: PseudoFinding }[] = [];
  let files = 0;
  let bytes = 0;
  const upload = values['wrangler-log'] === undefined ? undefined : uploadListFromWranglerLog(readFileSync(values['wrangler-log'], 'utf8'));
  const ignored = new Set(upload?.ignored ?? []);
  const scan = (source: string, dir: string, list: readonly string[]): void => {
    const result = scanFiles(dir, list, ignored);
    files += result.files;
    bytes += result.bytes;
    for (const finding of result.findings) findings.push({ source, finding });
    io.out(`pseudo-scan: ${source}: ${result.files} files, ${result.bytes} bytes, ${result.findings.length} findings\n`);
  };
  if (upload !== undefined) {
    scan(`upload from ${upload.assetsDir} (${upload.ignored.length} ignored)`, upload.assetsDir, upload.files);
  }
  for (const dir of dirs) scan(dir, dir, listFiles(dir));
  for (const { source, finding } of findings) io.err(`  ${source}: ${finding.file}: ${finding.kind} ${JSON.stringify(finding.found)}\n`);
  if (files === 0) {
    io.err('pseudo-scan: nothing to scan, so nothing was checked\n');
    return 2;
  }
  io.out(`pseudo-scan: ${files} files, ${bytes} bytes, ${findings.length} findings\n`);
  return findings.length > 0 ? 1 : 0;
}
