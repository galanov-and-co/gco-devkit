import type { SamplePage } from './texts.ts';

export interface PlantedPage extends SamplePage {
  /** The problem the page check has to report, with its element. */
  finds: RegExp;
}

const late = (script: string) => `<script>setTimeout(()=>{${script}},150)</script>`;

/** Runs a script only at the listed address, because the sample pages answer every address with the same page. */
const moveTo = (script: string) => `if(location.pathname==="/"){${script}}`;
const MOVED = /^doesn't open: \/ ends on \/page\.2$/;

/** A picture that is black at the top and white at the bottom. */
const HALF_WHITE =
  '.x{block-size:400px;background-image:linear-gradient(#000 50%,#fff 50%);display:flex;align-items:end}';

/** Grey on a white picture, a contrast of 3.54: enough for large text only. */
const GREY_ON_PICTURE = '.x{background-image:linear-gradient(#fff,#fff)} .x p{color:#888}';

/** A black sky with a white star, one pixel, every few letters. */
const STARS =
  ".x{background:#000 url(\"data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' width='40' height='10'%3E%3Crect width='1' height='1' fill='white'/%3E%3C/svg%3E\")} .x p{color:#fff}";

/**
 * A text on a picture, and an open popover of the given paper over it whose own letters lie in the same place. axe takes
 * the text for uncovered: it doesn't know that a popover lies above everything else.
 */
const underPopover = (text: string, picture: string, paper: string): SamplePage => ({
  css: `.x,.y{position:fixed;inset:auto 0 0;inline-size:auto;margin:0;padding:0;border:0} .x p,.y p{margin:0} .x{color:${text};background-image:linear-gradient(${picture},${picture})} .y{color:#000;background:linear-gradient(${paper},${paper})}`,
  main: '<div class="y" popover="manual"><p>{sentence}</p></div><div class="x"><p>{sentence}</p></div>',
  after: '<script>document.querySelector(".y").showPopover()</script>',
});

/** Texts of the given colour on white, whose contrast axe can't tell for the reason that names them. */
const overlapped = (colour: string) => ({
  // axe takes a picture behind the text for one that covers it.
  bgOverlap: {
    css: `.x{position:relative;isolation:isolate;color:${colour}} .y{position:absolute;inset:0;z-index:-1;background:linear-gradient(#fff,#fff)}`,
    main: '<div class="x"><div class="y"></div><p>{sentence}</p></div>',
  },
  elmPartiallyObscured: {
    css: `.x{inline-size:max-content;background:#fff} .x p{margin:0;margin-inline-end:-16px;color:${colour}}`,
    main: '<div class="x"><p>{name}</p></div>',
  },
  elmPartiallyObscuring: {
    css: `.x{position:relative;inline-size:12ch;background:#fff} .y{position:absolute;inset:24px 0 auto;block-size:24px;background:#fff} .x p{position:relative;margin:0;color:${colour}}`,
    main: '<div class="x"><div class="y"></div><p>{sentence}</p></div>',
  },
});

/** A dialog with the given styles over a page, and a grey text on a picture: in the dialog or in the page. */
const besideDialog = (style: string, page: string, inside: string): SamplePage => ({
  css: `${GREY_ON_PICTURE} .y{position:fixed;inset:0;background:#fff;${style}}`,
  main: `${page}<div class="y" role="dialog" aria-modal="true" aria-label="{name}">${inside}<button type="button">{save}</button></div>`,
});
/** A popover with the given backdrop over a page, and a grey text on a picture: in the popover or in the page. */
const besidePopover = (backdrop: string, page: string, inside: string): SamplePage => ({
  css: `${GREY_ON_PICTURE} .y{inset:auto 0 0 auto;margin:0;border:0} .y::backdrop{background:${backdrop}}`,
  main: `${page}<div class="y" popover="manual">${inside}<p>{name}</p></div>`,
  after: '<script>document.querySelector(".y").showPopover()</script>',
});
const ON_PICTURE = '<div class="x"><p>{sentence}</p></div>';

