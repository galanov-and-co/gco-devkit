import { expect, test, type Browser, type Page, type Route, type TestInfo } from '@playwright/test';

import { findChange, readChanges, type Change } from './changes.ts';
import { DEVICES, type DeviceName } from './devices.ts';
import { onListedScreen, openScreen } from './open-screen.ts';
import { difference } from './picture.ts';
import {
  COMPARED,
  DECLARATIONS,
  MAIN_SIDE,
  note,
  ON_PAGE,
  RESULT,
  type Compared,
  type MainSide,
  type Result,
} from './report.ts';
import { readScreens, type Screen } from './screens.ts';
import { screenshot } from './screenshot.ts';
import { BRANCH_PORT, MAIN_PORT } from './servers.ts';
import {
  branchSide,
  comparedCommit,
  hasOneTheme,
  mainSide,
  type Checks,
  type Side,
} from './settings.ts';
import { dropped, shots } from './views.ts';
import { toWebPictures } from './web-picture.ts';

/** A page that still changes after this many pictures never stands still. */
const MOST_PICTURES = 10;

export interface Picture {
  url: string;
  language: string;
  status: number | undefined;
  story: boolean;
  oneTheme: boolean;
}

/**
 * Defines one test per screen, device and language or theme: it photographs `main` and this branch, and fails on a
 * difference that no file in `visual/changes/` declares.
 */
export function compareWithMain(checks: Checks): void {
  const branch = branchSide(checks);
  const main = mainSide();
  const mainScreens = main ? readScreens(main) : [];
  const before = new Map(mainScreens.map((screen) => [screen.id, screen]));
  const after = readScreens(branch);
  const { changes, problems } = readChanges(branch.visual, main?.visual, {
    screens: [...before.keys(), ...after.map(({ id }) => id)],
    languages: [
      ...new Set(
        after.flatMap((screen) => [...shots(screen, checks).values()].map((shot) => shot.language)),
      ),
    ],
  });

  const mainNote: MainSide = { commit: comparedCommit(), hasChecks: !!main };
  test(
    'visual/changes',
    { annotation: [note(DECLARATIONS, changes), note(MAIN_SIDE, mainNote)] },
    () => {
      expect(problems).toEqual([]);
    },
  );

  // The tests finish in any order. The report lists them in this one: as in the list of screens, then by device.
  let order = 0;
  for (const screen of after) {
    // Each side brings its own list, so a page whose address moved is still compared.
    const old = before.get(screen.id);
    const mainPictures = main && old && pictures(old, main, MAIN_PORT);
    const branchPictures = pictures(screen, branch, BRANCH_PORT);
    for (const device of Object.keys(DEVICES) as DeviceName[])
      for (const [shot, branchPicture] of branchPictures) {
        const compared: Compared = {
          screen: screen.id,
          view: `${device} ${shot}`,
          order: order++,
          language: branchPicture.language,
        };
        test(
          `${screen.id}: ${compared.view}`,
          { annotation: note(COMPARED, compared) },
          async ({ browser }, info) => {
            const declared = findChange(changes, screen.id, branchPicture.language);
            const result = await compare(browser, info, {
              device,
              main: mainPictures?.get(shot),
              branch: branchPicture,
              declared,
            });
            info.annotations.push(note(RESULT, result));
            if (result.kind === 'undeclared')
              throw new Error(
                `${result.pixels} pixels differ from main, and no file in visual/changes declares it`,
              );
          },
        );
      }
  }

  const removed = [...before.keys()]
    .filter((id) => !after.some((screen) => screen.id === id))
    .map((id) => ({ screen: id, view: '' }));
  if (main)
    removed.push(
      ...dropped({ checks: main.checks, screens: mainScreens }, { checks, screens: after }),
    );
  for (const { screen, view } of removed) {
    const compared: Compared = { screen, view, order: order++ };
    test(`${screen}: ${view} removed`, { annotation: note(COMPARED, compared) }, () => {
      test.info().annotations.push(note(RESULT, { kind: 'removed' } satisfies Result));
    });
  }
}

