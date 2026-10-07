// How `workerd`'s `node:fs` reads a file name: the names whose reading tests/workers/runtime-names.workerd.json
// records (measured on `workerd` 1.20260815.1), and that reading as a function, `stores`. `workerd` handles a path
// as a file URL (Cloudflare's `node:fs` page, https://developers.cloudflare.com/workers/runtime-apis/nodejs/fs/),
// so it rewrites a name before it looks it up, and two spellings can name one entry. The `workerd` tier holds the
// record and `stores` to the runtime; the unit tier holds `src/runtime-names.ts` to `stores`.
import { mkdirSync, readdirSync, writeFileSync } from 'node:fs';

const hex = (byte: number): string => byte.toString(16).padStart(2, '0');

/** Every name the record holds: what a file written under that name is listed as. */
export function tableNames(): string[] {
  const names: string[] = [];
  // Every ASCII character a name can hold on Node: all but `/`; NUL is there to show it refused.
  for (let code = 0; code < 128; code += 1)
    if (code !== 0x2f) names.push(`a${String.fromCharCode(code)}b`);
  // A character at either end, where a URL is trimmed.
  for (const edge of [' ', '\t', '\n', '\u0001', '\u001f', '\u007f'])
    names.push(`a${edge}`, `${edge}a`);
  // Every percent escape, in upper and lower hex.
  for (let byte = 0; byte < 256; byte += 1)
    names.push(`a%${hex(byte).toUpperCase()}b`, `a%${hex(byte)}b`);
  names.push(
    // An escape of an escape, and a percent sign that starts none.
    ...['%', 'a%', '%zz', '%4', 'a%4z', '%%', '%%41', '%41%', 'a%2%41', '%g1', '%aB', '%Ab'],
    ...['%25', '%2541', '%2520', '%252520', '%25%25', '%2525', '%25c3', '%25C3', '%25zz'],
    ...['%255C', '%252F', '%2500', '..%25', 'a%252eb'],
    // Escapes of bytes that are no character alone, and of whole characters.
    ...['%C3', '%C3%28', '%E2%82', '%FF', '%80', '%C0%AF', '%ED%A0%80'],
    ...['%C3%BC', '%c3%bc', 'x%C3%BCy', '%F0%9F%98%80'],
    // Escapes that spell a dot or a separator in a longer form than UTF-8 allows, one of a surrogate, and an
    // escape of a percent sign before the escape of a byte the runtime keeps.
    ...['%E0%80%AE', '%E0%80%AF', '%C0%AE', '%ED%BF%BF', '%00', '%252500', '%25252500', '%2580'],
    // The separator and the dot segments, spelled with escapes.
    ...['%2F', '%2f', 'a%2Fb', '%5C', '%5c', '\\', 'a\\\\b'],
    ...['%2E', '%2e', '%2e%2e', '%2E%2E', '.%2e', '%2e.', '%252e', '%252e%252e', '%2e%252e'],
    ...['...', '. .', '.hidden', 'a.', 'a..', '..a'],
    // Characters outside ASCII, in both Unicode normal forms, and a lone surrogate.
    ...['ü', 'ü', 'é', 'é', '日本', '😀', '\ud800', ' ', ' ', '​'],
    ...['İ', 'ß', 'A', 'a', ' ', '?', '#', '-', '~', 'con', 'a{b}', 'a[b]', 'a<b>'],
  );
  return names;
}

/** Names of the characters a URL reads in its own way, drawn the same on every run. */
export function drawnNames(
  count: number,
  alphabet: readonly string[] = [
    ...'%%%%2255eE0C3BbAaFf.. \\?#~!',
    'ü',
    '\t',
    '\u0001',
    '\u00e9',
    '日',
  ],
): string[] {
  let seed = 20_261_006;
  const next = (below: number): number => {
    seed = (seed * 1_103_515_245 + 12_345) % 2_147_483_648;
    return seed % below;
  };
  return Array.from({ length: count }, () =>
    Array.from({ length: 1 + next(8) }, () => alphabet[next(alphabet.length)]!).join(''),
  );
}

/** What a file written as `dir/name`, in a directory made for it, is listed as there, or the error's code. */
export function measured(dir: string, name: string): string {
  mkdirSync(dir, { recursive: true });
  try {
    writeFileSync(`${dir}/${name}`, 'x');
  } catch (error) {
    return `threw ${String((error as { code?: unknown }).code)}`;
  }
  return readdirSync(dir).join(' and ');
}

// The bytes whose escape `workerd` keeps as it is written, in upper hex: the URL path percent-encode set, the
// separator and every byte outside ASCII. It reads the escape of any other byte as the character.
const kept = (byte: number): boolean =>
  byte <= 0x20 || byte >= 0x7f || '"#/<>?^`{}'.includes(String.fromCharCode(byte));

/** The characters `workerd` writes as escapes itself. */
const escaped = (code: number): boolean => code !== 0x2f && kept(code);

/**
 * What `workerd` lists a file written as `name` in an empty directory as, or the error of the write. A name it
 * reads as a path (one holding a separator, or a dot segment) is refused, since it names no file in that
 * directory: `EISDIR` when it names the directory or its parent, `ENOENT` under a directory that is missing.
 */
export function stores(name: string): string {
  if (name.includes('\0')) return 'threw ERR_INVALID_ARG_VALUE';
  // A URL parser drops these three anywhere, and a space or a control character at the end of the whole input.
  let text = name.replaceAll(/[\t\n\r]/g, '');
  while (text !== '' && text.charCodeAt(text.length - 1) <= 0x20) text = text.slice(0, -1);
  let stored = '';
  for (let index = 0; index < text.length;) {
    const pair = text.slice(index + 1, index + 3);
    if (text[index] === '%' && /^[0-9A-Fa-f]{2}$/.test(pair)) {
      const byte = Number.parseInt(pair, 16);
      stored += kept(byte) ? `%${pair.toUpperCase()}` : String.fromCharCode(byte);
      index += 3;
    } else {
      const point = text.codePointAt(index)!;
      const character = String.fromCodePoint(point);
      stored += escaped(point)
        ? [...new TextEncoder().encode(character)]
            .map((byte) => `%${hex(byte).toUpperCase()}`)
            .join('')
        : character;
      index += character.length;
    }
  }
  const segments = stored.replaceAll('\\', '/').split('/');
  const dots = (segment: string): number | undefined => {
    const plain = segment.replaceAll(/%2e/gi, '.');
    if (plain === '.') return 1;
    return plain === '..' ? 2 : undefined;
  };
  const named = segments.filter((segment) => segment !== '' && dots(segment) !== 1);
  if (named.length === 0 || named.some((segment) => dots(segment) === 2)) return 'threw EISDIR';
  return named.length > 1 ? 'threw ENOENT' : named[0]!;
}
