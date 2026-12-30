import AxeBuilder from '@axe-core/playwright';
import type { Page, Request } from '@playwright/test';

import { findPaleInPicture } from './contrast.ts';
import { onListedScreen, openScreen, STORY_ROOT, type Opening } from './open-screen.ts';

export interface Expectations {
  /** The smallest touch target, in px. */
  target: number;
  /** Fonts that visitors have, so the project doesn't ship them. */
  systemFonts?: string[] | undefined;
}

/** How long a page may still move after it has loaded. */
const SETTLE_MS = 500;

/** A failed data request is a state the page has to show, so only files count. */
const NO_FILE = ['document', 'fetch', 'xhr', 'eventsource', 'websocket', 'ping'];

/** `vite preview` answers an address it doesn't know with a page and 200, which none of these can be. */
const NEVER_A_PAGE = ['image', 'font', 'stylesheet', 'script'];

/**
 * Reasons why axe can't tell the contrast that a measurement can: a picture or gradient lies behind the text, or
 * something else overlaps it. axe can take what lies behind a text for a cover, so the pixels decide what is covered.
 */
const MEASURABLE = [
  'bgImage',
  'bgGradient',
  'imgNode',
  'bgOverlap',
  'elmPartiallyObscured',
  'elmPartiallyObscuring',
];

/** The reasons that a person has to look at. The others mean off-screen or too short. */
const LOOK_AT = ['equalRatio'];

/** Opens a screen and lists what is wrong with it, one line per problem. */
export async function findProblems(
  page: Page,
  opening: Opening,
  { target, systemFonts = [] }: Expectations,
): Promise<string[]> {
  const problems: string[] = [];
  page.on('pageerror', (error) => problems.push(`script error: ${error.message}`));
  const missing = (request: Request, reason: string | number) => {
    const { origin, pathname } = new URL(request.url());
    const host = origin === new URL(opening.url).origin ? '' : origin;
    if (!NO_FILE.includes(request.resourceType()))
      problems.push(`missing file: ${reason} ${host}${pathname}`);
  };
  page.on('response', (response) => {
    const type = response.request().resourceType();
    const status = response.status();
    if (status >= 400) missing(response.request(), status);
    else if (
      status < 300 && // a redirect may come with a page, and the file follows
      NEVER_A_PAGE.includes(type) &&
      response.headers()['content-type']?.startsWith('text/html')
    )
      missing(response.request(), `a page instead of the ${type}`);
  });
  page.on('requestfailed', (request) => {
    const reason = request.failure()?.errorText ?? 'failed';
    // The page itself no longer wanted it.
    if (reason !== 'net::ERR_ABORTED') missing(request, reason);
  });
  await page.addInitScript(watchLoading);
  try {
    await openScreen(page, opening);
    const found = await onListedScreen(page, opening, async () => {
      await page.waitForTimeout(SETTLE_MS);
      await page.evaluate(endAnimations);
      const root = opening.story ? STORY_ROOT : 'body';
      return [
        ...(await page.evaluate(measure, { target, systemFonts, root })),
        ...(await checkAccessibility(page, opening.story)),
      ];
    });
    return [...problems, ...found];
  } catch (error) {
    return [`doesn't open: ${(error as Error).message}`, ...problems];
  }
}

/** What axe says about a text that is too pale. */
interface Contrast {
  contrastRatio: number;
  /** Such as `4.5:1`. */
  expectedContrastRatio: string;
}

