import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { LANGUAGE_UI_PARAGRAPHS, ensureLanguageUiParagraph } from './readme-languages.js';

const { website, mobile } = LANGUAGE_UI_PARAGRAPHS;
const HEAD = '## Languages\n\nThe catalog.\n';
const TAIL = '\n## Dev Stack\n\nRun it.\n';

let dir: string;
beforeEach(async () => {
  dir = await mkdtemp(path.join(tmpdir(), 'readme-languages-'));
});
afterEach(async () => {
  await rm(dir, { recursive: true, force: true });
});

async function run(readme: string | null, type: string): Promise<[boolean, string | null]> {
  if (readme !== null) await writeFile(path.join(dir, 'README.md'), readme);
  const changed = await ensureLanguageUiParagraph(dir, type);
  const after = await readFile(path.join(dir, 'README.md'), 'utf-8').catch(() => null);
  return [changed, after];
}

describe('ensureLanguageUiParagraph', () => {
  it.each([
    ['mobile, before "## Dev Stack"', HEAD + TAIL, 'mobile', `${HEAD}\n${mobile}\n${TAIL}`],
    ['website, before "## Dev Stack"', HEAD + TAIL, 'website', `${HEAD}\n${website}\n${TAIL}`],
    [
      "website, before the app's",
      `${HEAD}\n${mobile}\n${TAIL}`,
      'website',
      `${HEAD}\n${website}\n\n${mobile}\n${TAIL}`,
    ],
    [
      "mobile, after the website's",
      `${HEAD}\n${website}\n${TAIL}`,
      'mobile',
      `${HEAD}\n${website}\n\n${mobile}\n${TAIL}`,
    ],
    [
      'mobile, at the end of a README without "## Dev Stack"',
      'Mine.',
      'mobile',
      `Mine.\n\n${mobile}\n`,
    ],
  ])('writes %s', async (_what, readme, type, expected) => {
    expect(await run(readme, type)).toEqual([true, expected]);
  });

  it.each([
    [
      'the paragraph is there, its later lines edited',
      `${HEAD}\n${mobile.split('\n')[0]}\nMy own words.\n${TAIL}`,
      'mobile',
    ],
    ['the type has no language UI', HEAD + TAIL, 'worker'],
  ])('leaves the README as it is when %s', async (_what, readme, type) => {
    expect(await run(readme, type)).toEqual([false, readme]);
  });

  it('writes no README where the project has none', async () => {
    expect(await run(null, 'mobile')).toEqual([false, null]);
  });
});
