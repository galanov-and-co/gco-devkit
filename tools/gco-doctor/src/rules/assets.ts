import { createHash } from 'node:crypto';
import { existsSync } from 'node:fs';
import { readFile } from 'node:fs/promises';
import path from 'node:path';

import type { Rule, RuleResult } from '../types.js';

/**
 * SHA256 hashes of the template placeholder asset files.
 * A file whose hash matches its entry here is still using the template default.
 *
 * If you change a placeholder file under
 * `tools/create-gco-app/templates/components/frontend/public/`, regenerate its
 * hash with `shasum -a 256 <file>` and update the corresponding entry below —
 * otherwise the asset check silently stops flagging the new placeholder.
 */
const PLACEHOLDER_ASSET_HASHES: Record<string, string> = {
  'logo.svg': 'c42cbe0a928053b2cb49f84ae70ecf3c6a62b17bea6f6ea8b51b41666c5d78e4',
  'logo.png': '541c4b3237775042f5b2bf5fb250a5c8d56c98017de24f33e7743fbe75fa83f8',
  'favicon.svg': 'c7d1448fdd50279d8ceb9591060ed8508efa60e2e8a7f6c0f990912274299e61',
  'favicon.ico': 'f81038a765dda7e31507d3cbe6e3ff22d0491092494e087caa96b1fae37c6bb1',
  'favicon-96x96.png': '93736bdb674182012d81039d9624be26686d42fce48d51387fc0e468a26b8586',
  'apple-touch-icon.png': 'cba79dca00d93a3ab1691c4260bd649ad63074d63111bfbbf2d1b4bb9de91b5c',
  'web-app-manifest-192x192.png': 'cc7f83731c8563095d73e836876f4ee73f427d57423b9c14b87f9099c43985f4',
  'web-app-manifest-512x512.png': '7f5b4d754ebb6a28970fc3d3ce6e817c12b4e0a7b97fa0ce68a57fa6d8773154',
};

/**
 * SHA256 of the mobile template placeholder assets under `assets/`. Both the app
 * icon and the splash image ship as the same placeholder PNG. Regenerate with
 * `shasum -a 256 <file>` if the template placeholders change.
 */
const MOBILE_PLACEHOLDER_ASSET_HASHES: Record<string, string> = {
  'icon.png': '62e43c71133d136078476c8ad65c9b54dc19b2eff50c4035a43d5e9c98aac47a',
  'splash-icon.png': '62e43c71133d136078476c8ad65c9b54dc19b2eff50c4035a43d5e9c98aac47a',
};

async function sha256File(filePath: string): Promise<string> {
  const data = await readFile(filePath);
  return createHash('sha256').update(data).digest('hex');
}

/** Flag missing or placeholder branding assets in a frontend component. */
async function checkAssets(componentDir: string, resource: string): Promise<RuleResult[]> {
  const results: RuleResult[] = [];
  const publicDir = path.join(componentDir, 'public');

  for (const [filename, expectedHash] of Object.entries(PLACEHOLDER_ASSET_HASHES)) {
    const filePath = path.join(publicDir, filename);

    if (!existsSync(filePath)) {
      results.push({
        resource,
        file: `public/${filename}`,
        message: 'Asset file is missing',
        action: `Add ${filename} to the public/ directory`,
      });
      continue;
    }

    const actualHash = await sha256File(filePath);
    if (actualHash === expectedHash) {
      const isFavicon =
        filename.startsWith('favicon') ||
        filename.startsWith('apple-touch') ||
        filename.startsWith('web-app-manifest');
      const assetType = filename.startsWith('logo') ? 'logo' : 'favicon';
      results.push({
        resource,
        file: `public/${filename}`,
        message: `Still using template placeholder ${assetType}`,
        action: isFavicon
          ? 'Generate favicons at https://realfavicongenerator.net/'
          : 'Replace with your project logo',
      });
    }
  }

  return results;
}

/** Flag missing or placeholder app icon / splash in a mobile component. */
async function checkMobileAssets(componentDir: string, resource: string): Promise<RuleResult[]> {
  const results: RuleResult[] = [];
  const assetsDir = path.join(componentDir, 'assets');

  for (const [filename, expectedHash] of Object.entries(MOBILE_PLACEHOLDER_ASSET_HASHES)) {
    const filePath = path.join(assetsDir, filename);

    if (!existsSync(filePath)) {
      results.push({
        resource,
        file: `assets/${filename}`,
        message: 'Asset file is missing',
        action: `Add ${filename} to the assets/ directory`,
      });
      continue;
    }

    if ((await sha256File(filePath)) === expectedHash) {
      const assetType = filename.startsWith('splash') ? 'splash image' : 'app icon';
      results.push({
        resource,
        file: `assets/${filename}`,
        message: `Still using template placeholder ${assetType}`,
        action: `Replace ${filename} with your project ${assetType}`,
      });
    }
  }

  return results;
}

export const assetsRule: Rule = {
  name: 'assets',
  async run(projectRoot, manifest) {
    const results: RuleResult[] = [];
    for (const component of manifest.spec.components) {
      const componentDir = path.join(projectRoot, component.path);
      if (component.type === 'frontend') {
        results.push(...(await checkAssets(componentDir, component.path)));
      } else if (component.type === 'mobile') {
        results.push(...(await checkMobileAssets(componentDir, component.path)));
      }
    }
    return results;
  },
};
