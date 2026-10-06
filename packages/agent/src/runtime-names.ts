// The names the edge build gives `workerd`'s `node:fs`. `workerd` handles a path as a file URL (Cloudflare's
// `node:fs` page, https://developers.cloudflare.com/workers/runtime-apis/nodejs/fs/): it reads a percent escape as
// the character, writes a space or a character outside ASCII as an escape, takes a backslash for a separator and
// `%2e` for a dot, and drops a tab or a line break. So to it `my notes.txt` and `my%20notes.txt` are one file, and
// to Node they are two. Here a spelled name gets one stored name, the one `workerd` lists the entry under, and
// every stored name is read back as one spelled name, so a name means one entry as it does on Node.
//
// A name without a percent sign or a backslash keeps the stored name `workerd` gives it itself, so it is the entry
// the Worker's own code reaches with that name. tests/workers/runtime-names.workerd.json records how `workerd`
// (1.20260815.1) reads 632 names, and tests/unit/runtime-names.unit.test.ts holds this file to that reading.

const HEX = '0123456789ABCDEF';
const escapeOf = (byte: number): string => `%${HEX[byte >> 4]!}${HEX[byte & 15]!}`;

// The characters `workerd` stores as an escape, and the backslash: a stored name holds the escape of each.
const escaped = (code: number): boolean =>
  (code >= 1 && code <= 0x20) || code === 0x7f || '"#<>?\\^`{}'.includes(String.fromCharCode(code));

/** The byte `text` holds as two upper hex digits at `index`. */
function byteAt(text: string, index: number): number | undefined {
  const high = HEX.indexOf(text[index] ?? '-');
  const low = HEX.indexOf(text[index + 1] ?? '-');
  return high === -1 || low === -1 ? undefined : high * 16 + low;
}

/**
 * The character the escapes at `index` in `text` spell, when they are the UTF-8 form of one outside ASCII, and how
 * many escapes that is.
 */
function wideAt(text: string, index: number): { point: number; escapes: number } | undefined {
  const lead = byteAt(text, index + 1);
  if (text[index] !== '%' || lead === undefined || lead < 0xc2 || lead > 0xf4) return undefined;
  let escapes = 2;
  if (lead >= 0xe0) escapes = lead >= 0xf0 ? 4 : 3;
  let point = lead & (0xff >> (escapes + 1));
  for (let nth = 1; nth < escapes; nth += 1) {
    const at = index + nth * 3;
    const byte = byteAt(text, at + 1);
    if (text[at] !== '%' || byte === undefined || byte < 0x80 || byte > 0xbf) return undefined;
    point = point * 64 + (byte & 0x3f);
  }
  // The shortest form of a character alone, and no surrogate.
  const least = [0, 0, 0x80, 0x800, 0x1_00_00][escapes]!;
  if (point < least || point > 0x10_ff_ff || (point >= 0xd800 && point <= 0xdfff)) return undefined;
  return { point, escapes };
}

/** Whether a percent sign before `index` in `text` would be read back as the start of an escape. */
function startsEscape(text: string, index: number): boolean {
  const byte = byteAt(text, index);
  if (byte === undefined) return false;
  if (byte === 0x25) return startsEscape(text, index + 2);
  return byte < 0x80 ? escaped(byte) : wideAt(`%${text.slice(index)}`, 0) !== undefined;
}

// A name that is a dot segment with an escape for a dot, such as `%2e` or `.%2E`, which `workerd` reads as the dot
// segment: it is stored under the name with one more `25` after its first percent sign, and so is every name that
// is one already.
const DOTS = /^(?:%(?:25)*2[eE](?:\.|%2[eE])?|\.%(?:25)*2[eE])$/;
const DOTS_STORED = /^(?:%25(?:25)*2[eE](?:\.|%2[eE])?|\.%25(?:25)*2[eE])$/;

/** The name `workerd` lists the entry of the spelled `name` under. */
export function storedName(name: string): string {
  if (DOTS.test(name)) return name.replace('%', '%25');
  let stored = '';
  for (let index = 0; index < name.length;) {
    const point = name.codePointAt(index)!;
    const character = String.fromCodePoint(point);
    if (character === '%') stored += startsEscape(name, index + 1) ? '%25' : '%';
    else if (point < 0x80) stored += escaped(point) ? escapeOf(point) : character;
    // A lone surrogate is U+FFFD here, as it is to Node.
    else for (const byte of new TextEncoder().encode(character)) stored += escapeOf(byte);
    index += character.length;
  }
  return stored;
}

/** The spelled name of the entry `workerd` lists as `stored`. */
export function spelledName(stored: string): string {
  if (DOTS_STORED.test(stored)) return stored.replace('%25', '%');
  let name = '';
  for (let index = 0; index < stored.length;) {
    const wide = wideAt(stored, index);
    if (stored[index] !== '%' || !startsEscape(stored, index + 1)) {
      name += stored[index]!;
      index += 1;
    } else if (wide === undefined) {
      name += String.fromCharCode(byteAt(stored, index + 1)!);
      index += 3;
    } else {
      name += String.fromCodePoint(wide.point);
      index += wide.escapes * 3;
    }
  }
  return name;
}

// The escapes `workerd` keeps as they are written, in upper hex: of the characters it writes as escapes, of NUL, of
// the separator and of every byte outside ASCII. Any other it reads as the character.
const kept = (byte: number): boolean =>
  byte !== 0x5c && (escaped(byte) || byte === 0 || byte === 0x2f || byte >= 0x80);

/** `stored` as `workerd` must be given it: a percent sign it would read as an escape is itself escaped. */
function given(stored: string): string {
  return stored.replaceAll(/%(?=([0-9A-Fa-f]{2}))/g, (percent, pair: string) => {
    const byte = byteAt(pair, 0);
    return byte !== undefined && kept(byte) ? percent : '%25';
  });
}

/** Applies `each` to every name of `path`: its separators, and its `.` and `..` segments, stay. */
const byName = (path: string, each: (name: string) => string): string =>
  path
    .split('/')
    .map((segment) =>
      segment === '' || segment === '.' || segment === '..' ? segment : each(segment),
    )
    .join('/');

/**
 * The spelled `path` as `workerd`'s `node:fs` must be given it. A NUL stays: `workerd` refuses a path that holds
 * one, as Node does.
 */
export const runtimePath = (path: string): string =>
  byName(path, (name) => given(storedName(name)));

/** The spelled path of one `workerd` returns, such as a link's target. */
export const spelledPath = (path: string): string => byName(path, spelledName);
