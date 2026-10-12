/**
 * The upload form `wrangler deploy --dry-run --outfile <file>` writes: the multipart body a deploy sends, holding a
 * `metadata` part and one part per uploaded module and source map. It is read by its own boundary, the body's first
 * line, and never by a pattern over the whole file: a module's text may hold anything but the boundary.
 */
import { readFileSync } from 'node:fs';

export interface UploadFormPart {
  /**
   * The part's `name` as the form writes it: `metadata`, or the module's path as the Worker imports it (`index.js`,
   * `chunks/page.mjs`), encoded as {@link formName} encodes it. In a form that wrangler's undici or Node's FormData wrote,
   * it holds no raw CR or LF; a hand-written body can carry one.
   */
  readonly name: string;
  /** The media type of its `Content-Type`, lower-cased and without parameters; empty when it has none. */
  readonly type: string;
  readonly content: Uint8Array;
}

/** The content type wrangler gives a source map it uploads (`upload_source_maps`). */
export const SOURCE_MAP_TYPE = 'application/source-map';

/**
 * `value` as FormData (undici, the serializer wrangler bundles) writes it as a part's name: each lone CR or LF made
 * CRLF, then `\n`, `\r` and `"` escaped as %0A, %0D and %22. `%` is never escaped, so the encoding cannot be reversed
 * (`a"b.js` and `a%22b.js` write one name): compare a name from elsewhere in this encoded form, never a decoded one.
 */
export function formName(value: string): string {
  return value.replace(/\r\n|\r|\n/g, '\r\n').replace(/\n/g, '%0A').replace(/\r/g, '%0D').replace(/"/g, '%22');
}

const CRLF = Buffer.from('\r\n');
const DASHES = Buffer.from('--');

/**
 * Every part of the form in `file`, in order.
 *
 * @throws Error when the file cannot be read or is not a complete multipart body.
 */
export function uploadFormParts(file: string): UploadFormPart[] {
  let body: Buffer;
  try {
    body = readFileSync(file);
  } catch (error) {
    throw new Error(`pseudo scan: cannot read the upload form ${file}: ${(error as Error).message}`);
  }
  const refuse = (why: string): never => {
    throw new Error(`pseudo scan: ${file} is not an upload form (${why}); write it with \`wrangler deploy --dry-run --outfile\`.`);
  };
  const firstLine = body.indexOf(CRLF);
  if (firstLine <= DASHES.length || !body.subarray(0, DASHES.length).equals(DASHES)) return refuse('its first line is not a boundary');
  // Every later boundary follows a line break that belongs to it, not to the part before it.
  const delimiter = Buffer.concat([CRLF, body.subarray(0, firstLine)]);
  const parts: UploadFormPart[] = [];
  let at = firstLine + CRLF.length;
  for (;;) {
    const end = body.indexOf(delimiter, at);
    const blank = body.indexOf('\r\n\r\n', at);
    if (end === -1 || blank === -1 || blank + 2 * CRLF.length > end) return refuse(`part ${parts.length + 1} has no headers or no end`);
    // FormData writes the headers in UTF-8 and a name encoded as formName encodes it; the name is kept as written.
    const headers = body.toString('utf8', at, blank).split('\r\n');
    const header = (name: string): string => headers.find((line) => line.toLowerCase().startsWith(`${name}:`))?.slice(name.length + 1) ?? '';
    const name = /;\s*name="([^"]*)"/i.exec(header('content-disposition'))?.[1];
    if (name === undefined) return refuse(`part ${parts.length + 1} has no name`);
    const type = (header('content-type').split(';')[0] as string).trim().toLowerCase();
    parts.push({ name, type, content: body.subarray(blank + 2 * CRLF.length, end) });
    const after = end + delimiter.length;
    const next = body.subarray(after, after + CRLF.length);
    if (next.equals(DASHES)) return parts;
    if (!next.equals(CRLF)) return refuse(`the boundary after part ${parts.length} is cut short`);
    at = after + CRLF.length;
  }
}
