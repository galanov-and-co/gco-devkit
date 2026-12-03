/**
 * The text Android resolves for one `<string>` of a `strings.xml`, read the way aapt2 compiles it, so a
 * check compares what the app shows rather than how the writer spelled it: `"Joe's"` and `Joe\'s`
 * are the same resource.
 *
 * aapt2's rules, in its order: XML entities decode, surrounding whitespace is trimmed, an unescaped
 * `"` opens or closes a quoted run and is dropped, whitespace outside a quoted run collapses to one
 * space, and `\` escapes the next character (`\n`, `\t` and `\uXXXX` name one; any other stands for
 * itself).
 *
 * A leaf module: it imports nothing from the harness barrel.
 */

const ENTITIES: Record<string, string> = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'" };

function decodeEntities(text: string): string {
  return text.replace(/&(#x[0-9a-f]+|#\d+|amp|lt|gt|quot|apos);/gi, (_, entity: string) => {
    if (entity.startsWith('#x') || entity.startsWith('#X')) {
      return String.fromCodePoint(Number.parseInt(entity.slice(2), 16));
    }
    if (entity.startsWith('#')) return String.fromCodePoint(Number.parseInt(entity.slice(1), 10));
    return ENTITIES[entity.toLowerCase()] ?? `&${entity};`;
  });
}

/** The value aapt2 compiles from the source text of one `<string>` element. */
export function resolveAndroidString(source: string): string {
  const text = decodeEntities(source).replace(/^[\t\n\v\f\r ]+|[\t\n\v\f\r ]+$/g, '');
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
    } else if (character === '\\') {
      index++;
      if (index === text.length) break;
      const escaped = text.charAt(index);
      if (escaped === 'n') result += '\n';
      else if (escaped === 't') result += '\t';
      else if (escaped === 'u' && /^[0-9a-f]{4}$/i.test(text.slice(index + 1, index + 5))) {
        result += String.fromCharCode(Number.parseInt(text.slice(index + 1, index + 5), 16));
        index += 4;
      } else result += escaped;
    } else {
      result += character;
    }
  }
  return result;
}

/**
 * The resolved text of the `<string name="…">` named `name` in `xml`, or `undefined` when the file
 * has none. Throws when it has more than one, since Android would refuse the file.
 */
export function androidStringResource(xml: string, name: string): string | undefined {
  const escapedName = name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const matches = [
    ...xml.matchAll(new RegExp(`<string\\s+name="${escapedName}"[^>]*>([\\s\\S]*?)</string>`, 'g')),
  ];
  if (matches.length > 1) {
    throw new Error(`strings.xml holds ${matches.length} <string name="${name}"> elements`);
  }
  const source = matches[0]?.[1];
  return source === undefined ? undefined : resolveAndroidString(source);
}
