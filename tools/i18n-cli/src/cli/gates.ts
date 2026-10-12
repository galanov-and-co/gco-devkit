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
  FULL_WORKERS_ENTRY,
  LEAN_WORKERS_ENTRY,
  SYNCED_CATALOG_FOR,
  bundleInputProblems,
  inputsFromMetafile,
  inputsFromRecord,
  listFiles,
  pseudoPathSegment,
  SCRIPT_GZIP_BUDGETS,
  scanContent,
  scanFiles,
  syncedCatalogForEntry,
  scriptSize,
  uploadListFromWranglerLog,
} from '@galanov-and-co/i18n/build';
import type { PseudoFinding, ScanResult } from '@galanov-and-co/i18n/build';

import { flags, HELP } from './args.js';
import { formName, SOURCE_MAP_TYPE, uploadFormParts } from './upload-form.js';
import type { UploadFormPart } from './upload-form.js';

export interface GateIo {
  readonly out: (text: string) => void;
  readonly err: (text: string) => void;
}

export const BUNDLE_INPUTS_USAGE =
  'usage: gco-i18n bundle-inputs (--metafile <esbuild metafile> | --record <bundleInputsPlugin record>) [--base-dir <dir>] [--outdir <dry-run outdir> [--max-gzip <bytes>]] [--root <product>]\n';
export const PSEUDO_SCAN_USAGE =
  'usage: gco-i18n pseudo-scan [--wrangler-log <WRANGLER_LOG=debug dry-run log> [--no-assets]] [--upload-form <dry-run --outfile>] [--dir <dir>]…\n' +
  '       --no-assets requires --wrangler-log and --upload-form\n';

/** The line wrangler writes at debug level alone, first: a log without it was not written with WRANGLER_LOG=debug. */
const DEBUG_LINE = /^\u{1FAB5} {2}Writing logs to "/mu;
/** What wrangler writes, at info level, when it reads an assets directory. */
const ASSETS_LINE = /^.*Read \d+ files? from the assets directory /m;

/**
 * A dry run's log for a Worker that declares no assets (`--no-assets`): wrangler reads no assets directory, so the
 * log lists no upload and holds no "Read N files" line. Throws on a log that is not debug-level, since a log at info
 * level holds no listing either, and on one that read an assets directory, which contradicts the flag.
 */
function assertNoAssetsLog(file: string, log: string): void {
  if (ASSETS_LINE.test(log)) {
    throw new Error(`pseudo scan: ${file} shows wrangler read an assets directory, but --no-assets says the Worker declares none.`);
  }
  if (!DEBUG_LINE.test(log)) {
    throw new Error(`pseudo scan: ${file} is not a WRANGLER_LOG=debug log; run \`wrangler deploy --dry-run\` with WRANGLER_LOG=debug.`);
  }
}

/**
 * Which half of the rule over the FormatJS classes ran, by the entry the module `gco-i18n sync` wrote under `baseDir`
 * names: said on every run, so a module looked for under the wrong directory does not read as a clean result.
 */
function entryRule(baseDir: string): string {
  const entry = syncedCatalogForEntry(baseDir);
  const leanRefused = `"${LEAN_WORKERS_ENTRY}" is refused as an input`;
  if (entry === 'lean') return `${SYNCED_CATALOG_FOR} under ${baseDir} names "${LEAN_WORKERS_ENTRY}": the FormatJS classes are refused as inputs`;
  if (entry === 'full') return `${SYNCED_CATALOG_FOR} under ${baseDir} names "${FULL_WORKERS_ENTRY}": ${leanRefused}`;
  return `no ${SYNCED_CATALOG_FOR} under ${baseDir} names a workers entry: the FormatJS classes are not checked, and ${leanRefused}`;
}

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
  io.out(`bundle-inputs: ${entryRule(options.baseDir)}\n`);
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
 * Under `--no-assets` the form is the whole of what is scanned, so it must hold the script: the part `metadata` names
 * as its `main_module` (or `body_part`), or, where it names none, a part that is neither `metadata` nor a source map.
 * Throws otherwise: a form of metadata alone would pass having read no script.
 */
function assertScriptPart(file: string, parts: readonly UploadFormPart[]): void {
  const metadata = parts.find((part) => part.name === 'metadata');
  let main: unknown;
  try {
    const parsed = metadata === undefined ? undefined : (JSON.parse(Buffer.from(metadata.content).toString('utf8')) as Record<string, unknown>);
    main = parsed?.['main_module'] ?? parsed?.['body_part'];
  } catch {
    main = undefined;
  }
  const scripts = parts.filter((part) => part.name !== 'metadata' && part.type !== SOURCE_MAP_TYPE);
  if (typeof main === 'string') {
    // A part's name is compared as the form writes it: the encoding cannot be reversed.
    const written = formName(main);
    if (!scripts.some((part) => part.name === written)) throw new Error(`pseudo scan: the upload form ${file} holds no part for the main module "${written}".`);
  } else if (scripts.length === 0) {
    throw new Error(`pseudo scan: the upload form ${file} holds no script part, only metadata and source maps.`);
  }
}

