/**
 * Code, tests, configs and docs outlive the plan that wrote them, and their
 * reader has no plan to look a coordinate up in. A decision id, a plan document,
 * a plan step or a pull request number given as the reason points at nothing, so
 * none may appear: the text states the reason, names the wiki rule, or points at
 * an open follow-up as `TODO(<repo>#N)` (`portfolio/rules/code-style.md` §3). A
 * standing wiki page (`rules/`, `how-to/`, `overview/`) or a published standard
 * is citable; a planning or notes document, its section numbers, its decision,
 * finding and step ids and its acceptance tier names are not.
 *
 * Every file under `templates/` lands in a generated app's own source, and every
 * product executes devkit's reusable workflows (`.github/workflows/gco-*.yml`)
 * and composite actions (`.github/actions/**`) through the moving `v1` tag.
 * devkit's own workflows (`.github/workflows/devkit-*.yml`) sit beside them and
 * are read by whoever copies a reusable's pattern from one. Those trees are held
 * to a stricter set of shapes than the rest of the repository.
 */

import { execFileSync } from 'node:child_process';
import { readdir, readFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

const TEMPLATES = path.resolve(fileURLToPath(import.meta.url), '../../templates');
const REPOSITORY = path.resolve(fileURLToPath(import.meta.url), '../../../..');

const PLAN_COORDINATES: readonly RegExp[] = [
  /\bPD-[0-9]+\b/,
  /decisions\.md/,
  /phase-[0-9]+-[a-z]/,
  /\bplan\.md\b/,
  /scaffolder-audit/,
  /\bS4 probe\b/,
  // A plan step, its phase lettered or not (`step 5.11`, `step 39a.2`, `(6b.2, 6b.3)`). The plural is
  // caught only lettered: a job's `steps 0.5` is a real line.
  /\b[Ss]tep [0-9]+[a-z]?\.[0-9]+/,
  /\b[Ss]teps [0-9]+[a-z]\.[0-9]+/,
  /\([0-9]+[a-z]\.[0-9]+(?:, ?[0-9]+[a-z]?\.[0-9]+)*\)/,
  /\bDoD [0-9]+\.[0-9]+/,
  // A probe id, never the AWS service (`(S3)`).
  /\((?!S3\))S[0-9]+(?:, ?S[0-9]+)*\)/,
  /\b[Pp]hases? [0-9]+[a-z]?\b/,
  // A decision id, never the Cloudflare database (`(D1)`).
  /\((?!D1\))D[0-9]+(?:[–-]D?[0-9]+)?(?:, ?D[0-9]+)*\)/,
  // A bare decision id (`as D5 requires`, `D2–D5`, `plan, D6`, `D6: …`), never the
  // Cloudflare database (`D1`) nor a hex colour, URL segment or id (`#D12345`).
  /(?<![\w/=#@.:-])D(?!1(?![0-9]))[0-9]{1,3}(?![\w/.-])/,
  /\b[Dd]esign §/,
  /\bdesign\.md\b/,
  /\b[Dd]esign [0-9]+\.[0-9]+/,
  /\b[Dd]esign principles? [0-9]+/,
  /\b[Dd]ecisions? [0-9]+\b/,
  /\bplanning\//,
  /\bnotes\/[0-9]{4}\//,
  /\(F[0-9]+(?:, ?F[0-9]+)*\)/,
  /\bfindings? F[0-9]+\b/,
  /\bowner(?:'s)? rul(?:ing|ed)\b/,
  /\bper the owner\b/,
  /\b(?:scaffolder|guardrails)-audit\b/,
  /\baudit(?:\.md)?,? (?:§|item [0-9]|rec [0-9])/,
  /\brec [0-9]+[a-z]?\b/,
  /\bPath [A-Z]\b/,
  // A decision id with a hyphen (`(DA-3)`, `DA-1:`, `DA-7's`, `(A-4)`, `DE-13`), never
  // an elliptic curve (`P-256`).
  /(?<![\w/=#@.:-])(?!P-(?:224|256|384|521)\b)[A-Z]{1,2}-[0-9]{1,3}(?![\w/.-])/,
  // An RFC's own decision or section (`RFC D4`, `RFC §8.1`), never a published RFC (`RFC 9110`).
  /\bRFC (?:D[0-9]|§)/,
  /\bDO plan\b/,
  // A plan named with its phase, section or decision (`hub host plan 58`, `plan 6.6/6.7`, `plan, D1`).
  /\bplan [0-9]+[a-z]?\b/,
  /\bplan, D[0-9]+\b/,
  /\bplan run's evidence\b/,
  // A plan step with a lettered part (`13.6(b)`).
  /\b[0-9]+\.[0-9]+\([a-z]\)/,
  // A pull request as the reason (`PR #118`, `PR 1595`, `PRs #599 and #580`); an open follow-up cites its issue.
  /\bPRs? #?[0-9]+\b/,
];

/**
 * An acceptance tier name (`T0`–`T3`) in prose. Templates and the reusables are scanned for it; the rest of the
 * repository is not, because there `T0` is a clock constant (`toBe(T0)`, `T0 + 60 * MINUTE`) and `T1` a case label.
 */
const TIER_NAMES: readonly RegExp[] = [
  // After a lowercase word (`a documented T3`, `by T3.`, `the T1` at a line's end, `tiers T0–T3`) or in
  // parentheses. A type parameter or a local (`a: T1): T1`, `const T0 =`, `| T1 |`) follows punctuation, a
  // declaration keyword or an operator instead.
  /(?<=\b(?!(?:const|let|var|type|extends|keyof|typeof|infer|new|as|is|template)\b)[a-z]+ )T[0-3](?![\w-])(?!\s*[=:<[(])(?! (?:type|parameter)\b)/,
  /\((?:see )?T[0-3](?:[,/–-] ?T[0-3])*\)/,
  /(?<![\w-])T[0-3]-only\b/,
  /(?<![\w-])[Tt][0-3] (?:exemptions?|base|gates?|tiers?|rows?|suites?|tests?|checks?)\b/,
  /\bacceptance tier\b/,
];

/**
 * Shapes that hold in every scanned tree, templates included.
 */
const TEMPLATE_COORDINATES: readonly RegExp[] = [
  ...PLAN_COORDINATES,
  ...TIER_NAMES,
  // A lettered step (`5.12a`, `(5.9b)`, `5.8a's`), never a semver (`5.12.0`) nor a
  // ratio or unit (`1.5x`, `2.5s`, `0.5ms`).
  /(?<![\w./-])[0-9]+\.[0-9]+[a-f](?![\w.-])/,
  // A step number in capitals or naming what it built (`STEP 5.5 — RECORD`, `the 5.10 guard`).
  /\bSTEP [0-9]+\.[0-9]+/,
  /\bthe [0-9]+\.[0-9]+[a-f]? (?:guard|gate|check|step|rule)\b/,
  // A plan's numbered section by document (`the plan's §5`, `design doc's §5`, `rfc.md §5`).
  /\b(?:plan|design doc)(?:'s)? §/,
  /\brfc\.md\b/,
  // A bare finding, gap or tier id that does the arguing (`F11 says`, `T3 covers it`).
  /(?<![\w-])[FGT][0-9]+ (?:says|covers|requires|holds|decides|decided)\b/,
  /\(G[0-9]+(?:, ?G[0-9]+)*\)/,
  /\bowner decided\b/,
  /\b(?:PARK|STATE)\.md\b/,
  // Transition narration naming a plan phase (`The label-consolidation phase retired it`).
  /\bphase (?:retired|replaced|removed|renamed|added|introduced)\b/,
];

/**
 * Every workflow and composite action adds two shapes that templates are
 * scanned without, because the template tree holds what they cannot tell from a
 * coordinate: a requirement id collides with the rule table that names its rows
 * `R1`–`R5` (`components/mobile/tools/expo-catalog.mjs` and its tests), and a
 * step number in parentheses with a Go version (`(1.26)` in
 * `databases/postgres/Dockerfile.eta`).
 */
const REUSABLE_COORDINATES: readonly RegExp[] = [
  ...TEMPLATE_COORDINATES,
  // A requirement id, never Cloudflare R2 (`R2`), Android's shrinker (`R8`) nor an id
  // inside a word or path.
  /(?<![\w/=#@.:-])R(?![28](?![0-9]))[0-9]{1,3}(?![\w/.-])/,
  // A step number standing alone in parentheses (`ROUTING EVIDENCE (5.9)`), never a
  // measurement (`(1320.5)`) nor a three-part version (`(e.g., 1.0.0)`). A two-part
  // version (`(1.26)`) has the same shape and is caught.
  /(?<![\w.])\([0-9]{1,2}\.[0-9]{1,2}[a-f]?\)/,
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
    String.raw`\bBCP ?[0-9]+`,
    String.raw`\bYAML [0-9]+\.[0-9]+`,
  ].join('|'),
);
const DECIMAL_SECTION = /§ ?[0-9]+\.[0-9]+/;
/** The document, then its sections: `… §4.1`, `… (§4.1)`, `…, §15.5.1`, `… §4.1 and §4.3`, `… §4.1, §4.2`. */
const CITED_SECTION = new RegExp(
  `(?:${STANDING_DOCUMENT.source})[\`'"(),\\s]*§§? ?[0-9]+(?:\\.[0-9]+)*(?:(?:[–-]|,|,? and|,? or)\\s*(?:§ ?)?[0-9]+(?:\\.[0-9]+)*)*`,
);
const ENDS_WITH_DOCUMENT = new RegExp(`(?:${STANDING_DOCUMENT.source})[\`'"),;:]*\\s*$`);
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
function findings(
  file: string,
  text: string,
  patterns: readonly RegExp[] = PLAN_COORDINATES,
): string[] {
  const lines = text.split('\n');
  return lines.flatMap((line, index) =>
    patterns.some((pattern) => pattern.test(line)) || planSection(lines[index - 1] ?? '', line)
      ? [`${file}:${index + 1}: ${line.trim()}`]
      : [],
  );
}

interface Text {
  file: string;
  text: string;
}

/**
 * Every text file under `root`, POSIX-relative to `base`; a file holding a NUL
 * byte is binary and skipped.
 */
async function textsUnder(root: string, base: string): Promise<Text[]> {
  const found: Text[] = [];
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
          file: path.relative(base, abs).split(path.sep).join('/'),
          text: bytes.toString('utf8'),
        });
      }
    }
  }
  await walk(root);
  return found;
}

/** Every text file under `templates/`, relative to it. */
function templateTexts(): Promise<Text[]> {
  return textsUnder(TEMPLATES, TEMPLATES);
}

/**
 * Every flat workflow, reusable or devkit's own (subdirectories are not
 * permitted), and every file of every composite action, relative to the
 * repository root.
 */
async function reusableTexts(): Promise<Text[]> {
  const workflows = path.join(REPOSITORY, '.github/workflows');
  const flat = (await readdir(workflows, { withFileTypes: true })).filter(
    (entry) => entry.isFile() && entry.name.endsWith('.yml'),
  );
  const reusables = await Promise.all(
    flat.map(async (entry) => ({
      file: `.github/workflows/${entry.name}`,
      text: await readFile(path.join(workflows, entry.name), 'utf8'),
    })),
  );
  return [
    ...reusables,
    ...(await textsUnder(path.join(REPOSITORY, '.github/actions'), REPOSITORY)),
  ];
}

/**
 * Tracked paths the durable scan leaves out, each for a reason:
 * - `templates/`, `.github/workflows/` and `.github/actions/` have their own,
 *   stricter scans above;
 * - release history (`CHANGELOG.md`) and lockfiles record what happened;
 * - the acceptance inventory is generated from test names, which are scanned
 *   where they are written;
 * - a fixture copied verbatim from another repository is that repository's
 *   text, kept as data;
 * - this file, whose examples are the coordinates it looks for.
 */
const NOT_DURABLE: readonly RegExp[] = [
  /^tools\/create-gco-app\/templates\//,
  /^\.github\/(?:workflows|actions)\//,
  /(?:^|\/)CHANGELOG\.md$/,
  /(?:^|\/)(?:pnpm-lock\.yaml|package-lock\.json|go\.sum)$/,
  /^tools\/create-gco-app\/acceptance\/inventory\//,
  /^tools\/create-gco-app\/acceptance\/fixtures\/ledger-firing\/gco-wiki\.osv-scanner\.toml$/,
  /^tools\/create-gco-app\/scripts\/plan-coordinates\.unit\.test\.ts$/,
];

/** Roots that still carry plan citations. TODO(gco-devkit#1903): sweep each and drop it from this list. */
const NOT_YET_SWEPT: readonly string[] = [
  'packages/agent/',
  'packages/agent-claude/',
  'packages/agent-codex/',
  'packages/agent-pi/',
  'packages/i18n/',
  'packages/issues/',
  'packages/llm/',
  'tools/i18n-cli/',
  'tools/media-lab/',
];

/**
 * Every other tracked text file in the repository: sources, tests, configs,
 * READMEs and docs, relative to the repository root.
 */
async function durableTexts(): Promise<Text[]> {
  const tracked = execFileSync('git', ['ls-files', '-z'], { cwd: REPOSITORY, encoding: 'utf8' })
    .split('\0')
    .filter(
      (file) =>
        file !== '' &&
        !NOT_DURABLE.some((pattern) => pattern.test(file)) &&
        !NOT_YET_SWEPT.some((root) => file.startsWith(root)),
    );
  const texts = await Promise.all(
    tracked.map(async (file) => {
      const bytes = await readFile(path.join(REPOSITORY, file));
      return bytes.includes(0) ? [] : [{ file, text: bytes.toString('utf8') }];
    }),
  );
  return texts.flat();
}

describe('devkit carries no plan coordinate', () => {
  it('finds each coordinate shape in a line that holds it', () => {
    const lines = [
      'a floor (PD-253) here',
      'see decisions.md §6',
      '(phase-11-scaffolder.md "Build asserts")',
      'the plan.md step',
      'scaffolder-audit G11',
      'The S4 probe: per language',
      '(plan step 5.11)',
      'registered by step 39a.2 with its callers',
      'a refused hunk leaves both files alone (6b.2).',
      'REGISTERED by Phase 39a with its callers',
      'the full names (hub host plan 13.1) as data',
      "a rotation's verify (hub host plan 58): for each",
      'the routes on `main` (reusable production deploy plan, D1)',
      'read after merge, by the DoD 6.7 re-runs',
      'registered by steps 39a.2 and 39a.3',
      'leaves both files alone (6b.2, 6b.3).',
      'Probe (S4): the browser',
      'from Phase 2 of the plan',
      '  # Daily. This is the gate Phases 4 and 5 lean on: a migration that half-lands surfaces the',
      'the hub runs (D16): `healthcheck`',
      'Fixed `co.galanov` root (design §5.9); org is',
      'is left un-re-registered. Design §5.2.',
      'see design.md for the options',
      'devkit/planning/2026/07/x/design.md',
      'shares `edge.yaml` (F11). The toolkit',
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
      'Shared jest-expo base (design principle 5 — thin, leans on the preset).',
      'doors, not a network (D79–D82)',
      'one runner per box (D7)',
      'as D16 requires, the hub',
      'the edge contract (F11, F12) holds',
      'per language (S4, S5): the browser',
      'as portfolio/rules/git.md says, and plan §5.12 adds',
      'ISO 8601 dates (§5.3)',
      'RFC 9110 semantics; see §5.12 for our choice',
      'the layout (../overview/arch.md §5.2) holds',
      "      # Narrowed to what step 3.2 measured. `permission-*` inputs are the action's kebab-case",
      ' * The route guard (reusable production deploy plan, D2, D4, D5).',
      '    # D6: the version wrangler uploaded must be the one the deployment routes at 100%.',
      'as D5 requires, refuse custom domains',
      'the decisions D2–D5 hold',
      'the adapter maps the binding (RFC D4)',
      'a service owns its schemas (RFC §8.1)',
      'decision 82 of the DO plan',
      "durations-sources.tsv in the plan run's evidence",
      'until hub plan step 13.6(b), which dropped it',
      'PR #118: zero check-runs',
      'release PRs #599 and #580 merged seconds apart',
    ];
    for (const line of lines) expect(findings('x', line)).toEqual([`x:1: ${line.trim()}`]);
    // Tier names, which only templates and the reusables are scanned for.
    for (const line of [
      '`performance:lighthouse` is a documented T3 exemption',
      'the T1 base pairing test',
      'the t3 gate covers SSR pages',
      'proven served by acceptance tier 3',
      'gated on (T3) only',
      ' * `performance:lighthouse` is a documented T3 positive-and-no-op exemption with',
      '// for them to read: the run says so and collects none. SSR pages are proven served, in workerd, by T3.',
      'covered by T1/T2.',
      'the T1 pairing test',
      '(see T3)',
      '(T0–T3)',
      'tiers T0–T3',
      'the T3-only exemption',
    ]) {
      expect(findings('x', line, TEMPLATE_COORDINATES)).toEqual([`x:1: ${line.trim()}`]);
      expect(findings('x', line)).toEqual([]);
    }
    for (const line of [
      'no line height below 1.5 (`portfolio/rules/i18n.md`)',
      '"hash": "xQPD-9aB"',
      'binds a Cloudflare (D1) database',
      'reads the weight as RFC 9110 does',
      'the PRNG seed and the PR body',
      'the paid plan costs 5.00 USD',
      "the job's other steps 0.5 seconds in",
      'expect(await alarmOf(stub)).toBe(T0);',
      'return T0 + 60 * MINUTE;',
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
      '`portfolio/rules/i18n.md` §4.1 and §4.3',
      '(`portfolio/rules/i18n.md` §4.1, §4.2)',
      'see portfolio/rules/i18n.md (§4.1)',
      'RFC 9110, §15.5.1, says',
      'BCP 47 §2.2.1 subtags',
      'YAML 1.2 §6.8.1 directives',
      '`portfolio/rules/i18n.md` §§4.1–4.3',
      'color: #D12345;',
      'https://example.com/D12345/x',
      "uuid 'a1b2-D1234'",
      'the S3 bucket (S3)',
      'a D1 database binding (D1)',
      'the T1 type parameter',
      ' * @template T1 the left element',
    ]) {
      expect(findings('x', line)).toEqual([]);
    }
    // A section wrapped onto the line after the document it belongs to.
    for (const text of [
      '// reads the weight as RFC 9110\n// §12.4.2 does: a weight that is',
      '// (`portfolio/rules/i18n.md`\n// §4.1) here',
      '# see portfolio/rules/mobile/testing.md,\n# §4.1 says',
      // A bare section that names its document on a nearby line (`split-around-token.ts`).
      ' * WHY NOT INLINE MARKUP: `portfolio/rules/i18n.md` §3 restricts message syntax to plain\n' +
        " * order cannot drift — which is the property §2's no-concatenation rule exists",
    ]) {
      expect(findings('x', text)).toEqual([]);
    }
    // A tier name at a line's end, wrapped from what it names (`.lighthouserc.cjs.eta`).
    expect(
      findings(
        'x',
        ' * no negative case, so no acceptance row reddens on a wrong URL here — the T1\n' +
          ' * base pairing test',
        TEMPLATE_COORDINATES,
      ),
    ).toEqual([
      'x:1: * no negative case, so no acceptance row reddens on a wrong URL here — the T1',
    ]);
    // A plan section on the line after a standing document is still a plan's.
    expect(
      findings('x', '// (`portfolio/rules/i18n.md`.\n// The barrel is the fix (§5.5).'),
    ).toEqual(['x:2: // The barrel is the fix (§5.5).']);
  });

  it('finds the shapes the reusables carried, and none of their neighbours', () => {
    for (const line of [
      '    #   intermittently (DA-3). Revisitable once the band assertion below has',
      'DA-1: the image is pinned',
      "      # DA-7's criterion is the credential's write reach",
      '# Step 5.12b. Keyed per `devkit/rules/reusable-workflows.md` §8 as amended by 5.12a:',
      '# Keyed on `website-path` as well as the ref (§8, as amended by 5.12a). Inside a called',
      "      # The built-in token's reach is NOT echoed here (5.9b): the runner already emits it",
      '      # ROUTING EVIDENCE (5.9) — first step, and it prints to the LOG before it touches the',
      '      # STEP 5.5 — RECORD the MEASURING MACHINE, not only the measurement.',
      "      # the 5.10 guard's token rule reads `permissions:` only, so NOTHING gates a fleet-routed job",
      '      #   `docker/setup-qemu-action` before buildx, so the declaration is satisfied (5.3a).',
      '    #   The workflow-level block grants `contents: write` (DE-13). No organisation secret is',
      "      # 5.8a's explicit mapping bounds.",
      '#   - Tags (R13): `vX.Y.Z-amd64` and `vX.Y.Z-arm64` per platform, the exact',
      '  Push one image to GHCR under R13: refuse an exact tag that already exists',
      '          # A database package first: it has a package.json too (hub host plan 6.6).',
      '      # R13 (hub host plan 6.7): the composite refuses an exact tag',
      '      # `threat-model.md` §9 (A-4) lists this key among the secrets',
      '    # An environment declaration with no protection rules (reusable production deploy plan, D9).',
      ' * Verifies a deployed site (reusable production deploy plan, D6 and D7). Every check runs,',
      '# Reusable production deploy plan, D2, D4, D5. `deploy-workers` runs the same check',
      '      # D7: production always verifies, so a deploy with no site to verify is refused here,',
      'the contract is in rfc.md §5',
      "as the plan's §5 says",
      "the design doc's §5 settles it",
      'F11 says the edge owns it',
      'the gap closes (G11) here',
      'T3 covers it',
      'the owner decided to keep it',
      'recorded in PARK.md',
      'see STATE.md for the queue',
      '// The label-consolidation phase retired it, and renaming it would have re-created a',
    ]) {
      expect(findings('x', line, REUSABLE_COORDINATES)).toEqual([`x:1: ${line.trim()}`]);
    }
    for (const line of [
      ' * @template T1 the left element',
      '# Keyed per `devkit/rules/reusable-workflows.md` §8: a caller makes one call per app',
      '        uses: pnpm/action-setup@v5.12.0',
      'version: 5.12.0',
      '# QEMU at 5-20x, or 1.5x under Rosetta',
      'timeout of 2.5s, or 0.5ms per call',
      'binds a Cloudflare R2 bucket',
      'uploads to R2: the bucket is private',
      'the plan step runs `pnpm exec playwright install --dry-run`',
      '        id: plan',
      "      if: steps.plan.outputs.amd64 == 'true'",
      'utf-8 text, UTF-8 output',
      'the build phase runs first',
      'the owner of the token decides',
      'linux/amd64,linux/arm64',
      'sha256:4f334c95',
      '# BAND_LO=1200 sits just under the observed min (1320.5) — a floor near the data',
      '# AGP floor, not a ceiling — RN 0.86 builds with AGP 8.12 (see',
      "#   the job's other steps 0.5; wrangler reader install 2; route guard 1 per declared",
      "description: 'Released version to deploy (e.g., 1.0.0). Must match an existing GHCR image.'",
      "# Liveness is H1 (a `gco-doctor` conformance rule) plus H2 (this job's own detection)",
      'minified by R8 in a release build',
      'R8 full mode strips the unused classes',
      'an ECDSA P-256 key, or P-384',
      'signed with ES256 over P-521',
    ]) {
      expect(findings('x', line, REUSABLE_COORDINATES)).toEqual([]);
    }
    // The shapes templates are scanned without, on the template lines they collide with.
    for (const line of [
      "    rule: 'R1',",
      "# Same Go toolchain as the go component's Dockerfile and dependencies/go/go.mod (1.26),",
    ]) {
      expect(findings('x', line, TEMPLATE_COORDINATES)).toEqual([]);
      expect(findings('x', line, REUSABLE_COORDINATES)).toEqual([`x:1: ${line.trim()}`]);
    }
    // The shapes templates share, on the template line they carried.
    expect(
      findings(
        'x',
        '    #   block above would pin this job under DE-13 in any case.',
        TEMPLATE_COORDINATES,
      ),
    ).toEqual(['x:1: #   block above would pin this job under DE-13 in any case.']);
  });

  it('finds none in any template file', async () => {
    const texts = await templateTexts();
    expect(texts.length).toBeGreaterThan(100);
    expect(texts.flatMap(({ file, text }) => findings(file, text, TEMPLATE_COORDINATES))).toEqual(
      [],
    );
  });

  it('finds none in any workflow or composite action', async () => {
    const texts = await reusableTexts();
    expect(
      texts.filter(({ file }) => file.startsWith('.github/workflows/gco-')).length,
    ).toBeGreaterThan(20);
    expect(
      texts.filter(({ file }) => file.startsWith('.github/workflows/devkit-')).length,
    ).toBeGreaterThan(5);
    expect(texts.filter(({ file }) => file.startsWith('.github/actions/')).length).toBeGreaterThan(
      20,
    );
    expect(texts.flatMap(({ file, text }) => findings(file, text, REUSABLE_COORDINATES))).toEqual(
      [],
    );
  });

  it('finds none in any other durable file', async () => {
    const texts = await durableTexts();
    for (const root of ['tools/create-gco-app/src/', 'packages/do-scheduler/', 'configs/']) {
      expect(texts.some(({ file }) => file.startsWith(root)), root).toBe(true);
    }
    expect(texts.flatMap(({ file, text }) => findings(file, text))).toEqual([]);
  });
});
