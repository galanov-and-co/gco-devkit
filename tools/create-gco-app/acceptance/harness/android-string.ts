/**
 * The text Android resolves for one `<string>` of a `strings.xml`, read the way aapt2 compiles it, so a
 * check compares what the app shows rather than how the writer spelled it: `"Joe's"` and `Joe\'s`
 * are the same resource. Text aapt2 refuses throws, so a writer that stops escaping fails the check
 * the way it would fail the Android build.
 *
 * aapt2's rules, in its order: XML entities decode, surrounding whitespace is trimmed, an unescaped
 * `"` opens or closes a quoted run and is dropped, whitespace outside a quoted run collapses to one
 * space, and `\` escapes the next character (`\n`, `\t` and `\uXXXX` name one; any other stands for
 * itself).
 *
 * What aapt2 37.0.0 refuses, measured (`aapt2 compile` + `link`), and so what throws here: a bare `&`
 * or an entity XML does not define, a raw `<`, an unescaped `'` outside a quoted run, a leading
 * unescaped `?` (read as an attribute reference), and a `\u` followed by fewer than four hex digits
 * before the end of the text. Inner markup (`<b>`, `<xliff:g>`) is refused too: aapt2 accepts it as a
 * styled string, which no writer here emits.
 *
 * A leaf module: it imports nothing from the harness barrel.
 */

const ENTITIES: Record<string, string> = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'" };

function refuse(source: string, reason: string): never {
  throw new Error(`aapt2 refuses <string> text ${JSON.stringify(source)}: ${reason}`);
}

function decodeEntities(source: string): string {
  if (source.includes('<')) refuse(source, 'a raw < (markup or a malformed element)');
  return source.replace(/&([^;&\s]*);?/g, (match, entity: string) => {
    if (!match.endsWith(';')) refuse(source, 'a bare &');
    if (/^#x[0-9a-f]+$/i.test(entity))
      return String.fromCodePoint(Number.parseInt(entity.slice(2), 16));
    if (/^#\d+$/.test(entity)) return String.fromCodePoint(Number.parseInt(entity.slice(1), 10));
    const named = ENTITIES[entity];
    return named ?? refuse(source, `an undefined entity &${entity};`);
  });
}

/** The value aapt2 compiles from the source text of one `<string>` element; throws where aapt2 refuses it. */
export function resolveAndroidString(source: string): string {
  const text = decodeEntities(source).replace(/^[\t\n\v\f\r ]+|[\t\n\v\f\r ]+$/g, '');
  if (text.startsWith('?')) refuse(source, 'a leading unescaped ? (an attribute reference)');
  let result = '';
  let quoted = false;
  let lastWasSpace = false;
  for (let index = 0; index < text.length; index++) {
    const character = text.charAt(index);
    if (/[\t\n\v\f\r ]/.test(character) && !quoted) {
      if (!lastWasSpace) result += ' ';
      lastWasSpace = true;
      continue;
    }
    lastWasSpace = false;
    if (character === '"') {
      quoted = !quoted;
    } else if (character === "'" && !quoted) {
      refuse(source, 'an unescaped apostrophe');
    } else if (character === '\\') {
      index++;
      if (index === text.length) break;
      const escaped = text.charAt(index);
      if (escaped === 'n') result += '\n';
      else if (escaped === 't') result += '\t';
      else if (escaped === 'u') {
        const digits = /^[0-9a-f]{0,4}/i.exec(text.slice(index + 1))![0];
        if (digits.length < 4 && index + 1 + digits.length < text.length) {
          refuse(source, 'an invalid unicode escape sequence');
        }
        const code = digits === '' ? 0 : Number.parseInt(digits, 16);
        if (code !== 0) result += String.fromCharCode(code);
        index += digits.length;
      } else result += escaped;
    } else {
      result += character;
    }
  }
  return result;
}

/**
 * The resolved text of the `<string name="…">` named `name` in `xml`, or `undefined` when the file
 * has none. Throws when it has more than one, since Android would refuse the file, and where aapt2
 * refuses the element's text. XML comments are dropped first. The match is spelling-bound: `name`
 * must be the element's first attribute, as every Expo writer emits it; any other order reads as
 * missing.
 */
export function androidStringResource(xml: string, name: string): string | undefined {
  const escapedName = name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const uncommented = xml.replace(/<!--[\s\S]*?-->/g, '');
  const matches = [
    ...uncommented.matchAll(
      new RegExp(`<string\\s+name="${escapedName}"[^>]*>([\\s\\S]*?)</string>`, 'g'),
    ),
  ];
  if (matches.length > 1) {
    throw new Error(`strings.xml holds ${matches.length} <string name="${name}"> elements`);
  }
  const source = matches[0]?.[1];
  return source === undefined ? undefined : resolveAndroidString(source);
}
