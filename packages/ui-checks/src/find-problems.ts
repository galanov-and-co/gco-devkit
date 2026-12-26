import AxeBuilder from '@axe-core/playwright';
import type { Page } from '@playwright/test';

import { openScreen, STORY_ROOT, type Opening } from './open-screen.ts';

export interface Expectations {
  /** The smallest touch target, in px. */
  target: number;
  /** Fonts that visitors have, so the project doesn't ship them. */
  systemFonts?: string[] | undefined;
}

/** How long a page may still move after it has loaded. */
const SETTLE_MS = 500;

/** Reasons why axe can't tell the contrast that a person has to look at. The others mean covered, off-screen or too short. */
const LOOK_AT = ['bgImage', 'bgGradient', 'imgNode', 'equalRatio'];

/** Opens a screen and lists what is wrong with it, one line per problem. */
export async function findProblems(
  page: Page,
  opening: Opening,
  { target, systemFonts = [] }: Expectations,
): Promise<string[]> {
  const problems: string[] = [];
  page.on('pageerror', (error) => problems.push(`script error: ${error.message}`));
  page.on('response', (response) => {
    // A failed data request is a state the page has to show, so only files count.
    if (
      response.status() >= 400 &&
      !['document', 'fetch', 'xhr'].includes(response.request().resourceType())
    )
      problems.push(`missing file: ${response.status()} ${new URL(response.url()).pathname}`);
  });
  await page.addInitScript(watchLoading);
  try {
    await openScreen(page, opening);
  } catch (error) {
    return [`doesn't open: ${(error as Error).message}`, ...problems];
  }
  await page.waitForTimeout(SETTLE_MS);

  const root = opening.story ? STORY_ROOT : 'body';
  problems.push(
    ...(await page.evaluate(measure, { target, systemFonts, root })),
    ...(await checkAccessibility(page, opening.story)),
  );
  return problems;
}

async function checkAccessibility(page: Page, story: boolean): Promise<string[]> {
  // A button's visible text has to be part of its spoken label. axe compares word by word, which only works in English:
  // Thai has no spaces between words, and made-up text gets another suffix in each message.
  const english = (await page.locator('html').getAttribute('lang')) === 'en';
  const builder = new AxeBuilder({ page }).options({
    runOnly: ['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'best-practice'],
    rules: {
      'label-content-name-mismatch': { enabled: english },
      // A story is a part of a page, so it has no landmarks of its own.
      region: { enabled: !story },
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
      nodes.map((node) => `accessibility: ${id} at ${node.target.join(' ')}`),
    ),
    ...unclear
      .filter(({ reason }) => LOOK_AT.includes(reason))
      .map(({ node, reason }) => `contrast unclear: ${reason} at ${node.target.join(' ')}`),
  ];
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

  if (screen.scrollWidth > screen.clientWidth) {
    const widest = [...root.querySelectorAll('*')].filter(isSeen).find((element) => {
      const { left, right } = element.getBoundingClientRect();
      return left < -1 || right > screen.clientWidth + 1;
    });
    problems.push(
      `scrolls sideways: ${screen.scrollWidth - screen.clientWidth}px${widest ? ` ${name(widest)}` : ''}`,
    );
  }

  // Text cut off by the screen edge or by a box that hides what doesn't fit.
  const texts = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
  const range = document.createRange();
  const canvas = document.createElement('canvas').getContext('2d')!;
  for (let node = texts.nextNode(); node; node = texts.nextNode()) {
    const parent = node.parentElement!;
    if (!node.textContent!.trim() || !isSeen(parent)) continue;
    range.selectNodeContents(node);
    const text = range.getBoundingClientRect();
    if (text.width <= 1 || text.height <= 1) continue;
    let [left, right, top, bottom] = [0, screen.clientWidth, -Infinity, Infinity];
    let cutBy = 'the screen';
    for (let box: Element | null = parent; box && box !== screen; box = box.parentElement) {
      const { overflowX, overflowY, textOverflow } = getComputedStyle(box);
      const edge = box.getBoundingClientRect();
      const onlyReadAloud = edge.width <= 1 || edge.height <= 1;
      if (
        onlyReadAloud ||
        /auto|scroll/.test(overflowX + overflowY) ||
        textOverflow === 'ellipsis'
      ) {
        [left, right] = [-Infinity, Infinity];
        break;
      }
      if (/hidden|clip/.test(overflowX))
        [left, right, cutBy] = [Math.max(left, edge.left), Math.min(right, edge.right), name(box)];
      if (/hidden|clip/.test(overflowY))
        [top, bottom, cutBy] = [Math.max(top, edge.top), Math.min(bottom, edge.bottom), name(box)];
    }
    // The box the browser reports for a line has one height for every script; the letters themselves differ.
    const { fontStyle, fontWeight, fontSize, fontFamily } = getComputedStyle(parent);
    canvas.font = `${fontStyle} ${fontWeight} ${fontSize} ${fontFamily}`;
    const ink = canvas.measureText(node.textContent!);
    const above = ink.actualBoundingBoxAscent - ink.fontBoundingBoxAscent;
    const below = ink.actualBoundingBoxDescent - ink.fontBoundingBoxDescent;
    const over = Math.max(
      left - text.left,
      text.right - right,
      top - text.top + above,
      text.bottom + below - bottom,
    );
    if (over > 1) problems.push(`text cut off: ${over.toFixed(0)}px by ${cutBy}: ${name(parent)}`);
  }

  // A small element still passes when the area around it reacts too, through its label or a pseudo-element.
  const controls =
    'a[href],button,input:not([type=hidden]),select,textarea,summary,[role=button],[role=link],[role=menuitem],[role=tab],[role=switch],[role=checkbox]';
  for (const element of root.querySelectorAll<HTMLElement>(controls)) {
    if (!isSeen(element)) continue;
    const { width, height } = element.getBoundingClientRect();
    if (width <= 1 || height <= 1 || (width > target - 0.5 && height > target - 0.5)) continue;
    if (element.matches('a') && getComputedStyle(element).display === 'inline') continue; // a link inside a sentence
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
      problems.push(`small target: ${width.toFixed(0)}x${height.toFixed(0)} ${name(element)}`);
  }
  window.scrollTo(0, 0);

  // A font that is asked for by name but never shipped. The first element that asks for it names it.
  const generic =
    /^(system-ui|sans-serif|serif|monospace|ui-[a-z-]+|-apple-system|BlinkMacSystemFont|inherit)$/;
  const known = new Set([
    ...systemFonts,
    ...[...document.fonts].map((font) => font.family.replace(/["']/g, '')),
  ]);
  const wordless = 'input:is([type=checkbox], [type=radio], [type=range], [type=color])';
  for (const element of root.querySelectorAll('*')) {
    const field = element.matches('input, textarea, select') && !element.matches(wordless);
    const text = [...element.childNodes].some(
      (node) => node.nodeType === Node.TEXT_NODE && node.textContent!.trim(),
    );
    if (!field && !text) continue;
    const font = getComputedStyle(element).fontFamily.split(',')[0]!.trim().replace(/["']/g, '');
    if (generic.test(font) || known.has(font)) continue;
    known.add(font);
    problems.push(`font never shipped: ${font} ${name(element)}`);
  }
  return problems;
}