const PALE = overlapped('#999');
const READABLE = overlapped('#111');

/** One mistake per page. */
export const PLANTED: Record<string, PlantedPage> = {
  'moved by a script while it loads': {
    finds: /^doesn't open: \/ ends on \/page\.2\?from=here$/,
    head: `<script>${moveTo('location.replace("/page.2?from=here")')}</script>`,
  },
  'moved by a script a little later': {
    finds: MOVED,
    after: late(moveTo('location.assign("/page.2")')),
  },
  'moved by a script without loading a page': {
    finds: MOVED,
    after: late(moveTo('history.pushState(null,"","/page.2")')),
  },
  'moved by its head': {
    finds: MOVED,
    after: `<script>${moveTo('document.head.insertAdjacentHTML("beforeend",\'<meta http-equiv="refresh" content="0;url=/page.2">\')')}</script>`,
  },
  // The check ends the animation itself, once the page is open.
  'moved when an animation ends': {
    finds: MOVED,
    after: `<script>${moveTo('document.body.animate([],60000).onfinish=()=>location.assign("/page.2")')}</script>`,
  },
  'missing file': {
    finds: /^missing file: 404 \/gone\.css/,
    head: '<link rel="stylesheet" href="/gone.css">',
  },
  'pale on the small phone': {
    finds: /^accessibility: color-contrast \d\.\d\d at .*\.x, needs 4\.5$/,
    css: '@media (max-width:340px){.x{color:#bbb}}',
    main: '<p class="x">{name}</p>',
  },
  'pale in the second theme': {
    finds: /^accessibility: color-contrast \d\.\d\d at .*\.x, needs 4\.5$/,
    css: '@media (prefers-color-scheme:dark){.x{color:#444}}',
    main: '<p class="x">{name}</p>',
  },
  'text too pale for the picture behind it': {
    finds: /^contrast 1\.\d\d at div > p, needs 4\.5$/,
    css: `${HALF_WHITE} .x p{color:#fff}`,
    main: '<div class="x"><p>{sentence}</p></div>',
  },
  'small text that only large text could be': {
    finds: /^contrast 3\.54 at div > p, needs 4\.5$/,
    css: GREY_ON_PICTURE,
    main: '<div class="x"><p>{sentence}</p></div>',
  },
  'text that shows through a half-transparent popover': {
    finds: /^contrast 2\.\d\d at .*\.x > p, needs 4\.5$/,
    ...underPopover('#000', '#fff', '#ffffffb3'),
  },
  'pale text in front of a picture that axe takes for a cover': {
    finds: /^contrast 2\.8\d at .*, needs 4\.5$/,
    ...PALE.bgOverlap,
  },
  'pale text that sticks out of its box': {
    finds: /^contrast 2\.8\d at .*, needs 4\.5$/,
    ...PALE.elmPartiallyObscured,
  },
  'pale text with a box behind one of its lines': {
    finds: /^contrast 2\.8\d at .*, needs 4\.5$/,
    ...PALE.elmPartiallyObscuring,
  },
  'pale text in an open dialog': {
    finds: /^contrast 3\.54 at .*, needs 4\.5$/,
    ...besideDialog('', '', ON_PICTURE),
  },
  'pale text beside a closed dialog': {
    finds: /^contrast 3\.54 at .*, needs 4\.5$/,
    ...besideDialog('visibility:hidden', ON_PICTURE, ''),
  },
  'pale text beside an open popover without a backdrop': {
    finds: /^contrast 3\.54 at .*, needs 4\.5$/,
    ...besidePopover('transparent', ON_PICTURE, ''),
  },
  'pale text beside a closed popover': {
    finds: /^contrast 3\.54 at .*, needs 4\.5$/,
    ...besidePopover('#000000b3', ON_PICTURE, ''),
    after: '',
  },
  'pale text in an open popover': {
    finds: /^contrast 3\.54 at .*, needs 4\.5$/,
    ...besidePopover('#000000b3', '', ON_PICTURE),
  },
  'text as pale as its background': {
    finds: /^contrast unclear: equalRatio at /,
    css: '.x{color:#fff;background:#fff}',
    main: '<p class="x">{sentence}</p>',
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
    finds: /^text cut off: \d+px by <div\.x> "[^"]*"$/,
    css: '.x{inline-size:12ch;overflow:hidden;white-space:nowrap}',
    main: '<div class="x">{sentence}</div>',
  },
  'label cut off sideways only': {
    finds: /^text cut off: \d+px by <div\.x>/,
    css: '.x{inline-size:12ch;overflow-x:hidden;white-space:nowrap}',
    main: '<div class="x">{sentence}</div>',
  },
  'label cut off inside a scroller': {
    finds: /^text cut off: \d+px by <div\.x>/,
    css: '.y{overflow:auto} .x{inline-size:12ch;overflow:hidden;white-space:nowrap}',
    main: '<div class="y"><div class="x">{sentence}</div></div>',
  },
  'text cut off in height only': {
    finds: /^text cut off: \d+px by <div\.x>/,
    css: '.x{inline-size:12ch;block-size:24px;overflow-y:hidden}',
    main: '<div class="x">{sentence}</div>',
  },
  'text cut off by a page that hides it': {
    finds: /^text cut off: \d+px by .*: <p\.x>/,
    css: 'html,body{overflow-x:hidden} .x{white-space:nowrap;font-size:32px}',
    main: '<p class="x">{sentence}</p>',
  },
  'file that never answers': {
    finds: /^missing file: net::ERR_CONNECTION_REFUSED \/unreachable\.png/,
    main: '<img src="/unreachable.png" alt="">',
  },
  'missing picture answered with a page': {
    finds: /^missing file: a page instead of the image \/page\.png/,
    main: '<img src="/page.png" alt="">',
  },
  'missing font answered with a page': {
    finds: /^missing file: a page instead of the font \/page\.woff2/,
    css: '@font-face{font-family:Gone;src:url(/page.woff2)} .x{font-family:Gone}',
    main: '<p class="x">{name}</p>',
  },
  'too wide for a main part that scrolls': {
    finds: /^scrolls sideways: \d+px <p\.x>/,
    css: 'main{block-size:300px;overflow-y:auto} .x{white-space:nowrap;font-size:32px}',
    main: '<p class="x">{sentence}</p>',
  },
  'pale once its animation ends': {
    finds: /^accessibility: color-contrast \d\.\d\d at .*\.x, needs 4\.5$/,
    css: '@keyframes f{to{opacity:.2}} .x{animation:f .3s 60s forwards}',
    main: '<p class="x">{name}</p>',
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
    finds: /^small target: 28x28 <button\.x> "[^"]*", needs 44x44$/,
    css: '.x{min-block-size:28px;min-inline-size:28px;inline-size:28px;padding:0}',
    main: '<button type="button" class="x" aria-label="{save}">x</button>',
  },
  'tiny button on the laptop': {
    finds: /^small target: 18x\d+ <button\.x>/,
    css: '@media (min-width:1024px){.x{min-block-size:18px;min-inline-size:18px;inline-size:18px;padding:0}}',
    main: '<button type="button" class="x" aria-label="{save}">x</button>',
  },
  'link alone in a list item': {
    finds: /^small target: \d+x\d+ <a>/,
    main: '<ul><li><a href="/">{save}</a></li></ul>',
  },
  'links beside each other': {
    finds: /^small target: \d+x\d+ <a>/,
    main: '<p><a href="/">{save}</a> · <a href="/">{name}</a></p>',
  },
  'narrow with a short word': {
    finds: /^small target: \d\dx44 <button\.x>/,
    css: '.x{min-inline-size:0;padding-inline:0}',
    main: '<button type="button" class="x">{back}</button>',
  },
};