/**
 * `pseudo-scan`: refuse an upload or an exported app that carries a pseudo-locale, by path or by the transform's
 * sentinel. `--wrangler-log` scans the assets wrangler uploads, or with `--no-assets` (the Worker's config declares
 * none, so the log lists none) checks only that the log is debug-level and read no assets directory, and requires the
 * form to hold the script; `--upload-form` scans the script it uploads, the parts
 * of the dry run's `--outfile`; each `--dir` scans every file under it (an `expo export` directory, a Worker's dry-run
 * outdir). A path written in a file whose whole quoted string names a file the same dry run ignored is not a finding
 * (decisions.md PD-115): with `--wrangler-log`, in the upload, in the form and in each `--dir`.
 *
 * A source-map part of the form is not read. A map's `sourcesContent` is source text, comments included, that is
 * never executed and never served to a person; every string of the script it describes is in the script's own part,
 * which is read.
 */
export function pseudoScanCommand(argv: readonly string[], io: GateIo): number {
  const { values } = flags(PSEUDO_SCAN_USAGE, () =>
    parseArgs({
      args: [...argv],
      options: {
        'wrangler-log': { type: 'string' },
        'no-assets': { type: 'boolean', default: false },
        'upload-form': { type: 'string' },
        dir: { type: 'string', multiple: true },
        help: HELP,
      },
    }),
  );
  if (values.help) {
    io.out(PSEUDO_SCAN_USAGE);
    return 0;
  }
  const dirs = values.dir ?? [];
  const form = values['upload-form'];
  const log = values['wrangler-log'];
  const noAssets = values['no-assets'];
  if ((log === undefined && form === undefined && dirs.length === 0) || (noAssets && (log === undefined || form === undefined))) {
    io.err(PSEUDO_SCAN_USAGE);
    return 2;
  }
  const findings: { source: string; finding: PseudoFinding }[] = [];
  let files = 0;
  let bytes = 0;
  const logText = log === undefined ? undefined : readFileSync(log, 'utf8');
  if (log !== undefined && noAssets) assertNoAssetsLog(log, logText as string);
  const parts = form === undefined ? undefined : uploadFormParts(form);
  if (noAssets) assertScriptPart(form as string, parts as readonly UploadFormPart[]);
  const upload = logText === undefined || noAssets ? undefined : uploadListFromWranglerLog(logText);
  const ignored = new Set(upload?.ignored ?? []);
  const record = (source: string, result: ScanResult, unit = 'files'): void => {
    files += result.files;
    bytes += result.bytes;
    for (const finding of result.findings) findings.push({ source, finding });
    io.out(`pseudo-scan: ${source}: ${result.files} ${unit}, ${result.bytes} bytes, ${result.findings.length} findings\n`);
  };
  if (noAssets) io.out('pseudo-scan: upload: the Worker declares no assets: 0 files\n');
  if (upload !== undefined) {
    record(`upload from ${upload.assetsDir} (${upload.ignored.length} ignored)`, scanFiles(upload.assetsDir, upload.files, ignored));
  }
  if (form !== undefined && parts !== undefined) {
    const read = parts.filter((part) => part.type !== SOURCE_MAP_TYPE);
    const found = read.flatMap((part): PseudoFinding[] => {
      const segment = pseudoPathSegment(part.name);
      const named: PseudoFinding[] = segment === undefined ? [] : [{ file: part.name, kind: 'path', found: segment }];
      return [...named, ...scanContent(part.name, part.content, ignored)];
    });
    const size = read.reduce((sum, part) => sum + part.content.byteLength, 0);
    record(`upload form ${form} (${parts.length - read.length} source maps not read)`, { files: read.length, bytes: size, findings: found }, 'parts');
  }
  for (const dir of dirs) record(dir, scanFiles(dir, listFiles(dir), ignored));
  for (const { source, finding } of findings) io.err(`  ${source}: ${finding.file}: ${finding.kind} ${JSON.stringify(finding.found)}\n`);
  if (files === 0) {
    io.err('pseudo-scan: nothing to scan, so nothing was checked\n');
    return 2;
  }
  io.out(`pseudo-scan: ${files} files, ${bytes} bytes, ${findings.length} findings\n`);
  return findings.length > 0 ? 1 : 0;
}