/** The pictures of a screen on one side, by language or theme. */
export function pictures(screen: Screen, { checks }: Side, port: number): Map<string, Picture> {
  return new Map(
    [...shots(screen, checks)].map(([shot, { address, language }]) => [
      shot,
      {
        url: `http://127.0.0.1:${port}${address}`,
        language,
        status: screen.status,
        story: checks.screens === 'stories',
        oneTheme: hasOneTheme(checks),
      },
    ]),
  );
}

interface Comparison {
  device: DeviceName;
  main: Picture | undefined;
  branch: Picture;
  declared: Change | undefined;
}

async function compare(
  browser: Browser,
  info: TestInfo,
  { device, declared, ...sides }: Comparison,
): Promise<Result> {
  const open = (picture: Picture) => openForPicture(browser, device, picture);
  const openMain = async () => {
    try {
      return sides.main && (await open(sides.main));
    } catch (error) {
      // A branch that repairs a page which doesn't open on main declares it, and its picture counts as new.
      if (declared) return undefined;
      throw new Error(`on main, ${(error as Error).message}`, { cause: error });
    }
  };
  const [mainPage, branchPage] = await Promise.all([openMain(), open(sides.branch)]);
  const main = mainPage && (await photograph(mainPage));
  const branch = await photograph(branchPage, main);
  const attach = (name: string, body: Buffer) =>
    info.attach(name, { body, contentType: 'image/png' });
  const attachForPage = async (images: Buffer[]) => {
    const context = await browser.newContext();
    for (const picture of await toWebPictures(await context.newPage(), images))
      await info.attach(ON_PAGE, picture);
    await context.close();
  };

  if (!main) {
    await attach('new', branch);
    await attachForPage([branch]);
    return { kind: 'new' };
  }
  const places = main.equals(branch) ? [] : difference(main, branch);
  if (!places.length) return { kind: 'same' };
  for (const [i, { picture }] of places.entries()) await attach(`place ${i + 1}`, picture);
  await attachForPage(places.flatMap(({ parts }) => parts));
  return {
    kind: declared ? 'declared' : 'undeclared',
    pixels: places.reduce((sum, { pixels }) => sum + pixels, 0),
    places: places.map(({ key }) => key),
    ...(declared && { change: declared.change, file: declared.file }),
  };
}

export interface OpenedPicture {
  page: Page;
  picture: Picture;
}

/** Opens a page in a browser of its own for a picture. The caller closes it. */
export async function openForPicture(
  browser: Browser,
  device: DeviceName,
  picture: Picture,
): Promise<OpenedPicture> {
  const context = await browser.newContext({ ...DEVICES[device], locale: picture.language });
  const page = await context.newPage();
  await page.route((address) => address.protocol.startsWith('http'), waitForFonts);
  await openScreen(page, picture);
  return { page, picture };
}

/** `font-display: optional` skips a font that comes late, which on a busy machine is chance. `block` waits for it. */
async function waitForFonts(route: Route): Promise<void> {
  if (!['document', 'stylesheet'].includes(route.request().resourceType())) return route.fallback();
  const response = await route.fetch({ maxRedirects: 0 });
  // The browser follows a redirect itself, so the page keeps its right address.
  if (response.status() >= 300 && response.status() < 400) return route.fallback();
  await route.fulfill({
    response,
    body: (await response.text()).replaceAll(/font-display:\s*optional/g, 'font-display:block'),
  });
}

/** Photographs a page once it stands still: two pictures in a row are the same, or it already looks as `expected`. Closes it. */
export async function photograph(
  { page, picture }: OpenedPicture,
  expected?: Buffer,
): Promise<Buffer> {
  const image = await onListedScreen(page, picture, () => stillPicture(page, expected));
  await page.context().close();
  return image;
}

async function stillPicture(page: Page, expected?: Buffer): Promise<Buffer> {
  let last: Buffer | undefined;
  for (let i = 0; i < MOST_PICTURES; i++) {
    const image = await screenshot(page);
    if (expected?.equals(image) || last?.equals(image)) return image;
    last = image;
  }
  throw new Error(`${page.url()} never stands still`);
}
