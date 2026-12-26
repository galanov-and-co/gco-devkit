import { devices } from '@playwright/test';

/** What pictures are taken on. One picture pixel per CSS pixel keeps them small. */
export const DEVICES = {
  phone: { ...devices['Pixel 7'], viewport: { width: 375, height: 800 }, deviceScaleFactor: 1 },
  desktop: { ...devices['Desktop Chrome'] },
} as const;

export type DeviceName = keyof typeof DEVICES;
