import type { Page } from '@playwright/test';
import { PNG } from 'pngjs';

type Colour = [red: number, green: number, blue: number];

interface Text {
  selector: string;
  colour: Colour;
  /** From 0 to 1, with the opacity of the boxes around it. */
  opacity: number;
  /** The contrast it needs: large text gets by with less (WCAG 2.2, 1.4.3). */
  needs: number;
  /** Its lines, in px from the start of the page. */
  lines: { x: number; y: number; width: number; height: number }[];
}

/**
 * The share of a text's letters that may have less contrast than it needs. The very worst pixel says little: one star
 * of a painted sky behind a word makes no letter hard to read.
 */
const STRAY = 0.01;

/**
 * Measures the texts in front of a picture or gradient, whose contrast axe can't tell, and lists the ones that are too
 * pale. It paints the letters of the whole page anew, so call it last.
 */
export async function findPaleOnPicture(page: Page, selectors: string[]): Promise<string[]> {
  if (!selectors.length) return [];
  const texts = await page.evaluate(locate, selectors);
  // The letters are where black and white ones differ. Comparing with the page as it is would miss the ones nobody sees.
  const black = await photographWith(page, '#000');
  const white = await photographWith(page, '#fff');
  const behind = await photographWith(page, 'transparent');

  return texts.flatMap(({ selector, colour, opacity, needs, lines }) => {
    // The letters are filled with a picture, or sit in a part of the page that this can't reach.
    if (!opacity) return [`contrast unclear at ${selector}`];
    const pixels = lines.flatMap((line) => pixelsIn(line, behind));
    const inked = pixels.map((i) => white.data[i]! - black.data[i]!);
    // The faint edges of a letter don't count.
    const most = inked.reduce((a, b) => Math.max(a, b), 0);
    const contrasts = pixels
      .filter((_, n) => most > 0 && inked[n]! > most / 2)
      .map((i) => {
        const [r, g, b] = behind.data.subarray(i, i + 3);
        const back: Colour = [r!, g!, b!];
        const letter = back.map((part, n) => part + (colour[n]! - part) * opacity) as Colour;
        const [dark, light] = [luminance(letter), luminance(back)].sort((x, y) => x - y);
        return (light! + 0.05) / (dark! + 0.05);
      })
      .sort((x, y) => x - y);
    // Without letters something covers the text, so nobody reads it.
    const contrast = contrasts[Math.floor(contrasts.length * STRAY)] ?? Infinity;
    return contrast < needs
      ? [`contrast ${(Math.floor(contrast * 100) / 100).toFixed(2)} at ${selector}, needs ${needs}`]
      : [];
  });
}

async function photographWith(page: Page, letters: string): Promise<PNG> {
  await page.evaluate((colour) => {
    const sheet = new CSSStyleSheet();
    sheet.replaceSync(
      `* { -webkit-text-fill-color: ${colour} !important; text-decoration-color: transparent !important }`,
    );
    document.adoptedStyleSheets.push(sheet);
  }, letters);
  return PNG.sync.read(
    await page.screenshot({ fullPage: true, animations: 'disabled', scale: 'css' }),
  );
}

/** Where the pixels of a line start in the picture's data. */
function pixelsIn({ x, y, width, height }: Text['lines'][number], picture: PNG): number[] {
  const starts: number[] = [];
  for (let row = Math.max(0, Math.floor(y)); row < Math.min(picture.height, y + height); row++)
    for (
      let column = Math.max(0, Math.floor(x));
      column < Math.min(picture.width, x + width);
      column++
    )
      starts.push((row * picture.width + column) * 4);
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

/** Runs in the page: where the texts are and how they are drawn. */
function locate(selectors: string[]): Text[] {
  const canvas = document.createElement('canvas').getContext('2d')!;
  const range = document.createRange();
  return selectors.map((selector) => {
    const element = document.querySelector(selector);
    if (!element) return { selector, colour: [0, 0, 0], opacity: 0, needs: 4.5, lines: [] };
    const { webkitTextFillColor, fontSize, fontWeight } = getComputedStyle(element);
    canvas.clearRect(0, 0, 1, 1);
    canvas.fillStyle = webkitTextFillColor;
    canvas.fillRect(0, 0, 1, 1);
    const [red, green, blue, alpha] = canvas.getImageData(0, 0, 1, 1).data;
    let opacity = alpha! / 255;
    for (let box: Element | null = element; box; box = box.parentElement)
      opacity *= Number(getComputedStyle(box).opacity);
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
      opacity,
      needs: isLarge ? 3 : 4.5,
      lines: boxes,
    };
  });
}
