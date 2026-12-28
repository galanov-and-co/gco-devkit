import { PNG } from 'pngjs';
import { expect, it } from 'vitest';

import { difference } from './picture.ts';

/** A page whose rows all differ, so that a row can be found again after it moved. `rows` lists the row numbers it shows. */
function page(rows: number[], width = 100): PNG {
  const png = new PNG({ width, height: rows.length });
  rows.forEach((row, y) => {
    for (let x = 0; x < width; x++)
      png.data.writeUInt32BE(((row + 1) * 0x01000000 + 0xff) >>> 0, (y * width + x) * 4);
  });
  return png;
}
const rows = (from: number, to: number) => Array.from({ length: to - from }, (_, i) => from + i);
const compare = (before: PNG, after: PNG) =>
  difference(PNG.sync.write(before), PNG.sync.write(after));

it('finds a single changed pixel, and draws both sides and the pixel in red', () => {
  const after = page(rows(0, 200));
  after.data.writeUInt32BE(0x123456ff, (100 * 100 + 50) * 4);
  const [place, ...others] = compare(page(rows(0, 200)), after);
  expect(others).toEqual([]);
  expect(place!.pixels).toBe(1);
  const drawn = PNG.sync.read(place!.picture);
  // 24 px around the pixel, three times side by side.
  expect([drawn.width, drawn.height]).toEqual([3 * 49 + 2 * 8, 49]);
  const at = (part: number) => drawn.data.readUInt32BE((24 * drawn.width + 24 + part * 57) * 4);
  const colours = [101 * 0x01000000 + 0xff, 0x123456ff, 0xff0000ff];
  expect([at(0), at(1), at(2)]).toEqual(colours);
  const parts = place!.parts.map((part) => PNG.sync.read(part));
  expect(parts.map(({ data }) => data.readUInt32BE((24 * 49 + 24) * 4))).toEqual(colours);
});

it('reports added rows once, not everything that moved down', () => {
  const [place, ...others] = compare(
    page(rows(0, 200)),
    page([...rows(0, 50), ...rows(210, 220), ...rows(50, 200)]),
  );
  expect(others).toEqual([]);
  expect(place!.pixels).toBe(10 * 100);
});

it('keeps places apart, biggest first, and gives the same change on another page the same key', () => {
  const change = (numbers: number[], y: number, value: number) => numbers.with(y, value);
  const all = rows(0, 200);
  const two = compare(page(all), page(change(change(all, 20, 220), 150, 230).with(151, 231)));
  expect(two.map(({ pixels }) => pixels)).toEqual([200, 100]);
  const elsewhere = compare(page(all.slice(10)), page(change(all, 20, 220).slice(10)));
  expect(elsewhere[0]!.key).toBe(two[1]!.key);
});

it('sees a page that got wider or shorter', () => {
  expect(compare(page(rows(0, 50)), page(rows(0, 50), 110))).not.toEqual([]);
  expect(compare(page(rows(0, 50)), page(rows(0, 40)))[0]!.pixels).toBe(10 * 100);
});
