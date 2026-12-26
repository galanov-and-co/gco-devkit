import type { SamplePage } from './texts.ts';

export interface PlantedPage extends SamplePage {
  /** The problem the page check has to report, with its element. */
  finds: RegExp;
}

const late = (script: string) => `<script>setTimeout(()=>{${script}},150)</script>`;

/** One mistake per page. */
export const PLANTED: Record<string, PlantedPage> = {
  'missing file': {
    finds: /^missing file: 404 \/gone\.css/,
    head: '<link rel="stylesheet" href="/gone.css">',
  },
  'pale on the small phone': {
    finds: /^accessibility: color-contrast at .*\.x/,
    css: '@media (max-width:340px){.x{color:#bbb}}',
    main: '<p class="x">{name}</p>',
  },
  'pale in the second theme': {
    finds: /^accessibility: color-contrast at .*\.x/,
    css: '@media (prefers-color-scheme:dark){.x{color:#444}}',
    main: '<p class="x">{name}</p>',
  },
  'text over a picture': {
    finds: /^contrast unclear: bgGradient at div > p/,
    css: '.x{background-image:linear-gradient(#fff,#000)} .x p{color:#fff}',
    main: '<div class="x"><p>{sentence}</p></div>',
  },
  'font never shipped': {
    finds: /^font never shipped: IBM Plex Sans <p\.x>/,
    css: '.x{font-family:"IBM Plex Sans",system-ui}',
    main: '<p class="x">{name}</p>',
  },
  'outside a landmark': {
    finds: /^accessibility: region at .*\.x/,
    after: '<p class="x">{sentence}</p>',
  },
  'long word': {
    finds: /^(scrolls sideways|text cut off).*<(p\.x|b|span)>/,
    css: '.x{display:flex;gap:16px} .x b{overflow-wrap:normal;font-size:32px}',
    main: '<p class="x"><b>{longWord}</b><span>{save}</span></p>',
  },
  'too wide': {
    finds: /^scrolls sideways: \d+px <div\.x>/,
    css: '.x{display:flex;gap:16px;inline-size:340px}',
    main: '<div class="x"><span>{name}</span><span>{name}</span></div>',
  },
  'off-screen in right-to-left': {
    finds: /^text cut off: \d+px by the screen: <div\.x>/,
    css: '[dir=rtl] .x{position:relative;left:40vw}',
    main: '<div class="x">{sentence}</div>',
  },
  'crowded on the tablet': {
    finds: /^scrolls sideways: \d+px <div\.x>/,
    css: '@media (min-width:700px) and (max-width:1000px){.x{display:flex;inline-size:900px}}',
    main: '<div class="x">{sentence}</div>',
  },
  'label cut off by its box': {
    finds: /^text cut off: \d+px by <div\.x>/,
    css: '.x{inline-size:12ch;overflow:hidden;white-space:nowrap}',
    main: '<div class="x">{sentence}</div>',
  },
  'script error': {
    finds: /^script error: undefinedThing/,
    after: '<script>undefinedThing()</script>',
  },
  'late banner': {
    finds: /^moves while loading: [\d.]+ </,
    after: late(
      'const b=document.createElement("div");b.style.blockSize="120px";b.textContent="{sentence}";document.querySelector("main").prepend(b)',
    ),
  },
  'data without aria-busy': {
    finds: /^loads \/data without aria-busy/,
    after: late('fetch("/data")'),
  },
  // Only seen by a check that waits: the page is quiet for two seconds before it draws its data.
  'mistake in data that comes late': {
    finds: /^small target: 28x28 <button\.x>/,
    css: '.x{min-block-size:28px;min-inline-size:28px;inline-size:28px;padding:0}',
    main: '<section aria-busy="true"></section>',
    after:
      '<script>setTimeout(()=>{const s=document.querySelector("section");s.innerHTML=\'<button type="button" class="x" aria-label="{save}">x</button>\';s.removeAttribute("aria-busy")},2000)</script>',
  },
  'small button': {
    finds: /^small target: 28x28 <button\.x>/,
    css: '.x{min-block-size:28px;min-inline-size:28px;inline-size:28px;padding:0}',
    main: '<button type="button" class="x" aria-label="{save}">x</button>',
  },
  'tiny button on the laptop': {
    finds: /^small target: 18x\d+ <button\.x>/,
    css: '@media (min-width:1024px){.x{min-block-size:18px;min-inline-size:18px;inline-size:18px;padding:0}}',
    main: '<button type="button" class="x" aria-label="{save}">x</button>',
  },
  'narrow with a short word': {
    finds: /^small target: \d\dx44 <button\.x>/,
    css: '.x{min-inline-size:0;padding-inline:0}',
    main: '<button type="button" class="x">{back}</button>',
  },
};

/** What looks like a mistake and is none. */
export const GOOD: Record<string, SamplePage> = {
  'data with aria-busy': {
    main: '<section aria-busy="true"><p>{sentence}</p></section>',
    after: late(
      'fetch("/data").then(()=>document.querySelector("section").removeAttribute("aria-busy"))',
    ),
  },
  'small box whose label reacts too': {
    css: 'label{display:flex;align-items:center;justify-content:center;inline-size:48px;block-size:48px}',
    main: '<label><input type="checkbox" aria-label="{save}"></label>',
  },
  'text that says it is cut': {
    css: '.x{inline-size:12ch;overflow:hidden;white-space:nowrap;text-overflow:ellipsis}',
    main: '<p class="x">{sentence}</p>',
  },
  'text only read aloud': {
    css: '.x{position:absolute;inline-size:1px;block-size:1px;overflow:hidden;white-space:nowrap}',
    main: '<p class="x">{sentence}</p>',
  },
};

/** Letters taller than the line: Latin fits, Burmese doesn't. */
export const TALL: SamplePage = {
  css: '.x{block-size:20px;overflow:hidden;line-height:20px;font-size:16px}',
  main: '<div class="x">{name}</div>',
};
