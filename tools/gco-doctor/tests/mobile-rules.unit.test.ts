import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import type { ProjectManifest } from '../src/manifest.js';
import { assetsRule } from '../src/rules/assets.js';
import { scaffoldRule } from '../src/rules/scaffold.js';

// The real template placeholder icon (both icon + splash ship as this file).
const PLACEHOLDER_ICON = fileURLToPath(
  new URL(
    '../../create-gco-app/templates/components/mobile/assets/icon.png',
    import.meta.url,
  ),
);

let tmpRoot: string;

beforeEach(() => {
  tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'gco-mobile-'));
  fs.mkdirSync(path.join(tmpRoot, 'mobile', 'app', 'assets'), { recursive: true });
});

afterEach(() => {
  fs.rmSync(tmpRoot, { recursive: true, force: true });
});

/** Minimal manifest with a single mobile component at mobile/app. */
function mobileManifest(): ProjectManifest {
  return {
    name: 'demo',
    spec: {
      org: 'galanov-and-co',
      domain: 'demo.dev',
      components: [{ name: 'app', type: 'mobile', path: 'mobile/app' }],
      databases: [],
    },
  };
}

function writeAppConfig(body: string): void {
  fs.writeFileSync(path.join(tmpRoot, 'mobile', 'app', 'app.config.ts'), body);
}

function writeAsset(name: string, bytes: Buffer): void {
  fs.writeFileSync(path.join(tmpRoot, 'mobile', 'app', 'assets', name), bytes);
}

// A configured app.config.ts: real EAS project id + Sentry, fixed bundle id.
const CONFIGURED = `
const config = {
  ios: { bundleIdentifier: 'co.galanov.demo.app' },
  android: { package: 'co.galanov.demo.app' },
  updates: { url: 'https://u.expo.dev/1234abcd-0000-0000-0000-000000000000' },
  plugins: [['@sentry/react-native/expo', { organization: 'acme', project: 'demo-app' }]],
  extra: { eas: { projectId: '1234abcd-0000-0000-0000-000000000000' } },
};
export default config;
`;

// An unconfigured scaffold: the template's REPLACE_WITH_* placeholders.
const UNCONFIGURED = `
const config = {
  ios: { bundleIdentifier: 'co.galanov.demo.app' },
  android: { package: 'co.galanov.demo.app' },
  updates: { url: 'https://u.expo.dev/REPLACE_WITH_EAS_PROJECT_ID' },
  plugins: [['@sentry/react-native/expo', { organization: 'REPLACE_WITH_SENTRY_ORG', project: 'REPLACE_WITH_SENTRY_PROJECT' }]],
  extra: { eas: { projectId: 'REPLACE_WITH_EAS_PROJECT_ID' } },
};
export default config;
`;

describe('scaffold rule — mobile app.config.ts placeholders', () => {
  it('flags every REPLACE_WITH_* placeholder in an unconfigured scaffold', async () => {
    writeAppConfig(UNCONFIGURED);
    const results = await scaffoldRule.run(tmpRoot, mobileManifest());
    const messages = results.map((r) => r.message);
    // Two EAS project id markers (updates.url + extra.eas.projectId) + Sentry org + project.
    expect(results).toHaveLength(4);
    expect(messages.filter((m) => m.includes('REPLACE_WITH_EAS_PROJECT_ID'))).toHaveLength(2);
    expect(messages.some((m) => m.includes('REPLACE_WITH_SENTRY_ORG'))).toBe(true);
    expect(messages.some((m) => m.includes('REPLACE_WITH_SENTRY_PROJECT'))).toBe(true);
    expect(results.every((r) => r.file === 'app.config.ts')).toBe(true);
  });

  it('passes a fully-configured app.config.ts', async () => {
    writeAppConfig(CONFIGURED);
    const results = await scaffoldRule.run(tmpRoot, mobileManifest());
    expect(results).toEqual([]);
  });

  it('does NOT flag the fixed co.galanov bundle identifier', async () => {
    writeAppConfig(CONFIGURED);
    const results = await scaffoldRule.run(tmpRoot, mobileManifest());
    expect(results.some((r) => r.message.includes('co.galanov'))).toBe(false);
  });
});

describe('assets rule — mobile placeholder icon/splash', () => {
  it('flags the placeholder app icon and splash image', async () => {
    const placeholder = fs.readFileSync(PLACEHOLDER_ICON);
    writeAsset('icon.png', placeholder);
    writeAsset('splash-icon.png', placeholder);

    const results = await assetsRule.run(tmpRoot, mobileManifest());
    expect(results).toHaveLength(2);
    expect(results.some((r) => r.file === 'assets/icon.png' && r.message.includes('placeholder app icon'))).toBe(true);
    expect(
      results.some((r) => r.file === 'assets/splash-icon.png' && r.message.includes('placeholder splash image')),
    ).toBe(true);
  });

  it('passes customized (non-placeholder) icon and splash', async () => {
    writeAsset('icon.png', Buffer.from('a real custom icon png payload'));
    writeAsset('splash-icon.png', Buffer.from('a real custom splash png payload'));

    const results = await assetsRule.run(tmpRoot, mobileManifest());
    expect(results).toEqual([]);
  });

  it('flags missing icon/splash assets', async () => {
    const results = await assetsRule.run(tmpRoot, mobileManifest());
    expect(results).toHaveLength(2);
    expect(results.every((r) => r.message === 'Asset file is missing')).toBe(true);
  });
});
