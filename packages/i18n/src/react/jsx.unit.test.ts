import { createElement } from 'react';
import type { ReactNode } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';

import { compileSource } from '../build/compile.js';
import { UnmappedTagError } from '../shared/errors.js';
import { formattersFor } from '../shared/formatters.js';
import { toLocaleTag } from '../shared/locale.js';
import { createT } from '../shared/t.js';
import type { T } from '../shared/t.js';
import { withJsx } from './jsx.js';

const FSI = '⁨';
const PDI = '⁩';

const { catalog } = compileSource({
  tagged: { message: 'Read the <terms>Terms & Conditions</terms>, {name}.', context: '' },
  nested: { message: '<strong>{count, plural, one {# tale} other {# tales}} by <em>{name}</em></strong>', context: '' },
  plain: { message: 'Plain', context: '' },
});
const locale = toLocaleTag('en');
const t: T = createT(catalog, { locale, formatters: formattersFor(locale) });
const tj = withJsx(t) as unknown as T & {
  jsx(key: string, params?: object, tags?: Record<string, (children: ReactNode) => ReactNode>): ReturnType<typeof createElement>;
};

describe('withJsx', () => {
  it('returns the same function with jsx attached', () => {
    expect(tj).toBe(t);
    expect(typeof tj.jsx).toBe('function');
  });

  it('renders elements from the call site’s mapping; React escapes the parameter, the isolates stay', () => {
    const el = tj.jsx('tagged', { name: '<script>x</script>' }, { terms: (c) => createElement('a', { href: '/terms' }, c) });
    expect(renderToStaticMarkup(el)).toBe(
      `Read the <a href="/terms">Terms &amp; Conditions</a>, ${FSI}&lt;script&gt;x&lt;/script&gt;${PDI}.`,
    );
  });

  it('renders nested tags with a plural inside', () => {
    const el = tj.jsx(
      'nested',
      { count: 2, name: 'Ada' },
      { strong: (c) => createElement('b', null, c), em: (c) => createElement('i', null, c) },
    );
    expect(renderToStaticMarkup(el)).toBe(`<b>${FSI}2${PDI} tales by <i>${FSI}Ada${PDI}</i></b>`);
  });

  it('maps a tag to a component, as React Native maps it to Text', () => {
    const Text = ({ children }: { children?: ReactNode }) => createElement('span', { 'data-rn': 'Text' }, children);
    const el = createElement(Text, null, tj.jsx('tagged', { name: 'Ada' }, { terms: (c) => createElement(Text, null, c) }));
    expect(renderToStaticMarkup(el)).toBe(
      `<span data-rn="Text">Read the <span data-rn="Text">Terms &amp; Conditions</span>, ${FSI}Ada${PDI}.</span>`,
    );
  });

  it('throws UnmappedTagError for a tag with no mapping', () => {
    expect(() => tj.jsx('tagged', { name: 'A' })).toThrow(UnmappedTagError);
  });

  it('renders an untagged message as its text', () => {
    expect(renderToStaticMarkup(tj.jsx('plain'))).toBe('Plain');
  });

  it('refuses a t that createT did not make', () => {
    const fake = Object.assign(() => '', { html: () => '', locale }) as unknown as T;
    expect(() => withJsx(fake)).toThrow('withJsx takes a t made by createT or catalogFor');
  });
});
