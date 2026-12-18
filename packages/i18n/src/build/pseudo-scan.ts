/// <reference types="node" />
/**
 * The pseudo-locale scan: whether a production upload or an exported app carries a pseudo-locale, by path or by text.
 *
 * Text is found by the pseudo transform's sentinel alone, never by accents, brackets or bidi marks, which real French,
 * Vietnamese, Arabic and Hebrew carry too. The sentinel is looked for in every encoding a build may leave it in: UTF-8
 * (pages, JSON, CSS), UTF-16 (Hermes bytecode keeps non-ASCII strings that way; there with the character every pseudo
 * message has after it), and the escapes a bundler or an HTML serializer writes for it. A pseudo path is a path segment named for a pseudo-locale (`en-XA/`, `en-XA.json`), in
 * the upload list or written in a file (`/en-XA/`, `en-XA.json`): a tag alone is not one, since the registry and a
 * `LOCALES` list name the pseudo-locales legitimately.
 *
 * A path written in a file is not a finding when the whole quoted string holding it names a file the same dry run
 * ignored: an Astro SSR build lists every `public/` file in its server manifest, the pseudo catalogs `.assetsignore`
 * keeps out of the upload among them, and a request for one is a 404.
 */
import { existsSync, readFileSync, readdirSync, statSync } from 'node:fs';
import path from 'node:path';

import { PSEUDO_LOCALES } from '../registry/languages.js';
import { I18nError } from '../shared/errors.js';
import { PSEUDO_SENTINEL } from './pseudo.js';

const SENTINEL_CODE = PSEUDO_SENTINEL.codePointAt(0)!;
const SENTINEL_HEX = SENTINEL_CODE.toString(16);

/** Every byte form of the sentinel the scan looks for, by name. */
export const SENTINEL_FORMS: readonly (readonly [string, Uint8Array])[] = Object.freeze([
  ['UTF-8', Buffer.from(PSEUDO_SENTINEL, 'utf8')],
  // In UTF-16 the sentinel alone is ASCII-shaped (U+2063 is the bytes of "c "), so these forms carry what every
  // pseudo message has next: `[` for en-XA, U+200F RIGHT-TO-LEFT MARK for ar-XB. Both hold a byte ASCII never does.
  // Little-endian only: Hermes writes it, and nothing a build emits is big-endian (measured: a
  // big-endian form matched the little-endian bytes one byte out of step).
  ...(['[', '\u200F'] as const).map((next) => ['UTF-16LE', Buffer.from(`${PSEUDO_SENTINEL}${next}`, 'utf16le')] as const),
  // U+2063's hex has no letter, so no escape has a second case.
  [`\\u${SENTINEL_HEX}`, Buffer.from(`\\u${SENTINEL_HEX}`.repeat(2))],
  [`\\u{${SENTINEL_HEX}}`, Buffer.from(`\\u{${SENTINEL_HEX}}`.repeat(2))],
  [`&#x${SENTINEL_HEX};`, Buffer.from(`&#x${SENTINEL_HEX};`.repeat(2))],
  [`&#${SENTINEL_CODE};`, Buffer.from(`&#${SENTINEL_CODE};`.repeat(2))],
]);

const PSEUDO_TAGS = PSEUDO_LOCALES.map((pseudo) => pseudo.code);

/**
 * The pseudo paths a file's text may hold: `/en-XA/` and `en-XA.json` for each pseudo-locale, in any case, as a URL or
 * a file system that ignores case reaches `/EN-xa/` too. Matched over the bytes read as latin1, one character a byte.
 * A pseudo tag is letters and a hyphen, so it needs no escaping.
 */
const TAG_ALTERNATION = PSEUDO_TAGS.join('|');
const PATH_TEXT = new RegExp(`/(?:${TAG_ALTERNATION})/|(?:${TAG_ALTERNATION})\\.json`, 'gi');
const LOWER_TAGS = PSEUDO_TAGS.map((tag) => tag.toLowerCase());

