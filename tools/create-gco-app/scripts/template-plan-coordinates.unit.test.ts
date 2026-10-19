/**
 * Every file under `templates/` lands in a generated app's own source, whose
 * maintainer has no devkit plan to look a coordinate up in. A decision id, a
 * plan document or a plan label there points at nothing, so none may appear:
 * the comment states the reason, or names the wiki rule
 * (`portfolio/rules/documentation.md` §6). A standing wiki page (`rules/`,
 * `how-to/`, `overview/`) is citable; a planning or notes document, its
 * section numbers, its finding ids and its acceptance tier names are not.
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
  /\b[Dd]esign §/,
  /\bdesign\.md\b/,
  /\bplanning\//,
  /\(F[0-9]+\)/,
  /(?<![\w-])T[0-3](?![\w-])/,
  /\bowner(?:'s)? rul(?:ing|ed)\b/,
  /\b[a-z]+-audit\b/,
  /\baudit §/,
  /\bPath [A-Z]\b/,
  // A decimal section with no document named on its line is a plan section.
  /^(?!.*(?:\.md\b|\bRFC [0-9]+)).*§[0-9]+\.[0-9]+/,
];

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
        if (bytes.includes(0)) continue;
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
      'Fixed `co.galanov` root (design §5.9); org is',
      'is left un-re-registered. Design §5.2.',
      'see design.md for the options',
      'devkit/planning/2026/07/x/design.md',
      'shares `edge.yaml` (F11). The toolkit',
      '`performance:lighthouse` is a documented T3 exemption',
      'the T1 base pairing test',
      'Known limits, by the owner\'s ruling that the test covers',
      'would stand for good (guardrails-audit item 8).',
      'coverage gate trips lint (audit §2.3 rec 2a).',
      '# COMMITTED (design §5.8 / Path B) — like',
      'the barrel is the fix (§5.5).',
      'Store releases are the default path (§10.3);',
    ];
    for (const line of lines) expect(findings('x', line)).toEqual([`x:1: ${line}`]);
    for (const line of [
      'no line height below 1.5 (`portfolio/rules/i18n.md`)',
      '"hash": "xQPD-9aB"',
      'binds a Cloudflare (D1) database',
      'the hash "s8t2uPkAHD-T1-Jj"',
      'a page per shipped language, some hundreds at tier 3',
      'the owner of the token, its owner',
      'nosemgrep: javascript.lang.security.audit.path-traversal',
      'reads the weight as RFC 9110 §12.4.2 does',
      'a range (`portfolio/rules/i18n.md` §4.1) here',
      'the path B takes, or the T10 row',
      'returns 404 (§5) on miss',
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