/** What looks like a mistake and is none. */
export const GOOD: Record<string, SamplePage> = {
  'a query and a hash that the page sets itself': {
    after: late('history.replaceState(null,"","/?step=2#limit")'),
  },
  'text on the dark part of a picture': {
    css: `${HALF_WHITE} .x{align-items:start} .x p{color:#fff}`,
    main: '<div class="x"><p>{sentence}</p></div>',
  },
  'large text on a picture': {
    css: `${GREY_ON_PICTURE} .x p{font-size:24px}`,
    main: '<div class="x"><p>{name}</p></div>',
  },
  'text under a popover with a text of its own': underPopover('#fff', '#000', '#fff'),
  'text in front of a picture that axe takes for a cover': READABLE.bgOverlap,
  'text that sticks out of its box': READABLE.elmPartiallyObscured,
  'text with a box behind one of its lines': READABLE.elmPartiallyObscuring,
  'text half under a dark bar that sticks to the top': {
    css: '.y{position:sticky;inset-block-start:0;z-index:1;block-size:14px;margin-block-end:-14px;background:#222} .x{margin:0}',
    main: '<div class="y"></div><p class="x">{sentence}</p>',
  },
  'text on a picture behind an open dialog': {
    css: '.x{color:#fff;background-image:linear-gradient(#000,#000)} .y{position:fixed;inset:0;background:#000000b3}',
    main: '<div class="x"><p>{sentence}</p></div><div class="y" role="dialog" aria-modal="true" aria-label="{name}"><button type="button">{save}</button></div>',
  },
  'text on a picture behind the backdrop of a popover': besidePopover('#000000b3', ON_PICTURE, ''),
  'text over a few bright pixels': {
    css: STARS,
    main: '<div class="x"><p>{sentence}</p></div>',
  },
  'font named in lower case': {
    css: '@font-face{font-family:Plex;src:local(Arial)} .x{font-family:plex,system-ui}',
    main: '<p class="x">{name}</p>',
  },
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
  'small button in a picture of a page': {
    css: '.x button{min-block-size:28px;min-inline-size:28px;inline-size:28px;padding:0}',
    main: '<div class="x" aria-hidden="true" inert><button type="button" aria-label="{save}">x</button></div>',
  },
  'text that says it is cut': {
    css: '.x{inline-size:12ch;overflow:hidden;white-space:nowrap;text-overflow:ellipsis}',
    main: '<p class="x">{sentence}</p>',
  },
  'text shortened after two lines': {
    css: '.x{inline-size:8ch;display:-webkit-box;-webkit-line-clamp:2;-webkit-box-orient:vertical;overflow:hidden}',
    main: '<p class="x">{sentence}</p>',
  },
  'text in a box that scrolls': {
    css: '.x{overflow-x:auto;white-space:nowrap}',
    main: '<p class="x" tabindex="0">{sentence} {sentence}</p>',
  },
  'text in a box that scrolls, in a main part that scrolls': {
    css: 'main{block-size:300px;overflow-y:auto} .x{overflow-x:auto;white-space:nowrap}',
    main: '<p class="x" tabindex="0">{sentence} {sentence}</p>',
  },
  'link inside a sentence': {
    main: '<p>{sentence} <a href="/">{save}</a></p>',
  },
  'text that fades in late, beside something that never stands still': {
    css: '@keyframes f{from{opacity:.1}} .x{animation:f .6s 1.2s both} @keyframes s{to{rotate:1turn}} .y{animation:s 1s infinite linear;inline-size:20px;block-size:20px}',
    main: '<p class="x">{sentence}</p><div class="y"></div>',
  },
  'data that never answers, and a picture nobody waits for': {
    main: '<section aria-busy="true"></section>',
    after:
      '<script>const i=new Image();i.src="/hanging.png";setTimeout(()=>{i.src="";fetch("/unreachable").catch(()=>document.querySelector("section").removeAttribute("aria-busy"))},100)</script>',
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