export type PseudoFindingKind = 'path' | 'sentinel' | 'path-in-text';

export interface PseudoFinding {
  /** The file, relative to what was scanned. */
  readonly file: string;
  readonly kind: PseudoFindingKind;
  /** The segment, the sentinel's form or the path text found. */
  readonly found: string;
}

/** The pseudo-locale a relative path names in one of its segments (`en-XA/…`, `…/ar-XB.json`, any case), if any. */
export function pseudoPathSegment(relative: string): string | undefined {
  for (const segment of relative.split(/[/\\]/)) {
    const lower = segment.toLowerCase();
    if (LOWER_TAGS.some((t) => lower === t || lower.startsWith(`${t}.`))) return segment;
  }
  return undefined;
}

const QUOTES = ['"', "'", '`'];

/**
 * The text between the nearest quote before `text[start, end)` and the same quote after it; undefined when there is
 * none. It is only ever compared whole with an ignored file's path, which holds no quote or line break, so a span
 * that crosses one, outside any string literal, never matches.
 */
function quotedAround(text: string, start: number, end: number): string | undefined {
  let open = start - 1;
  while (open >= 0 && !QUOTES.includes(text[open]!)) open -= 1;
  if (open < 0) return undefined;
  const close = text.indexOf(text[open]!, end);
  return close === -1 ? undefined : text.slice(open + 1, close);
}

/**
 * What `content` carries of a pseudo-locale: the sentinel's forms and the pseudo paths written in it. `ignored` holds
 * the files the same dry run kept back, relative to the assets root (`_i18n/en-XA.json`, `main/en-XA/index.html`): a
 * path whose whole quoted string is one of them, read from the assets root with one leading `/` dropped, is not a
 * finding. A base is not stripped: Astro writes it into the manifest and wrangler into the ignored path alike.
 */
export function scanContent(file: string, bytes: Uint8Array, ignored: ReadonlySet<string> = new Set()): PseudoFinding[] {
  const content = Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const findings: PseudoFinding[] = [];
  const forms = new Set<string>();
  for (const [form, bytes] of SENTINEL_FORMS) if (content.includes(bytes)) forms.add(form);
  for (const form of forms) findings.push({ file, kind: 'sentinel', found: form });
  const text = content.toString('latin1');
  const texts = new Set<string>();
  for (const match of text.matchAll(PATH_TEXT)) {
    const quoted = quotedAround(text, match.index, match.index + match[0].length);
    if (quoted !== undefined && ignored.has(quoted.startsWith('/') ? quoted.slice(1) : quoted)) continue;
    texts.add(match[0]);
  }
  for (const found of texts) findings.push({ file, kind: 'path-in-text', found });
  return findings;
}

export interface ScanResult {
  readonly files: number;
  readonly bytes: number;
  readonly findings: readonly PseudoFinding[];
}

/** Scan `files` (relative to `dir`): each path, then each file's bytes; `ignored` as for `scanContent`. */
export function scanFiles(dir: string, files: readonly string[], ignored: ReadonlySet<string> = new Set()): ScanResult {
  const findings: PseudoFinding[] = [];
  let bytes = 0;
  for (const file of files) {
    const segment = pseudoPathSegment(file);
    if (segment !== undefined) findings.push({ file, kind: 'path', found: segment });
    let content: Buffer;
    try {
      content = readFileSync(path.join(dir, file));
    } catch (error) {
      throw new I18nError(`pseudo scan: cannot read ${path.join(dir, file)}: ${(error as Error).message}`);
    }
    bytes += content.length;
    findings.push(...scanContent(file, content, ignored));
  }
  return { files: files.length, bytes, findings };
}

/** Every file under `dir`, relative to it, sorted. */
export function listFiles(dir: string): string[] {
  const files: string[] = [];
  const walk = (relative: string): void => {
    for (const entry of readdirSync(path.join(dir, relative), { withFileTypes: true })) {
      const child = relative === '' ? entry.name : `${relative}/${entry.name}`;
      if (entry.isDirectory()) walk(child);
      else files.push(child);
    }
  };
  try {
    walk('');
  } catch (error) {
    throw new I18nError(`pseudo scan: cannot read ${dir}: ${(error as Error).message}`);
  }
  return files.sort();
}

