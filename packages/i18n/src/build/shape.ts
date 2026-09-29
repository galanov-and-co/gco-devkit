/**
 * A compiled message's full shape, which `./build` reads to check a translation
 * against English and to generate types. The runtime reads only the names
 * (`namesOf` in `src/shared/format.ts`).
 */
import { FIRST_FORMAT_TYPE, walk } from '../shared/format.js';
import type { Node } from '../shared/format.js';

/** The ICU kind of an argument; `argument` is plain `{x}`. */
export type ArgumentKind = 'argument' | 'select' | 'plural' | 'selectordinal' | 'number' | 'date' | 'time';
const KINDS: readonly ArgumentKind[] = ['argument', 'select', 'plural', 'selectordinal', 'number', 'date', 'time'];

export interface MessageShape {
  /** Each argument with every kind it is used under. */
  readonly args: Map<string, Set<ArgumentKind>>;
  readonly tags: Set<string>;
  /** Each select, plural and selectordinal with its option keys. */
  readonly branches: { readonly name: string; readonly kind: ArgumentKind; readonly keys: readonly string[] }[];
}

export function shapeOf(message: unknown): MessageShape {
  const shape: MessageShape = { args: new Map(), tags: new Set(), branches: [] };
  walk(message, (n: readonly Node[], tag) => {
    const [name, type] = n as [string, number | undefined];
    if (tag) return void shape.tags.add(name);
    const kind = KINDS[type ?? 0] ?? 'argument';
    const kinds = shape.args.get(name) ?? new Set<ArgumentKind>();
    shape.args.set(name, kinds.add(kind));
    if (type !== undefined && type < FIRST_FORMAT_TYPE) {
      shape.branches.push({ name, kind, keys: Object.keys(n[2] as object) });
    }
  });
  return shape;
}
