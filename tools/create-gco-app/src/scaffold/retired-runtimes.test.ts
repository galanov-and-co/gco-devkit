import { readdirSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

/**
 * The templates name no retired message runtime. Paraglide served the web and i18next the mobile app until both
 * moved to `@galanov-and-co/i18n`; a name left in a template, a comment included, tells the next reader the product
 * still runs on it.
 */

const TEMPLATES = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../templates');
const RETIRED = /paraglide|i18next|fallbackLng/i;

describe('retired message runtimes', () => {
  it('appear nowhere in the templates', () => {
    let files = 0;
    const hits: string[] = [];
    for (const entry of readdirSync(TEMPLATES, { withFileTypes: true, recursive: true })) {
      const full = path.join(entry.parentPath, entry.name);
      if (!entry.isFile() || full.split(path.sep).includes('node_modules')) continue;
      if (/\.(png|jpe?g|webp|ico|woff2?|ttf)$/.test(entry.name)) continue;
      files++;
      readFileSync(full, 'utf8')
        .split('\n')
        .forEach((line, index) => {
          if (RETIRED.test(line)) hits.push(`${path.relative(TEMPLATES, full)}:${index + 1}: ${line.trim()}`);
        });
    }
    // Denominator: a walk that read nothing would pass vacuously.
    expect(files).toBeGreaterThan(100);
    expect(hits).toEqual([]);
  });
});
