import { expect, test } from 'vitest';

import { judge } from './contrast.ts';

/** How much of each pixel a letter covers in red, green and blue, as Chromium draws it on Linux and on macOS. */
const EDGES = {
  coloured: [
    [0.13, 0.35, 0.69],
    [0.75, 0.41, 0.16],
    [0.91, 0.94, 0.75],
    [1, 1, 1],
    [0.65, 0.9, 1],
  ],
  grey: [
    [0.3, 0.3, 0.3],
    [0.6, 0.6, 0.6],
    [0.9, 0.9, 0.9],
    [1, 1, 1],
  ],
};

/** A row of pixels, each this far from the background to the letter's colour. */
const row = (covered: number[][], background: number, letter: number) => ({
  x: 0,
  y: 0,
  width: covered.length,
  height: 1,
  data: Buffer.from(
    covered.flatMap((parts) => [
      ...parts.map((share) => Math.round(background + (letter - background) * share)),
      255,
    ]),
  ),
});

for (const [name, covered] of Object.entries(EDGES))
  test(`measures a letter with ${name} edges as if it had none`, () => {
    const text = (needs: number) => ({
      selector: 'p',
      colour: [136, 136, 136] as [number, number, number],
      alpha: 1,
      needs,
      lines: [{ x: 0, y: 0, width: covered.length, height: 1 }],
    });
    const pictures = {
      behind: row(covered, 255, 255),
      black: row(covered, 255, 0),
      white: row(covered, 255, 255),
    };
    expect(judge(text(3), pictures)).toEqual([]);
    expect(judge(text(4.5), pictures)).toEqual([
      expect.stringMatching(/^contrast 3\.5\d at p, needs 4\.5$/),
    ]);
  });

test('takes a texture that is drawn slightly differently for no letter', () => {
  const covered = [[0, 0, 0]];
  expect(
    judge(
      {
        selector: 'p',
        colour: [0, 0, 0],
        alpha: 1,
        needs: 4.5,
        lines: [{ x: 0, y: 0, width: 1, height: 1 }],
      },
      { behind: row(covered, 30, 30), black: row(covered, 30, 30), white: row(covered, 32, 32) },
    ),
  ).toEqual([]);
});
