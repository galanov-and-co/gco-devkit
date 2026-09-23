/**
 * UNIT — `updateReleasePlease`'s handling of `extra-label` (gco-devkit#272).
 *
 * Every scaffold ships the `Issue Reference` caller, and a release pull request passes it
 * only by carrying the `bot` label, which release-please applies from `extra-label`. The
 * key is filled when absent and never rewritten when the owner set it; a value lacking
 * `bot` is reported instead. The duplicate-component arm is only reachable here — `add`
 * refuses a duplicate before it gets this far — so it is exercised directly.
 */
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';

import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { updateReleasePlease } from './release-please.js';

const FRONTEND = { type: 'frontend', name: 'main', path: 'frontend/main' } as const;

let root: string;
let configPath: string;

beforeEach(async () => {
  root = await mkdtemp(path.join(tmpdir(), 'release-please-unit-'));
  configPath = path.join(root, '.github', 'release-please-config.json');
  await mkdir(path.dirname(configPath), { recursive: true });
});

afterEach(async () => {
  await rm(root, { recursive: true, force: true });
});

async function seed(config: Record<string, unknown>): Promise<string> {
  const text = JSON.stringify(config, null, 2) + '\n';
  await writeFile(configPath, text, 'utf-8');
  return text;
}

/**
 * Seed text the function would never write — 4-space indent, no trailing newline — so a
 * byte-identical read-back proves no write happened, not that the write reproduced it.
 */
async function seedNonCanonical(config: Record<string, unknown>): Promise<string> {
  const text = JSON.stringify(config, null, 4);
  await writeFile(configPath, text, 'utf-8');
  return text;
}

async function readConfig(): Promise<Record<string, unknown>> {
  return JSON.parse(await readFile(configPath, 'utf-8')) as Record<string, unknown>;
}

const EXISTING_FRONTEND = {
  'frontend/main': { 'release-type': 'node', component: 'frontend-main' },
};

describe('updateReleasePlease — extra-label', () => {
  it('creates a missing config with the bot label', async () => {
    expect(await updateReleasePlease(root, FRONTEND)).toBe(null);
    expect(await readConfig()).toEqual({
      packages: EXISTING_FRONTEND,
      'extra-label': 'bot',
    });
  });

  it('adds the label to a config that lacks it, for a duplicate component too', async () => {
    await seed({ packages: EXISTING_FRONTEND });

    expect(await updateReleasePlease(root, FRONTEND)).toBe(null);
    expect(await readConfig()).toEqual({
      packages: EXISTING_FRONTEND,
      'extra-label': 'bot',
    });
  });

  it('writes nothing for a duplicate component whose config already says bot', async () => {
    const text = await seedNonCanonical({ 'extra-label': 'bot', packages: EXISTING_FRONTEND });

    expect(await updateReleasePlease(root, FRONTEND)).toBe(null);
    expect(await readFile(configPath, 'utf-8')).toBe(text);
  });

  it('accepts an owner list that includes bot, without a warning', async () => {
    await seed({ 'extra-label': 'bot, release', packages: {} });

    expect(await updateReleasePlease(root, FRONTEND)).toBe(null);
    expect((await readConfig())['extra-label']).toBe('bot, release');
  });

  it('matches bot as the check does — trimmed and case-insensitive — in any position', async () => {
    await seed({ 'extra-label': 'release, Bot', packages: {} });

    expect(await updateReleasePlease(root, FRONTEND)).toBe(null);
    expect((await readConfig())['extra-label']).toBe('release, Bot');
  });

  it('keeps an empty owner value as written, and warns', async () => {
    const text = await seedNonCanonical({ 'extra-label': '', packages: EXISTING_FRONTEND });

    expect(await updateReleasePlease(root, FRONTEND)).toBe(
      'release-please-config.json sets "extra-label": "", which does not include "bot": ' +
        'every release pull request in this repository will fail the required Issue Reference ' +
        'check. Add "bot" to extra-label.',
    );
    expect(await readFile(configPath, 'utf-8')).toBe(text);
  });

  it('keeps a non-string owner value as written, and says it is not a list', async () => {
    const text = await seedNonCanonical({ 'extra-label': null, packages: EXISTING_FRONTEND });

    expect(await updateReleasePlease(root, FRONTEND)).toBe(
      'release-please-config.json sets "extra-label": null, which is not a comma-separated string: ' +
        'every release pull request in this repository will fail the required Issue Reference ' +
        'check. Set extra-label to a string that includes "bot".',
    );
    expect(await readFile(configPath, 'utf-8')).toBe(text);
  });

  it('leaves an owner value lacking bot byte-identical for a duplicate, and warns', async () => {
    const text = await seedNonCanonical({ 'extra-label': 'release', packages: EXISTING_FRONTEND });

    expect(await updateReleasePlease(root, FRONTEND)).toBe(
      'release-please-config.json sets "extra-label": "release", which does not include "bot": ' +
        'every release pull request in this repository will fail the required Issue Reference ' +
        'check. Add "bot" to extra-label.',
    );
    expect(await readFile(configPath, 'utf-8')).toBe(text);
  });
});