async function checkAccessibility(page: Page, story: boolean): Promise<string[]> {
  // A button's visible text has to be part of its spoken label. axe compares word by word, which only works in English:
  // Thai has no spaces between words, and made-up text gets another suffix in each message.
  const english = (await page.locator('html').getAttribute('lang')) === 'en';
  const builder = new AxeBuilder({ page }).options({
    runOnly: ['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'best-practice'],
    rules: {
      'label-content-name-mismatch': { enabled: english },
    },
    // Else every text beside a decoration drawn with ::before counts as unclear. It misses text on a ::before background.
    checks: { 'color-contrast': { options: { ignorePseudo: true } } },
  } as Parameters<AxeBuilder['options']>[0]);
  const { violations, incomplete } = await (
    story ? builder.include(STORY_ROOT) : builder
  ).analyze();
  const unclear = incomplete
    .filter(({ id }) => id === 'color-contrast')
    .flatMap(({ nodes }) => nodes)
    .map((node) => ({
      node,
      reason: (node.any[0]?.data as { messageKey?: string } | undefined)?.messageKey ?? '',
    }));
  return [
    ...violations.flatMap(({ id, nodes }) =>
      nodes.map((node) => {
        const at = node.target.join(' ');
        if (id !== 'color-contrast') return `accessibility: ${id} at ${at}`;
        const { contrastRatio, expectedContrastRatio } = node.any[0]!.data as Contrast;
        return `accessibility: ${id} ${contrastRatio.toFixed(2)} at ${at}, needs ${parseFloat(expectedContrastRatio)}`;
      }),
    ),
    ...unclear
      .filter(({ reason }) => LOOK_AT.includes(reason))
      .map(({ node, reason }) => `contrast unclear: ${reason} at ${node.target.join(' ')}`),
    ...(await findPaleInPicture(
      page,
      unclear
        .filter(({ reason }) => MEASURABLE.includes(reason))
        .map(({ node }) => node.target.join(' ')),
    )),
  ];
}

/** Runs in the page: brings what fades or slides in to its end, as a visitor sees it from then on. An end can start the next one. */
async function endAnimations(): Promise<void> {
  for (let i = 0; i < 10; i++) {
    const running = document
      .getAnimations()
      .filter(
        ({ playState, playbackRate, timeline, effect }) =>
          playState === 'running' &&
          playbackRate !== 0 &&
          timeline instanceof DocumentTimeline &&
          effect?.getComputedTiming().endTime !== Infinity,
      );
    if (!running.length) return;
    for (const animation of running) animation.finish();
    await new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve)));
  }
}

interface LayoutShift extends PerformanceEntry {
  value: number;
  hadRecentInput: boolean;
  sources: { node: Node | null }[];
}

interface Watched {
  shifts: LayoutShift[];
  unmarkedLoads: string[];
}

/** Runs in the page before its own scripts: notes what moves, and data asked for while nothing is marked `aria-busy`. */
function watchLoading(): void {
  const watched: Watched = { shifts: [], unmarkedLoads: [] };
  Object.assign(window, { uiChecks: watched });
  new PerformanceObserver((list) => {
    watched.shifts.push(
      ...(list.getEntries() as LayoutShift[]).filter((shift) => !shift.hadRecentInput),
    );
  }).observe({ type: 'layout-shift', buffered: true });

  const original = window.fetch.bind(window);
  window.fetch = (...request: Parameters<typeof fetch>) => {
    const address = request[0] instanceof Request ? request[0].url : request[0];
    const look = () => {
      if (!document.querySelector('[aria-busy="true"]'))
        watched.unmarkedLoads.push(new URL(address, location.href).pathname);
    };
    if (document.readyState === 'loading') addEventListener('DOMContentLoaded', look);
    else setTimeout(look);
    return original(...request);
  };
}

