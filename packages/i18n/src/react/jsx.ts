/**
 * `t.jsx`: the split `t.html` renders, as React elements, for React and React
 * Native alike. React escapes the text; each tag's element comes from the call
 * site's mapping, whose return is trusted.
 */
import { createElement, Fragment } from 'react';
import type { ReactElement, ReactNode } from 'react';

import { splitOf } from '../shared/t.js';
import type { MessageKey, T, TaggedArgs } from '../shared/t.js';
import type { Part } from '../shared/markup.js';

export interface TJsx extends T {
  /** Elements for React and React Native; each mapping gets the child nodes, its return is trusted. */
  jsx<K extends MessageKey>(key: K, ...args: TaggedArgs<K, (children: ReactNode) => ReactNode>): ReactElement;
}

type Render = (children: ReactNode) => ReactNode;

function toNodes(parts: readonly Part[], tags: Readonly<Record<string, Render>>): ReactNode[] {
  return parts.map((part) =>
    typeof part === 'string'
      ? part
      : ((Object.hasOwn(tags, part.tag) ? tags[part.tag] : undefined)?.(createElement(Fragment, null, ...toNodes(part.children, tags))) ?? null),
  );
}

/** Attaches `t.jsx` to a `t` from `createT` or `catalogFor` and returns the same function. */
export function withJsx(t: T): TJsx {
  const split = splitOf(t);
  const jsx = (key: string, params?: object, tags?: Record<string, Render>): ReactElement =>
    createElement(Fragment, null, ...toNodes(split(key, params, tags), tags ?? {}));
  return Object.assign(t, { jsx }) as unknown as TJsx;
}
