import { test } from '@playwright/test';
import { writeFileSync, mkdirSync } from 'node:fs';
import { join } from 'node:path';

import { openForPicture, photograph, pictures } from './compare.ts';
import { DEVICES, type DeviceName } from './devices.ts';
import { readScreens } from './screens.ts';
import { BRANCH_PORT } from './servers.ts';
import { branchSide, OUTPUT, type Checks } from './settings.ts';

/** Saves the pictures the comparison takes of this branch, one folder per screen, for somebody to look at. */
export function reviewShots(checks: Checks): void {
  const side = branchSide(checks);
  for (const screen of readScreens(side))
    for (const [shot, picture] of pictures(screen, side, BRANCH_PORT))
      for (const device of Object.keys(DEVICES) as DeviceName[])
        test(`${screen.id}: ${device} ${shot}`, async ({ browser }) => {
          const image = await photograph(await openForPicture(browser, device, picture));
          const folder = join(OUTPUT, 'review', screen.id);
          mkdirSync(folder, { recursive: true });
          writeFileSync(join(folder, `${device} ${shot}.png`.replaceAll(' ', '-')), image);
        });
}