export interface UploadList {
  /** The assets directory wrangler read. */
  readonly assetsDir: string;
  /** The files it uploads, relative to `assetsDir`. */
  readonly files: readonly string[];
  /**
   * The files `.assetsignore` kept back. wrangler logs an ignored directory too (`en-XA/about` under `en-XA/`); it is
   * left out, so a link to it (`"/en-XA/about"`, a page without its trailing slash) stays a finding.
   */
  readonly ignored: readonly string[];
}

const READ_LINE = /^.*Read (\d+) files? from the assets directory (.+?)\s*$/m;

/**
 * The asset upload list from a `WRANGLER_LOG=debug wrangler deploy --dry-run` log: the entries listed after its
 * "Read N files from the assets directory" line (directories included in N), minus each "Ignoring asset:" entry.
 * Throws when the log has no such line (wrangler was not run at debug level, or uploads no assets) or the listing does
 * not hold N entries.
 */
export function uploadListFromWranglerLog(log: string): UploadList {
  const read = READ_LINE.exec(log);
  if (read === null) {
    throw new I18nError(
      'pseudo scan: the wrangler log has no "Read N files from the assets directory" line; run `wrangler deploy --dry-run` with WRANGLER_LOG=debug.',
    );
  }
  const count = Number(read[1]);
  const assetsDir = read[2]!;
  const lines = log.slice(read.index + read[0].length).split(/\r?\n/).slice(1);
  const listed: string[] = [];
  for (const line of lines) {
    if (!line.startsWith('/')) break;
    listed.push(line.slice(1).trimEnd());
  }
  if (listed.length !== count) {
    throw new I18nError(`pseudo scan: wrangler read ${count} asset entries but the log lists ${listed.length}; run it with WRANGLER_LOG=debug.`);
  }
  const ignored = [...log.matchAll(/^Ignoring asset: (.+?)\s*$/gm)].map((m) => (m[1]!).replace(/^\//, ''));
  const ignoredSet = new Set(ignored);
  const listedFiles = new Set<string>();
  const files: string[] = [];
  for (const entry of listed) {
    let isFile: boolean;
    try {
      isFile = statSync(path.join(assetsDir, entry)).isFile();
    } catch (error) {
      throw new I18nError(`pseudo scan: the listed asset ${entry} is not in ${assetsDir}: ${(error as Error).message}`);
    }
    if (!isFile) continue;
    listedFiles.add(entry);
    if (!ignoredSet.has(entry)) files.push(entry);
  }
  return { assetsDir, files: files.sort(), ignored: ignored.filter((entry) => listedFiles.has(entry)) };
}

/** One `.assetsignore` pattern as a regular expression over a `/`-separated path, and whether it names directories only. */
function ignorePattern(line: string): { re: RegExp; dirOnly: boolean } {
  let pattern = line;
  const dirOnly = pattern.endsWith('/');
  if (dirOnly) pattern = pattern.slice(0, -1);
  const anchored = pattern.includes('/');
  if (pattern.startsWith('/')) pattern = pattern.slice(1);
  let re = '';
  for (let i = 0; i < pattern.length; i += 1) {
    const ch = pattern[i]!;
    if (pattern.startsWith('**/', i)) {
      re += '(?:.*/)?';
      i += 2;
    } else if (pattern.startsWith('**', i)) {
      re += '.*';
      i += 1;
    } else if (ch === '*') re += '[^/]*';
    else if (ch === '?') re += '[^/]';
    else if (ch === '[') {
      const close = pattern.indexOf(']', i + 2);
      if (close === -1) re += '\\[';
      else {
        const body = pattern.slice(i + 1, close);
        re += `[${body.startsWith('!') ? `^${body.slice(1)}` : body}]`;
        i = close;
      }
    } else re += ch.replace(/[.+^${}()|\\]/g, '\\$&');
  }
  return { re: new RegExp(`^${anchored ? '' : '(?:.*/)?'}${re}$`), dirOnly };
}

/**
 * Whether a path relative to the assets root is kept out of the upload by an `.assetsignore` of `text`, read as
 * gitignore patterns are: a pattern holding no `/` but a trailing one matches at any depth, a trailing `/` names
 * directories only, and a matched directory keeps back everything under it. A negation (`!`) is refused: a scan that
 * guessed what it brings back could miss a file the deploy uploads.
 */
export function assetsIgnoreMatcher(text: string): (relative: string) => boolean {
  const patterns: { re: RegExp; dirOnly: boolean }[] = [];
  for (const raw of text.split(/\r?\n/)) {
    const line = raw.replace(/\s+$/, '');
    if (line === '' || line.startsWith('#')) continue;
    if (line.startsWith('!')) {
      throw new I18nError(`pseudo scan: .assetsignore holds the negation ${line}, which the scan does not read; list what to ignore instead.`);
    }
    patterns.push(ignorePattern(line));
  }
  return (relative) => {
    const parts = relative.split('/');
    for (let end = 1; end <= parts.length; end += 1) {
      const prefix = parts.slice(0, end).join('/');
      const isDir = end < parts.length;
      if (patterns.some((p) => (isDir || !p.dirOnly) && p.re.test(prefix))) return true;
    }
    return false;
  };
}

export interface BuildOutputUpload {
  /** The entry Worker's assets directory. */
  readonly assetsDir: string;
  /** The assets the deploy uploads, relative to `assetsDir`. */
  readonly files: readonly string[];
  /** The assets `.assetsignore` keeps back. */
  readonly ignored: readonly string[];
  /** The entry Worker's bundle directory: the script and its chunks. */
  readonly bundleDir: string;
  /** The bundle's files, relative to `bundleDir`, source maps left out. */
  readonly bundleFiles: readonly string[];
  /** How many source maps the bundle holds, not read. */
  readonly sourceMaps: number;
}

/**
 * What a `cf deploy --prebuilt` of the Build Output rooted at `root` (`.cloudflare/output/v1/`, or a release's
 * `dist/<env>/[<base>/]`) uploads: the entry Worker's `assets/` minus what its `.assetsignore` keeps back (and the
 * `.assetsignore` itself), and its `bundle/`. A dry run of cf prints only a count of the assets, so the list is walked
 * here. A bundle's source maps are not read: a map's `sourcesContent` is source text that is never executed and never
 * served to a person, and every string of the script it describes is in the script itself.
 */
export function buildOutputUpload(root: string): BuildOutputUpload {
  const worker = path.join(root, 'workers', 'default');
  try {
    statSync(path.join(root, 'config.json'));
    statSync(path.join(worker, 'worker.config.json'));
  } catch {
    throw new I18nError(`pseudo scan: ${root} is not a Build Output root: it needs config.json and workers/default/worker.config.json.`);
  }
  // A Worker that declares no assets has no assets directory, and one with assets need not ignore any.
  const assetsDir = path.join(worker, 'assets');
  const assets = existsSync(assetsDir) ? listFiles(assetsDir).filter((file) => file !== '.assetsignore') : [];
  const ignoreFile = path.join(assetsDir, '.assetsignore');
  const ignore = assetsIgnoreMatcher(existsSync(ignoreFile) ? readFileSync(ignoreFile, 'utf8') : '');
  const bundleDir = path.join(worker, 'bundle');
  const bundle = listFiles(bundleDir);
  const bundleFiles = bundle.filter((file) => !file.endsWith('.map'));
  return {
    assetsDir,
    files: assets.filter((file) => !ignore(file)),
    ignored: assets.filter((file) => ignore(file)),
    bundleDir,
    bundleFiles,
    sourceMaps: bundle.length - bundleFiles.length,
  };
}
