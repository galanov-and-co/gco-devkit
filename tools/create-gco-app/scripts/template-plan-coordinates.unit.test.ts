/**
 * Every file under `templates/` lands in a generated app's own source, whose
 * maintainer has no devkit plan to look a coordinate up in. A decision id, a
 * plan document or a plan label there points at nothing, so none may appear:
 * the comment states the reason, or names the wiki rule.
 */

import { readdir, readFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

const TEMPLATES = path.resolve(fileURLToPath(import.meta.url), '../../templates');

const PLAN_COORDINATES: readonly RegExp[] = [
  /\bPD-[0-9]+\b/,
  /decisions\.md/,
  /phase-[0-9]+-[a-z]/,
  /\bplan\.md\b/,
  /scaffolder-audit/,
  /\bS4 probe\b/,
  /plan step [0-9]/,
  /\(S[0-9]+\)/,
  /\b[Pp]hase [0-9]+\b/,
  /\(D[0-9]{2,}\)/,
];

/** Generated hashes, not prose: a hash may spell anything. */
const GENERATED = new Set(['translate.lock']);

/** `file:line: text` for each line of `text` that carries a plan coordinate. */
function findings(file: string, text: string): string[] {
  return text.split('\n').flatMap((line, index) =>
    PLAN_COORDINATES.some((pattern) => pattern.test(line))
      ? [`${file}:${index + 1}: ${line.trim()}`]
      : [],
  );
}

/** Every text file under `templates/`, POSIX-relative to it; a file holding a NUL byte is binary and skipped. */
async function templateTexts(): Promise<{ file: string; text: string }[]> {
  const found: { file: string; text: string }[] = [];
  async function walk(dir: string): Promise<void> {
    for (const entry of await readdir(dir, { withFileTypes: true })) {
      const abs = path.join(dir, entry.name);
      if (entry.isDirectory()) {
        if (entry.name === 'node_modules') continue;
        await walk(abs);
      } else if (entry.isFile()) {
        const bytes = await readFile(abs);
        if (GENERATED.has(entry.name) || bytes.includes(0)) continue;
        found.push({
          file: path.relative(TEMPLATES, abs).split(path.sep).join('/'),
          text: bytes.toString('utf8'),
        });
      }
    }
  }
  await walk(TEMPLATES);
  return found;
}

describe('templates carry no plan coordinate', () => {
  it('finds each coordinate shape in a line that holds it', () => {
    const lines = [
      'a floor (PD-253) here',
      'see decisions.md §6',
      '(phase-11-scaffolder.md "Build asserts")',
      'the plan.md step',
      'scaffolder-audit G11',
      'The S4 probe: per language',
      '(plan step 5.11)',
      'Probe (S4): the browser',
      'from Phase 2 of the plan',
      'the hub runs (D16): `healthcheck`',
    ];
    for (const line of lines) expect(findings('x', line)).toEqual([`x:1: ${line}`]);
    for (const line of [
      'no line height below 1.5 (`portfolio/rules/i18n.md`)',
      '"hash": "xQPD-9aB"',
      'binds a Cloudflare (D1) database',
    ]) {
      expect(findings('x', line)).toEqual([]);
    }
  });

  it('finds none in any template file', async () => {
    const texts = await templateTexts();
    expect(texts.length).toBeGreaterThan(100);
    expect(texts.flatMap(({ file, text }) => findings(file, text))).toEqual([]);
  });
});
