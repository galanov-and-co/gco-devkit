import type { Page } from '@playwright/test';
import { PNG } from 'pngjs';

import { takePicture } from './screenshot.ts';

interface Box {
  x: number;
  y: number;
  width: number;
  height: number;
}

/** A picture of a part of the page. */
interface Part extends Box {
  data: Buffer;
}

type Colour = [red: number, green: number, blue: number];

interface Text {
  selector: string;
  colour: Colour;
  /** Of the colour alone, from 0 to 1. The pictures show how much the boxes around and above it leave. */
  alpha: number;
  /** The contrast it needs: large text gets by with less (WCAG 2.2, 1.4.3). */
  needs: number;
  /** Its lines, in px from the start of the page. */
  lines: Box[];
}

/**
 * The share of a text's letters that may have less contrast than it needs. The very worst pixel says little: one star
 * of a painted sky behind a word makes no letter hard to read.
 */
const STRAY = 0.01;

/** Black and white letters that differ by less, of 255, aren't there: Chromium can draw a texture slightly differently. */
const NO_LETTER = 8;

/**
 * Measures the texts whose contrast axe can't tell in a picture of the page, and lists the ones that are too pale. It
 * paints the letters of the whole page anew, so call it last.
 */
export async function findPaleInPicture(page: Page, selectors: string[]): Promise<string[]> {
  if (!selectors.length) return [];
  const located = await page.evaluate(locate, selectors);
  // The letters are filled with a picture, or sit in a part of the page that this can't reach.
  const problems = located
    .filter(({ alpha }) => !alpha)
    .map(({ selector }) => `contrast unclear at ${selector}`);
  const texts = located.filter(({ alpha }) => alpha);
  // Taking a picture of a whole long page is slow.
  const clip = await page.evaluate(
    within,
    texts.flatMap(({ lines }) => lines),
  );
  if (!clip) return problems;
  const sheet = await page.evaluateHandle(() => {
    const added = new CSSStyleSheet();
    document.adoptedStyleSheets.push(added);
    return added;
  });
  const photograph = async (painted: Text[], letters: string) => {
    const those = painted.map(({ selector }) => selector).join();
    await sheet.evaluate(
      (added, css) => added.replaceSync(css),
      `* { -webkit-text-fill-color: transparent !important; text-decoration-color: transparent !important }
      :is(${those}) { -webkit-text-fill-color: ${letters} !important }`,
    );
    const { data } = PNG.sync.read(await takePicture(page, clip));
    return { ...clip, data };
  };
  const behind = await photograph([], 'transparent');

  for (const layer of layersOf(texts)) {
    // The letters are where black and white ones differ. Comparing with the page as it is would miss the ones nobody sees.
    const black = await photograph(layer, '#000');
    const white = await photograph(layer, '#fff');
    problems.push(...layer.flatMap((text) => judge(text, { behind, black, white })));
  }
  return problems;
}

/** Texts that lie over each other, as in an open menu, go in different layers: else one counts the letters of another. */
function layersOf(texts: Text[]): Text[][] {
  const layers: Text[][] = [];
  for (const text of texts) {
    const free = layers.find((layer) => !layer.some((other) => overlap(text, other)));
    if (free) free.push(text);
    else layers.push([text]);
  }
  return layers;
}

const overlap = (one: Text, other: Text) =>
  one.lines.some((a) =>
    other.lines.some(
      (b) =>
        a.x < b.x + b.width && b.x < a.x + a.width && a.y < b.y + b.height && b.y < a.y + a.height,
    ),
  );

export function judge(
  { selector, colour, alpha, needs, lines }: Text,
  { behind, black, white }: Record<'behind' | 'black' | 'white', Part>,
): string[] {
  const pixels = lines.flatMap((line) => pixelsIn(line, behind));
  // How strong the letter is in red, green and blue. On Linux its edges are coloured: each part has its own strength.
  const inks = pixels.map((i) => [0, 1, 2].map((c) => white.data[i + c]! - black.data[i + c]!));
  const most = inks.flat().reduce((a, b) => Math.max(a, b), 0);
  // The faint edges of a letter don't count.
  const weakest = inks.map((ink) => Math.min(...ink));
  const enough = Math.max(NO_LETTER, weakest.reduce((a, b) => Math.max(a, b), 0) / 2);
  const contrasts = pixels
    .flatMap((i, n) => {
      if (weakest[n]! <= enough) return [];
      const back = [...behind.data.subarray(i, i + 3)] as Colour;
      const letter = back.map((part, c) => {
        // What a letter in its own colour adds, between what a black and a white one do, as if it filled the pixel.
        const dark = black.data[i + c]! - part;
        const added = ((dark + (inks[n]![c]! * colour[c]!) / 255) * most) / inks[n]![c]!;
        return Math.min(255, Math.max(0, part + added * alpha));
      }) as Colour;
      const [low, high] = [luminance(letter), luminance(back)].sort((x, y) => x - y);
      return [(high! + 0.05) / (low! + 0.05)];
    })
    .sort((x, y) => x - y);
  // Without letters something covers the text, so nobody reads it.
  const contrast = contrasts[Math.floor(contrasts.length * STRAY)] ?? Infinity;
  return contrast < needs
    ? [`contrast ${(Math.floor(contrast * 100) / 100).toFixed(2)} at ${selector}, needs ${needs}`]
    : [];
}

