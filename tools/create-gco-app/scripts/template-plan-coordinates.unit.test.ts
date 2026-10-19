/**
 * Every file under `templates/` lands in a generated app's own source, and every
 * reusable workflow and composite action under devkit's `.github/` is read by
 * the maintainer of a calling repository. Neither reader has a devkit plan to
 * look a coordinate up in. A decision id, a plan document or a plan label there
 * points at nothing, so none may appear: the comment states the reason, or
 * names the wiki rule (`portfolio/rules/documentation.md` §6). A standing wiki
 * page (`rules/`, `how-to/`, `overview/`) or a published standard is citable;
 * a planning or notes document, its section numbers, its decision, finding and
 * step ids and its acceptance tier names are not.
 */

import { readdir, readFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

const TEMPLATES = path.resolve(fileURLToPath(import.meta.url), '../../templates');
const REPO = path.resolve(fileURLToPath(import.meta.url), '../../../..');

const PLAN_COORDINATES: readonly RegExp[] = [
  /\bPD-[0-9]+\b/,
  /decisions\.md/,
  /phase-[0-9]+-[a-z]/,
  /\bplan\.md\b/,
  /scaffolder-audit/,
  /\bS4 probe\b/,
  /plan step [0-9]/,
  /\(S[0-9]+(?:, ?S[0-9]+)*\)/,
  /\b[Pp]hase [0-9]+\b/,
  // A decision id, never the Cloudflare database (`(D1)`).
  /\((?!D1\))D[0-9]+(?:[–-]D?[0-9]+)?(?:, ?D[0-9]+)*\)/,
  /\bD[0-9]{2,}\b/,
  /\b[Dd]esign §/,
  /\bdesign\.md\b/,
  /\b[Dd]esign [0-9]+\.[0-9]+/,
  /\b[Dd]esign principles? [0-9]+/,
  /\b[Dd]ecisions? [0-9]+\b/,
  /\bplanning\//,
  /\bnotes\/[0-9]{4}\//,
  /\(F[0-9]+(?:, ?F[0-9]+)*\)/,
  /\bfindings? F[0-9]+\b/,
  // An acceptance tier name: followed by what it names, or alone in parentheses.
  // A type parameter or a local (`a: T1): T1`, `const T0 =`) is neither.
  /(?<![\w-])[Tt][0-3] (?:exemptions?|base|gates?|tiers?|rows?|suites?|tests?|checks?)\b/,
  /\(T[0-3](?:[,/] ?T[0-3])*\)/,
  /\bacceptance tier\b/,
  /\bowner(?:'s)? rul(?:ing|ed)\b/,
  /\bper the owner\b/,
  /\b(?:scaffolder|guardrails)-audit\b/,
  /\baudit(?:\.md)?,? (?:§|item [0-9]|rec [0-9])/,
  /\brec [0-9]+[a-z]?\b/,
  /\bPath [A-Z]\b/,
];

/**
 * A document whose decimal sections are citable: a member's standing wiki page
 * (`portfolio/rules/i18n.md`, never a plan-relative `../overview/arch.md`) or a
 * published standard.
 */
const STANDING_DOCUMENT = new RegExp(
  [
    String.raw`(?<![\w./-])[a-z][\w-]*/(?:rules|how-to|overview)/[\w./-]*\.md`,
    String.raw`\bRFC ?[0-9]+`,
    String.raw`\bECMA-[0-9]+`,
    String.raw`\bISO(?:/IEC)?[ -]?[0-9]+(?:-[0-9]+)?(?::[0-9]{4})?`,
    String.raw`\bWCAG(?: [0-9.]+)?`,
    String.raw`\bUAX ?#?[0-9]+`,
    String.raw`\b(?:CLDR )?(?:UTS|TR) ?#?[0-9]+`,
    String.raw`\bWHATWG(?: [A-Z][A-Za-z]*)?`,
    String.raw`\bIEEE(?: Std)? ?[0-9]+(?:\.[0-9]+)?(?:-[0-9]+)?`,
  ].join('|'),
);
const DECIMAL_SECTION = /§ ?[0-9]+\.[0-9]+/;
const CITED_SECTION = new RegExp(`(?:${STANDING_DOCUMENT.source})[\`'")\\s]*§ ?[0-9]+\\.[0-9]+`);
const ENDS_WITH_DOCUMENT = new RegExp(`(?:${STANDING_DOCUMENT.source})[\`'")]*\\s*$`);
const BEGINS_WITH_SECTION = /^\s*(?:\/\/|#|\*|\/\*)?\s*\(?§ ?[0-9]+\.[0-9]+/;

/**
 * A decimal section (`§5.12`, `§ 5.5`) belongs to a plan unless it directly
 * follows a standing document on its line, or opens a line wrapped from one
 * that ends with the document.
 */
function planSection(previous: string, line: string): boolean {
  let rest = line.replace(new RegExp(CITED_SECTION.source, 'g'), '');
  if (ENDS_WITH_DOCUMENT.test(previous)) rest = rest.replace(BEGINS_WITH_SECTION, '');
  return DECIMAL_SECTION.test(rest);
}

/** `file:line: text` for each line of `text` that carries a plan coordinate. */
function findings(file: string, text: string): string[] {
  const lines = text.split('\n');
  return lines.flatMap((line, index) =>
    PLAN_COORDINATES.some((pattern) => pattern.test(line)) || planSection(lines[index - 1] ?? '', line)
      ? [`${file}:${index + 1}: ${line.trim()}`]
      : [],
  );
}

/** Every text file under `root` that `keep` admits, POSIX-relative to `base`; a file holding a NUL byte is binary and skipped. */
async function texts(
  root: string,
  base: string,
  keep: (relative: string) => boolean = () => true,
): Promise<{ file: string; text: string }[]> {
  const found: { file: string; text: string }[] = [];
  async function walk(dir: string): Promise<void> {
    for (const entry of await readdir(dir, { withFileTypes: true })) {
      const abs = path.join(dir, entry.name);
      if (entry.isDirectory()) {
        if (entry.name === 'node_modules') continue;
        await walk(abs);
      } else if (entry.isFile()) {
        const file = path.relative(base, abs).split(path.sep).join('/');
        if (!keep(file)) continue;
        const bytes = await readFile(abs);
        if (bytes.includes(0)) continue;
        found.push({ file, text: bytes.toString('utf8') });
      }
    }
  }
  await walk(root);
  return found;
}

describe('shipped text carries no plan coordinate', () => {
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
      "Known limits, by the owner's ruling that the test covers",
      'would stand for good (guardrails-audit item 8).',
      'coverage gate trips lint (audit §2.3 rec 2a).',
      '# COMMITTED (design §5.8 / Path B) — like',
      'the barrel is the fix (§5.5).',
      'Store releases are the default path (§10.3);',
      'genuinely portfolio-wide rule appears, revisit decision 4 (config distribution).',
      'measured in results.md §3.1 on scaffold B2',
      'the contract (rfc.md §2.4) requires it',
      'see devkit/notes/2026/10/x.md',
      'the toolkit fix for finding F11',
      'would stand for good (guardrails audit item 8).',
      'trips lint instead (rec 2a).',
      'the barrel is the fix (§ 5.5).',
      'see design 5.12 for the rationale',
      'mainstream routes only, per the owner',
      'the t3 gate covers SSR pages',
      'proven served by acceptance tier 3',
      'Shared jest-expo base (design principle 5 — thin, leans on the preset).',
      'doors, not a network (D79–D82)',
      'one runner per box (D7)',
      'as D16 requires, the hub',
      'the edge contract (F11, F12) holds',
      'per language (S4, S5): the browser',
      'gated on (T3) only',
      'as portfolio/rules/git.md says, and plan §5.12 adds',
      'ISO 8601 dates (§5.3)',
      'RFC 9110 semantics; see §5.12 for our choice',
      'the layout (../overview/arch.md §5.2) holds',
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
      'function zip<T1, T2>(a: T1[], b: T2[]): [T1, T2][] {',
      'function first(a: T1): T1 {',
      'const T0 = performance.now();',
      '| T1 | T2 |',
      '// per ECMA-262 §7.1.4 ToNumber',
      'jobs: dependency-audit:',
      'the owner of a lock file, held by the owner process',
      'contrast as WCAG 2.2 §1.4.3 measures it',
      'segmented by UAX #29 §6.2 grapheme rules',
      'the plural rules of CLDR TR35 §5.1',
      'parsed as WHATWG HTML §13.2 says',
      'rounded as IEEE 754 §4.3 requires',
      'an H.264 stream (ISO/IEC 14496-10 §7.3.1)',
    ]) {
      expect(findings('x', line)).toEqual([]);
    }
    // A section wrapped onto the line after the document it belongs to.
    for (const text of [
      '// reads the weight as RFC 9110\n// §12.4.2 does: a weight that is',
      '// (`portfolio/rules/i18n.md`\n// §4.1) here',
      // A bare section that names its document on a nearby line (`split-around-token.ts`).
      ' * WHY NOT INLINE MARKUP: `portfolio/rules/i18n.md` §3 restricts message syntax to plain\n' +
        " * order cannot drift — which is the property §2's no-concatenation rule exists",
    ]) {
      expect(findings('x', text)).toEqual([]);
    }
    // A plan section on the line after a standing document is still a plan's.
    expect(findings('x', '// (`portfolio/rules/i18n.md`.\n// The barrel is the fix (§5.5).')).toEqual([
      'x:2: // The barrel is the fix (§5.5).',
    ]);
  });

  it('finds none in any template file', async () => {
    const found = await texts(TEMPLATES, TEMPLATES);
    expect(found.length).toBeGreaterThan(100);
    expect(found.flatMap(({ file, text }) => findings(file, text))).toEqual([]);
  });

  it("finds none in devkit's reusable workflows or composite actions", async () => {
    const github = path.join(REPO, '.github');
    const found = [
      ...(await texts(path.join(github, 'workflows'), REPO, (file) => /^\.github\/workflows\/gco-[^/]+\.ya?ml$/.test(file))),
      ...(await texts(path.join(github, 'actions'), REPO)),
    ];
    expect(found.length).toBeGreaterThan(20);
    expect(found.flatMap(({ file, text }) => findings(file, text))).toEqual([]);
  });
});