/** Runs in the page: everything that needs only its layout. */
function measure({
  target,
  systemFonts,
  root: rootSelector,
}: {
  target: number;
  systemFonts: string[];
  root: string;
}): string[] {
  const problems: string[] = [];
  const root = document.querySelector(rootSelector)!;
  const screen = document.documentElement;
  const story = root !== document.body;
  const name = (element: Element) => {
    const text = (element.getAttribute('aria-label') ?? element.textContent ?? '')
      .trim()
      .replace(/\s+/g, ' ')
      .slice(0, 40);
    const className = element.getAttribute('class')?.trim().split(/\s+/)[0];
    return `<${element.tagName.toLowerCase()}${className ? `.${className}` : ''}> "${text}"`;
  };
  const isSeen = (element: Element) =>
    element.checkVisibility({ opacityProperty: true, visibilityProperty: true });

  const { shifts, unmarkedLoads } = (window as unknown as { uiChecks: Watched }).uiChecks;
  // Storybook loads its own list of stories.
  if (!story) problems.push(...unmarkedLoads.map((path) => `loads ${path} without aria-busy`));

  const moves = shifts
    .map(({ value, sources }) => ({
      value,
      what: sources
        .map(({ node }) => node)
        .find((node): node is Element => node instanceof Element && root.contains(node)),
    }))
    .filter(({ what }) => what || !story);
  const moved = moves.reduce((sum, { value }) => sum + value, 0);
  if (moved >= 0.01) {
    const what = moves.find((move) => move.what)?.what;
    problems.push(`moves while loading: ${moved.toFixed(4)}${what ? ` ${name(what)}` : ''}`);
  }

  // Unless <html> has its own, what <body> does with overflow counts for the whole screen instead.
  const { overflowX, overflowY } = getComputedStyle(screen);
  const bodyIsBox = overflowX !== 'visible' || overflowY !== 'visible';

  // In some layouts <main>, or a box around it, scrolls instead of the screen. Any other box may scroll sideways.
  const range = document.createRange();
  const scrollers: Element[] = [screen];
  for (let box = root.querySelector('main'); box && box !== screen; box = box.parentElement)
    if ((box !== document.body || bodyIsBox) && /auto|scroll/.test(getComputedStyle(box).overflowX))
      scrollers.push(box);
  for (const scroller of scrollers) {
    const over = scroller.scrollWidth - scroller.clientWidth;
    if (over <= 0) continue;
    const from = scroller === screen ? 0 : scroller.getBoundingClientRect().left;
    const isOutside = (part: Element | Range) => {
      const { left, right } = part.getBoundingClientRect();
      return left < from - 1 || right > from + scroller.clientWidth + 1;
    };
    const elements = [...(scroller === screen ? root : scroller).querySelectorAll('*')].filter(
      isSeen,
    );
    // A line that doesn't break runs out of its box, which itself is not too wide.
    const widest =
      elements.find(isOutside) ??
      elements.findLast((element) => {
        range.selectNodeContents(element);
        return isOutside(range);
      });
    problems.push(`scrolls sideways: ${over}px${widest ? ` ${name(widest)}` : ''}`);
  }

  // Text cut off by the screen edge or by a box that hides what doesn't fit.
  const texts = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
  const canvas = document.createElement('canvas').getContext('2d')!;
  const hides = (overflow: string) => /hidden|clip/.test(overflow);
  for (let node = texts.nextNode(); node; node = texts.nextNode()) {
    const parent = node.parentElement!;
    if (!node.textContent!.trim() || !isSeen(parent)) continue;
    range.selectNodeContents(node);
    const { width, height, left, right, top, bottom } = range.getBoundingClientRect();
    if (width <= 1 || height <= 1) continue;
    // The box the browser reports for a line has one height for every script; the letters themselves differ.
    const { fontStyle, fontWeight, fontSize, fontFamily } = getComputedStyle(parent);
    canvas.font = `${fontStyle} ${fontWeight} ${fontSize} ${fontFamily}`;
    const ink = canvas.measureText(node.textContent!);
    const above = ink.actualBoundingBoxAscent - ink.fontBoundingBoxAscent;
    const below = ink.actualBoundingBoxDescent - ink.fontBoundingBoxDescent;
    const x = { from: left, to: right, over: 0, by: '', scrolls: false };
    const y = { from: top - above, to: bottom + below, over: 0, by: '', scrolls: false };
    const cut = (axis: typeof x, [from, to]: [number, number], by: string) => {
      const over = Math.max(from - axis.from, axis.to - to);
      if (!axis.scrolls && over > axis.over) Object.assign(axis, { over, by });
    };
    let onlyReadAloud = false;
    for (let box: Element | null = parent; box && box !== screen; box = box.parentElement) {
      if (box === document.body && !bodyIsBox) break;
      const style = getComputedStyle(box);
      const edge = box.getBoundingClientRect();
      if (
        (edge.width <= 1 || edge.height <= 1) &&
        (hides(style.overflowX) || hides(style.overflowY))
      ) {
        onlyReadAloud = true;
        break;
      }
      // Text that ends in "…" says that it is cut, so only what is left of it counts further out.
      if (hides(style.overflowX) && style.textOverflow === 'ellipsis')
        [x.from, x.to] = [Math.max(x.from, edge.left), Math.min(x.to, edge.right)];
      if (hides(style.overflowY) && style.webkitLineClamp !== 'none')
        [y.from, y.to] = [Math.max(y.from, edge.top), Math.min(y.to, edge.bottom)];
      if (hides(style.overflowX)) cut(x, [edge.left, edge.right], name(box));
      if (hides(style.overflowY)) cut(y, [edge.top, edge.bottom], name(box));
      // A visitor can scroll to what lies outside, so nothing further out cuts it off.
      x.scrolls ||= /auto|scroll/.test(style.overflowX);
      y.scrolls ||= /auto|scroll/.test(style.overflowY);
    }
    if (onlyReadAloud) continue;
    cut(x, [0, screen.clientWidth], 'the screen');
    const { over, by } = x.over > y.over ? x : y;
    const text = name(parent) === by ? '' : `: ${name(parent)}`;
    if (over > 1) problems.push(`text cut off: ${over.toFixed(0)}px by ${by}${text}`);
  }

  // A small element still passes when the area around it reacts too, through its label or a pseudo-element.
  const controls =
    'a[href],button,input:not([type=hidden]),select,textarea,summary,[role=button],[role=link],[role=menuitem],[role=tab],[role=switch],[role=checkbox]';
  const blockOf = (element: Element): Element =>
    ['inline', 'contents'].includes(getComputedStyle(element).display) && element.parentElement
      ? blockOf(element.parentElement)
      : element;
  /** A story shows a link without its sentence, so only its looks tell that it belongs in one. */
  const looksLikeText = (link: Element) => {
    const parts = [link, ...link.querySelectorAll('*')];
    const hasWords = parts.some((part) => {
      const { width, height } = part.getBoundingClientRect();
      const own = [...part.childNodes].filter(({ nodeType }) => nodeType === Node.TEXT_NODE);
      return width > 1 && height > 1 && own.some((text) => /[\p{L}\p{N}]/u.test(text.textContent!));
    });
    return (
      hasWords &&
      parts.every((part) => {
        const style = getComputedStyle(part);
        const edges = ['top', 'right', 'bottom', 'left'].flatMap((side) => [
          style.getPropertyValue(`padding-${side}`),
          style.getPropertyValue(`border-${side}-width`),
        ]);
        return (
          style.backgroundColor === 'rgba(0, 0, 0, 0)' &&
          style.backgroundImage === 'none' &&
          edges.every((edge) => parseFloat(edge) === 0)
        );
      })
    );
  };
  /** Words around the link in the same block. Other links and signs between them don't make a sentence. */
  const isInSentence = (link: Element) => {
    if (!link.matches('a') || getComputedStyle(link).display !== 'inline') return false;
    if (story && looksLikeText(link)) return true;
    const block = blockOf(link);
    const words = document.createTreeWalker(block, NodeFilter.SHOW_TEXT);
    for (let node = words.nextNode(); node; node = words.nextNode()) {
      const parent = node.parentElement!;
      if (
        /[\p{L}\p{N}]/u.test(node.textContent!) &&
        !parent.closest(controls) &&
        isSeen(parent) &&
        blockOf(parent) === block
      )
        return true;
    }
    return false;
  };
  for (const element of root.querySelectorAll<HTMLElement>(controls)) {
    if (!isSeen(element) || element.closest('[inert]')) continue;
    const { width, height } = element.getBoundingClientRect();
    if (width <= 1 || height <= 1 || (width > target - 0.5 && height > target - 0.5)) continue;
    if (isInSentence(element)) continue;
    element.scrollIntoView({ block: 'center', inline: 'center', behavior: 'instant' });
    const at = element.getBoundingClientRect();
    const [x, y, reach] = [at.left + at.width / 2, at.top + at.height / 2, target / 2 - 1];
    const reacts = ([dx, dy]: [number, number]) => {
      const hit = document.elementFromPoint(x + dx, y + dy);
      return !!hit && (element.contains(hit) || hit.closest('label')?.control === element);
    };
    const edges: [number, number][] = [
      [-reach, 0],
      [reach, 0],
      [0, -reach],
      [0, reach],
    ];
    if (!edges.every(reacts))
      problems.push(
        `small target: ${width.toFixed(0)}x${height.toFixed(0)} ${name(element)}, needs ${target}x${target}`,
      );
  }
  window.scrollTo(0, 0);

  // A font that is asked for by name but never shipped. The first element that asks for it names it. CSS ignores the
  // case of a font's name.
  const generic =
    /^(system-ui|sans-serif|serif|monospace|ui-[a-z-]+|-apple-system|BlinkMacSystemFont|inherit)$/;
  const known = new Set([
    ...systemFonts.map((font) => font.toLowerCase()),
    ...[...document.fonts].map((font) => font.family.replace(/["']/g, '').toLowerCase()),
  ]);
  const wordless = 'input:is([type=checkbox], [type=radio], [type=range], [type=color])';
  for (const element of root.querySelectorAll('*')) {
    const field = element.matches('input, textarea, select') && !element.matches(wordless);
    const text = [...element.childNodes].some(
      (node) => node.nodeType === Node.TEXT_NODE && node.textContent!.trim(),
    );
    if (!field && !text) continue;
    const font = getComputedStyle(element).fontFamily.split(',')[0]!.trim().replace(/["']/g, '');
    if (generic.test(font) || known.has(font.toLowerCase())) continue;
    known.add(font.toLowerCase());
    problems.push(`font never shipped: ${font} ${name(element)}`);
  }
  return problems;
}