/** Where the pixels of a line start in the picture's data. */
function pixelsIn({ x, y, width, height }: Box, part: Part): number[] {
  const starts: number[] = [];
  const [right, bottom] = [part.x + part.width, part.y + part.height];
  for (let row = Math.max(part.y, Math.floor(y)); row < Math.min(bottom, y + height); row++)
    for (
      let column = Math.max(part.x, Math.floor(x));
      column < Math.min(right, x + width);
      column++
    )
      starts.push(((row - part.y) * part.width + column - part.x) * 4);
  return starts;
}

/** The relative luminance of WCAG. */
function luminance(colour: Colour): number {
  const [red, green, blue] = colour.map((part) => {
    const value = part / 255;
    return value <= 0.04045 ? value / 12.92 : ((value + 0.055) / 1.055) ** 2.4;
  });
  return 0.2126 * red! + 0.7152 * green! + 0.0722 * blue!;
}

/** Runs in the page: the smallest part of it, in whole px, that holds all the lines. Nothing if none is on the page. */
function within(lines: Box[]): Box | undefined {
  const { scrollWidth, scrollHeight } = document.documentElement;
  const x = Math.max(0, Math.floor(Math.min(...lines.map((line) => line.x))));
  const y = Math.max(0, Math.floor(Math.min(...lines.map((line) => line.y))));
  const right = Math.min(scrollWidth, Math.ceil(Math.max(...lines.map((l) => l.x + l.width))));
  const bottom = Math.min(scrollHeight, Math.ceil(Math.max(...lines.map((l) => l.y + l.height))));
  return right > x && bottom > y ? { x, y, width: right - x, height: bottom - y } : undefined;
}

/** Runs in the page: where the texts are and how they are drawn. */
function locate(selectors: string[]): Text[] {
  const canvas = document.createElement('canvas').getContext('2d')!;
  const range = document.createRange();
  const paint = (colour: string) => {
    canvas.clearRect(0, 0, 1, 1);
    canvas.fillStyle = colour;
    canvas.fillRect(0, 0, 1, 1);
    return canvas.getImageData(0, 0, 1, 1).data;
  };
  // What lies behind an open dialog or the painted backdrop of a popover is out of use until that closes. axe knows
  // it of a <dialog> only.
  const inFront = [
    ...[...document.querySelectorAll('[aria-modal="true"]')].filter((dialog) =>
      dialog.checkVisibility({ opacityProperty: true, visibilityProperty: true }),
    ),
    ...[...document.querySelectorAll(':popover-open')].filter(
      (popover) => paint(getComputedStyle(popover, '::backdrop').backgroundColor)[3],
    ),
  ];
  const inUse = selectors.filter(
    (selector) =>
      !inFront.length ||
      inFront.some((element) => element.contains(document.querySelector(selector))),
  );
  return inUse.map((selector) => {
    const element = document.querySelector(selector);
    if (!element) return { selector, colour: [0, 0, 0], alpha: 0, needs: 4.5, lines: [] };
    const { webkitTextFillColor, fontSize, fontWeight } = getComputedStyle(element);
    const [red, green, blue, alpha] = paint(webkitTextFillColor);
    const size = parseFloat(fontSize);
    const isLarge = size >= 24 || (size >= 18.66 && Number(fontWeight) >= 700);
    const lines = [...element.childNodes]
      .filter(({ nodeType }) => nodeType === Node.TEXT_NODE)
      .flatMap((node) => {
        range.selectNodeContents(node);
        return [...range.getClientRects()];
      });
    // A field has no text of its own, so look in the whole of it.
    const boxes = (lines.length ? lines : [element.getBoundingClientRect()]).map(
      ({ x, y, width, height }) => ({ x: x + scrollX, y: y + scrollY, width, height }),
    );
    return {
      selector,
      colour: [red!, green!, blue!],
      alpha: alpha! / 255,
      needs: isLarge ? 3 : 4.5,
      lines: boxes,
    };
  });
}
