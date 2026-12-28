import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

import { OUTPUT } from './settings.ts';

/** Both reports on one page that needs no other file. */
export const PAGE = join(OUTPUT, 'ui-checks.html');
/** What each of the two put on it, because they may run one after the other. */
const PARTS = join(OUTPUT, 'page');

export interface Section {
  title: string;
  count: number;
  /** What to do about it. */
  hint?: string;
  html: string;
}

export interface Part {
  /** In a sentence or two, what was checked and how it went. */
  summary: string;
  sections: Section[];
}

export interface Shown {
  label: string;
  /** What the picture shows, for somebody who can't see it. */
  alt: string;
  image: Buffer;
  contentType: string;
}

const MISSING = {
  'page-check': 'The page check has not run.',
  comparison: 'The comparison with main has not run.',
};

/** Writes the page anew, with what the other report put on it before. */
export function writePage(name: keyof typeof MISSING, part: Part): void {
  mkdirSync(PARTS, { recursive: true });
  writeFileSync(join(PARTS, `${name}.json`), JSON.stringify(part));
  const parts = (['page-check', 'comparison'] as const).map((each): Part => {
    const file = join(PARTS, `${each}.json`);
    if (!existsSync(file)) return { summary: MISSING[each], sections: [] };
    return JSON.parse(readFileSync(file, 'utf8')) as Part;
  });
  writeFileSync(PAGE, page(parts));
  console.log(`Report with pictures: ${PAGE}`);
}

export const escape = (text: string) =>
  text
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;');

export const listOf = (lines: string[]) =>
  `<ul>${lines.map((line) => `<li>${line}</li>`).join('')}</ul>`;

/** Rows of pictures. Each opens in full size by a link to itself, so that needs no script. */
export class Gallery {
  private shown = 0;
  private readonly total: number;

  constructor(total: number) {
    this.total = total;
  }

  row(kind: string, pictures: Shown[]): string {
    return `<div class="row ${escape(kind)}">${pictures.map((picture) => this.figure(picture)).join('')}</div>`;
  }

  private figure({ label, alt, image, contentType }: Shown): string {
    const n = ++this.shown;
    const link = (text: string, to: string) => `<a href="#${to}">${text}</a>`;
    const links = [
      n > 1 ? link('Previous', `picture-${n - 1}`) : '',
      n < this.total ? link('Next', `picture-${n + 1}`) : '',
      link('Close', `place-${n}`),
    ];
    return `<div class="place" id="place-${n}" tabindex="-1"><figure id="picture-${n}" tabindex="-1">
<figcaption><span class="full">${escape(alt)}</span><span class="small">${escape(label)}</span>
<nav class="full" aria-label="Pictures">${links.join('')}</nav></figcaption>
<a class="open" href="#picture-${n}"><img alt="${escape(alt)}" src="data:${contentType};base64,${image.toString('base64')}"></a>
</figure></div>`;
  }
}

/** The name in `package.json`, because one run may check several websites. */
function project(): string {
  if (!existsSync('package.json')) return '';
  const { name } = JSON.parse(readFileSync('package.json', 'utf8')) as { name?: string };
  return name ?? '';
}

function page(parts: Part[]): string {
  const title = ['UI checks', project()].filter(Boolean).map(escape).join(': ');
  const sections = parts.flatMap((part) => part.sections);
  const heading = ({ title, count }: Section) => `${escape(title)} (${count})`;
  const contents = sections.map(
    (section, i) => `<a href="#section-${i + 1}">${heading(section)}</a>`,
  );
  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width">
<title>${title}</title>
<style>${STYLE}</style>
</head>
<body>
<header>
<h1>${title}</h1>
${parts.map(({ summary }) => `<p>${escape(summary)}</p>`).join('\n')}
${contents.length ? `<nav aria-label="Contents">${listOf(contents)}</nav>` : ''}
</header>
<main>
${sections
  .map(
    (section, i) => `<section id="section-${i + 1}" tabindex="-1">
<h2>${heading(section)}</h2>
${section.hint ? `<p>${escape(section.hint)}</p>` : ''}
${section.html}
</section>`,
  )
  .join('\n')}
</main>
</body>
</html>
`;
}

const STYLE = `
:root { color-scheme: light dark; --line: light-dark(#c8ccd1, #4a5058); --paper: light-dark(#fff, #15181c); }
* { box-sizing: border-box; }
body { margin: 0 auto; max-width: 90rem; padding: 1rem; font: 1rem/1.5 system-ui, sans-serif; background: var(--paper); color: light-dark(#1b1f24, #e6e9ed); overflow-wrap: anywhere; }
h1 { font-size: 1.5rem; }
h2 { font-size: 1.25rem; margin-top: 2.5rem; padding-top: 1rem; border-top: 1px solid var(--line); }
h3 { font-size: 1rem; margin: 1.5rem 0 .5rem; }
p { max-width: 45rem; }
a { color: light-dark(#0b57c2, #8ab8ff); }
:focus-visible { outline: 3px solid light-dark(#0b57c2, #8ab8ff); outline-offset: 2px; }
[tabindex="-1"]:focus-visible { outline: none; }
nav a { display: inline-block; }
nav a, summary { padding: .625rem .25rem; }
header ul { padding: 0; list-style: none; }
figure { margin: 0; }
.row { display: grid; gap: 1rem; margin: .5rem 0 1rem; grid-template-columns: repeat(auto-fill, minmax(min(100%, 9rem), 1fr)); }
.row.desktop { grid-template-columns: repeat(auto-fill, minmax(min(100%, 20rem), 1fr)); }
.row.change { grid-template-columns: repeat(auto-fit, minmax(min(100%, 16rem), 1fr)); align-items: start; }
.full { display: none; }
.open { display: block; }
.open img { display: block; width: 100%; max-height: 20rem; object-fit: cover; object-position: top; border: 1px solid var(--line); }
.change .open img { width: auto; max-width: 100%; max-height: 30rem; object-fit: contain; }
figure:target { position: fixed; inset: 0; z-index: 1; overflow: auto; background: var(--paper); }
figure:target .small { display: none; }
figure:target .full { display: block; }
figure:target figcaption { position: sticky; inset: 0 0 auto; padding: .25rem 1rem; background: var(--paper); border-bottom: 1px solid var(--line); }
figure:target nav a { margin-inline-end: 1.5rem; }
figure:target .open { width: max-content; cursor: default; }
figure:target .open img { width: auto; max-width: none; max-height: none; border: 0; }
:root:has(figure:target) { overflow: hidden; }
`;
