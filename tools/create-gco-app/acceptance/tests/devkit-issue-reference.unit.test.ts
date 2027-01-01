/**
 * UNIT — the `Issue Reference` required check: the script's own logic, the shape of the
 * reusable and composite action that deliver it, and the caller shape that pins its
 * context name.
 *
 * WHY THIS IS A UNIT TEST AND NOT AN ACCEPTANCE ONE. Nothing here generates, installs or
 * reads a scaffold. Every assertion either reads `DEVKIT_ROOT` — devkit's own
 * `.github/**` — or exercises the check script against an inlined string. Per
 * `devkit/rules/acceptance-suite.md` §6, a test that never reads a generated scaffold
 * belongs in a `*.unit.test.ts`, where the default `pnpm test` gates it on every PR.
 *
 * `harness/devkit-root.js` is imported DIRECTLY, never through `harness/index.js`: the
 * barrel pulls `capabilities`, `shared-scaffolds` and `live-stack` into the default
 * `pnpm test` graph, under a run that declares no `GCO_ACCEPTANCE_CAPS`.
 *
 * WHY THE SCRIPT'S OWN TESTS LIVE HERE. The script lives in gco-devkit so that the pull
 * request being judged cannot supply it: a repo-local script is checked out from the pull
 * request's own head, so a pull request editing the check would be graded by its own edit.
 * A moved script whose tests stayed behind is an untested merge gate in every repository
 * that requires it, so the whole suite moved with it — ported from `gco-portfolio`'s
 * `tests/pr-issue-reference.test.mjs`, which is deleted when that repository converts to a
 * thin caller. Two copies of this script with one copy of its tests is exactly the drift
 * class this portfolio tracks.
 *
 * The script is loaded through a computed `import()` rather than a static specifier: it is
 * a dependency-free `.mjs` that deliberately sits outside every package's TypeScript
 * graph, and giving it a `.d.ts` would put a build artefact between a required check and
 * the code it runs.
 */

import { readFile, readdir } from 'node:fs/promises';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

import { loadSchema } from '@galanov-and-co/issues';
import { parse as parseYaml } from 'yaml';
import { describe, expect, it } from 'vitest';

import { DEVKIT_ROOT, PACKAGE_ROOT } from '../harness/devkit-root.js';
import { asRecord } from '../harness/reusable-contract.js';

const ACTION_DIR = path.join(DEVKIT_ROOT, '.github/actions/pr-issue-reference');
const SCRIPT = path.join(ACTION_DIR, 'pr-issue-reference.mjs');
const REUSABLE = path.join(DEVKIT_ROOT, '.github/workflows/gco-issue-reference.yml');
const WORKFLOWS = path.join(DEVKIT_ROOT, '.github/workflows');
const WORKFLOW_TEMPLATES = path.join(PACKAGE_ROOT, 'templates/.github/workflows');

/**
 * The required status-check context, in full. GitHub composes a reusable-caller check's
 * context as `<caller job id> / <reusable job name>`, so both halves are pinned: the
 * caller job id `issue-reference` and the reusable job name `Issue Reference`.
 *
 * This one string is the context every portfolio repository is to require. Which
 * repositories have registered it is live config, recorded in
 * `tools/gh-repo-config/required-checks.json` — never inferred from here. Renaming either
 * half silently un-requires the check in every repository that has, which is why both
 * halves are asserted below.
 */
const CALLER_JOB_ID = 'issue-reference';
const REUSABLE_JOB_NAME = 'Issue Reference';
const CONTEXT = `${CALLER_JOB_ID} / ${REUSABLE_JOB_NAME}`;

/** The reference every thin caller uses. Rule §5: `@v1`, one `uses:` job, no logic. */
const REUSABLE_REF =
  'galanov-and-co/gco-devkit/.github/workflows/gco-issue-reference.yml@v1';

/**
 * The trigger types a caller must declare. `workflow_call` cannot declare
 * `on.pull_request.types`, so the list lives in each caller and nothing in the reusable
 * can enforce it at runtime — which is why it is enforced here instead.
 *
 * `edited` is what re-runs the check after the author adds the missing `Closes` line;
 * `labeled` / `unlabeled` are what make the `no-issue` and `bot` escapes take effect when a
 * label is applied by hand — each bot applies `bot` at creation, so its own pull request
 * never depends on a re-trigger. Drop either and
 * the remedy for a red check never re-triggers it, which is how a required check gets
 * routed around rather than satisfied.
 */
const REQUIRED_TYPES = [
  'opened',
  'edited',
  'reopened',
  'synchronize',
  'labeled',
  'unlabeled',
];

// ── the script under test ───────────────────────────────────────────────────────

type Kind = 'closes' | 'refs' | 'bot' | 'no-issue' | 'none';
interface Verdict {
  readonly ok: boolean;
  readonly kind: Kind;
  readonly matches: string[];
  readonly botLabelOffBotBranch?: true;
  readonly headRefUnread?: true;
}
interface CheckModule {
  readonly EXIT_REFUSED: number;
  readonly NO_ISSUE_LABEL: string;
  readonly BOT_LABEL: string;
  readonly BOT_BRANCH_PREFIXES: readonly string[];
  readonly stripNonProse: (body?: unknown) => string;
  readonly classify: (pull?: { body?: string; labels?: unknown; headRef?: unknown }) => Verdict;
  readonly report: (options: {
    verdict: Verdict;
    baseRef: string;
    defaultBranch: string;
  }) => string[];
  readonly EXIT_UNREADABLE: number;
  readonly escapeCommandData: (value: unknown) => string;
  readonly main: (overrides: {
    env?: Record<string, string | undefined>;
    log?: (line?: unknown) => void;
    fetch?: (
      url: string,
      init?: { headers?: Record<string, string>; signal?: AbortSignal },
    ) => Promise<Response>;
    timeoutMs?: number;
  }) => Promise<number>;
}

const check = (await import(pathToFileURL(SCRIPT).href)) as CheckModule;
const {
  classify,
  stripNonProse,
  report,
  main,
  EXIT_REFUSED,
  EXIT_UNREADABLE,
  NO_ISSUE_LABEL,
  BOT_LABEL,
  BOT_BRANCH_PREFIXES,
  escapeCommandData,
} = check;

/** A head ref a bot pushes — the measured shape of a Renovate branch. */
const BOT_REF = 'renovate/vitest-4.x';

describe('classify — closing references', () => {
  it.each([
    ['Closes #12'],
    ['closes #12'],
    ['CLOSES #12'],
    ['Fixes #12'],
    ['Fixed #12'],
    ['Resolves #12'],
    ['Closes: #12'],
    ['Closes galanov-and-co/gco-wiki#12'],
    ['Closes https://github.com/galanov-and-co/gco-wiki/issues/12'],
    ['## Summary\n- a thing\n\nCloses #12, #13'],
  ])('accepts %s', (body) => {
    const verdict = classify({ body });
    expect(verdict.ok).toBe(true);
    expect(verdict.kind).toBe('closes');
  });

  it('reports every closing reference it found', () => {
    const verdict = classify({ body: 'Closes #12\nFixes galanov-and-co/nightale#4' });
    expect(verdict.matches).toHaveLength(2);
  });
});

describe('classify — the Refs escape', () => {
  it.each([['Refs galanov-and-co/gco-portfolio#22'], ['refs #22'], ['Ref: #22']])(
    'accepts %s without calling it a close',
    (body) => {
      const verdict = classify({ body });
      expect(verdict.ok).toBe(true);
      expect(verdict.kind).toBe('refs');
    },
  );

  it('prefers `closes` when a body carries both', () => {
    expect(classify({ body: 'Closes #1\nRefs #2' }).kind).toBe('closes');
  });
});

/**
 * The join between the schema and the check, which nothing else makes.
 *
 * `issue-schema.yaml` gives `no-issue` and `bot` the role `pr-check-exempt`, and `schema apply`
 * is what creates them in each repository — but the check reads two hardcoded string literals
 * and has no idea the role exists. Rename either label in the schema and apply it, and the
 * exemption stops working with every gate green: the schema is consistent, the check's own
 * tests assert its own literals, and no third thing compares them. This is that third thing.
 *
 * It lives in the TEST and not in the action, in the shape `writers.unit.test.ts` uses for the
 * writer vocabulary: the check stays a dependency-free `.mjs` with no import of this package,
 * and only the test holds both sides at once.
 */
describe('the schema and the check name the same exempting labels', () => {
  it('matches `pr-check-exempt`’s carriers against the check’s two constants', () => {
    const carriers = loadSchema()
      .labels.filter((label) => label.roles.includes('pr-check-exempt'))
      .map((label) => label.name);

    expect(carriers.length, 'no label carries `pr-check-exempt` — the comparison is vacuous').toBe(
      2,
    );
    expect([...carriers].sort()).toEqual([BOT_LABEL, NO_ISSUE_LABEL].sort());
  });
});

describe('classify — the no-issue label', () => {
  it('exempts a pull request carrying it', () => {
    const verdict = classify({ body: 'A typo fix.', labels: [NO_ISSUE_LABEL] });
    expect(verdict.ok).toBe(true);
    expect(verdict.kind).toBe('no-issue');
  });

  it('matches the label case-insensitively and ignores surrounding space', () => {
    expect(classify({ body: '', labels: ['  No-Issue '] }).ok).toBe(true);
  });

  it('is not satisfied by some other label', () => {
    expect(classify({ body: 'nothing here', labels: ['needs-decision'] }).ok).toBe(false);
  });
});

describe('classify — the bot label', () => {
  it('is a different label from the no-issue one', () => {
    expect(BOT_LABEL).toBe('bot');
    // Both literals, not just "these two differ": `undefined !== 'bot'` satisfies the
    // inequality on its own, so a constant that had been renamed out of existence would pass
    // this row. The schema declares both names and the store is created from it.
    expect(NO_ISSUE_LABEL).toBe('no-issue');
    expect(BOT_LABEL).not.toBe(NO_ISSUE_LABEL);
  });

  it('exempts a machine-authored pull request that names no issue', () => {
    // The measured shape of every Renovate / Dependabot / release-please body: no closing
    // keyword, no `Refs`, nothing issue-shaped at all.
    const verdict = classify({
      body: 'This PR contains the following updates:\n\n| Package | Type | Update |',
      labels: ['dependencies', BOT_LABEL],
      headRef: BOT_REF,
    });
    expect(verdict.ok).toBe(true);
    expect(verdict.kind).toBe('bot');
  });

  it('reports `bot`, not `no-issue` — the verdict must tell the two apart', () => {
    expect(classify({ body: '', labels: [BOT_LABEL], headRef: BOT_REF }).kind).toBe('bot');
    expect(classify({ body: '', labels: [NO_ISSUE_LABEL], headRef: BOT_REF }).kind).toBe(
      'no-issue',
    );
  });

  it('prefers `bot` over `no-issue` when a pull request somehow wears both', () => {
    expect(classify({ body: '', labels: [NO_ISSUE_LABEL, BOT_LABEL], headRef: BOT_REF }).kind).toBe(
      'bot',
    );
  });

  it('still prefers a real reference in the body over the label', () => {
    expect(classify({ body: 'Closes #12', labels: [BOT_LABEL], headRef: BOT_REF }).kind).toBe(
      'closes',
    );
  });

  // The case above puts the body reference against `BOT_LABEL` alone, so it cannot tell
  // "body wins" from "bot wins" — a `classify()` that checked the label first would still
  // report `closes` there, as long as `closes` outranks `bot`. This is the three-way case
  // that matters most: a real reference in the body with BOTH the `bot` and
  // `no-issue` labels worn at once. The ordering is structural today — `classify()` checks
  // `closes`/`refs` unconditionally before it ever looks at either label — so this is what
  // would notice a later edit that moved a label check above the body check.
  it('prefers a real reference in the body over both labels at once', () => {
    const verdict = classify({
      body: 'Closes #12',
      labels: [NO_ISSUE_LABEL, BOT_LABEL],
      headRef: BOT_REF,
    });
    expect(verdict.kind).toBe('closes');
    expect(verdict.matches).toEqual(['Closes #12']);
  });

  it('matches the label case-insensitively and ignores surrounding space', () => {
    expect(classify({ body: '', labels: ['  Bot '], headRef: BOT_REF }).ok).toBe(true);
  });

  it.each([
    ['a label that merely contains it', ['robot']],
    ['a plural', ['bots']],
    ['the label Renovate applies alongside it', ['dependencies']],
    ['the actions label', ['ci']],
    ['no labels at all', []],
  ])('does NOT exempt %s', (_name, labels) => {
    const verdict = classify({
      body: 'This PR contains the following updates.',
      labels,
      headRef: BOT_REF,
    });
    expect(verdict.ok).toBe(false);
    expect(verdict.kind).toBe('none');
  });
});

/**
 * gco-devkit#277. A label is applied by anyone with write access, so `bot` alone let an
 * author — an autonomous agent included — exempt their own pull request. The label now
 * counts only on a head ref a bot pushes.
 */
describe('classify — the bot label is corroborated by the head ref', () => {
  it('pins the prefixes the portfolio’s bots push to', () => {
    expect([...BOT_BRANCH_PREFIXES]).toEqual([
      'renovate/',
      'dependabot/',
      'release-please--',
      'render/',
      'stale-overrides/',
      'release-age-exceptions/',
    ]);
  });

  it.each([
    ['Renovate', 'renovate/vitest-4.x'],
    ['Dependabot', 'dependabot/npm_and_yarn/packages/web/vite-7.1.2'],
    ['release-please', 'release-please--branches--main--components--gco-devkit'],
    ['the platform bot', 'render/gco-infra'],
    ['the stale-override job', 'stale-overrides/remove'],
    ['the release-age cleanup', 'release-age-exceptions/remove'],
  ])('exempts a %s head ref', (_bot, headRef) => {
    const verdict = classify({ body: '', labels: [BOT_LABEL], headRef });
    expect(verdict.ok).toBe(true);
    expect(verdict.kind).toBe('bot');
  });

  it.each([
    ['a hand-pushed branch', 'fix/x'],
    ['a prefix without its separator', 'renovate-x'],
    ['a prefix in the middle of the ref', 'fix/renovate/x'],
    ['a case-changed prefix', 'Renovate/x'],
    ['a render prefix without its separator', 'render-gco-infra'],
    ['an empty ref', ''],
  ])('refuses the bot label on %s', (_name, headRef) => {
    const verdict = classify({ body: '', labels: [BOT_LABEL], headRef });
    expect(verdict.ok).toBe(false);
    expect(verdict.kind).toBe('none');
    expect(verdict.botLabelOffBotBranch).toBe(true);
    expect(verdict.headRefUnread).toBe(headRef === '' ? true : undefined);
  });

  it('refuses a render/ head ref without the bot label: the prefix alone exempts nothing', () => {
    const verdict = classify({ body: '', labels: [], headRef: 'render/gco-infra' });
    expect(verdict.ok).toBe(false);
    expect(verdict.kind).toBe('none');
  });

  it('fails closed when the head ref is missing', () => {
    const verdict = classify({ body: '', labels: [BOT_LABEL] });
    expect(verdict.ok).toBe(false);
    expect(verdict.botLabelOffBotBranch).toBe(true);
    expect(verdict.headRefUnread).toBe(true);
  });

  it('still lets a body reference win on a hand-pushed branch', () => {
    const verdict = classify({ body: 'Closes #12', labels: [BOT_LABEL], headRef: 'fix/x' });
    expect(verdict.ok).toBe(true);
    expect(verdict.kind).toBe('closes');
  });

  it('falls through to no-issue when both labels sit on a hand-pushed branch', () => {
    const verdict = classify({ body: '', labels: [BOT_LABEL, NO_ISSUE_LABEL], headRef: 'fix/x' });
    expect(verdict.ok).toBe(true);
    expect(verdict.kind).toBe('no-issue');
  });

  it('says why the label did not exempt', () => {
    const text = report({
      verdict: classify({ body: '', labels: [BOT_LABEL], headRef: 'fix/x' }),
      baseRef: 'main',
      defaultBranch: 'main',
    }).join('\n');
    expect(text).toContain('names no issue');
    expect(text).toContain('a branch no bot pushes');
    expect(text).not.toContain('could not be read');
    for (const prefix of BOT_BRANCH_PREFIXES) expect(text).toContain(`\`${prefix}\``);
    expect(text).toContain('Renovate, Dependabot, release-please and the platform\nbot push to');
  });

  it('says the head ref could not be read, not that it is a branch no bot pushes', () => {
    const text = report({
      verdict: classify({ body: '', labels: [BOT_LABEL] }),
      baseRef: 'main',
      defaultBranch: 'main',
    }).join('\n');
    expect(text).toContain("the pull request's head ref could not be read");
    expect(text).not.toContain('a branch no bot pushes');
  });

  it('states the prefix condition wherever the refusal says the bot label exempts', () => {
    const prefixes = BOT_BRANCH_PREFIXES.map((prefix) => `\`${prefix}\``).join(', ');
    for (const labels of [[], [BOT_LABEL]]) {
      const text = report({
        verdict: classify({ body: '', labels, headRef: 'fix/x' }),
        baseRef: 'main',
        defaultBranch: 'main',
      }).join('\n');
      expect(text).toContain(
        `label also exempts, but only when the head ref starts with\n${prefixes}`,
      );
      expect(text).not.toMatch(/label also exempts, and/);
    }
  });

  it('does not mention the branch when no bot label was applied', () => {
    const text = report({
      verdict: classify({ body: '', labels: [], headRef: 'fix/x' }),
      baseRef: 'main',
      defaultBranch: 'main',
    }).join('\n');
    expect(text).not.toContain('a branch no bot pushes');
  });
});

describe('classify — the negative, which is the whole point', () => {
  it.each([
    ['an empty body', ''],
    ['a body with no reference at all', '## Summary\n- moved a file'],
    ['a bare issue number with no keyword', 'See #12 for context'],
    ['a keyword with no issue', 'This closes the loop on the migration'],
    ['a URL that is not an issue', 'https://github.com/galanov-and-co/gco-wiki/pull/12'],
  ])('refuses %s', (_name, body) => {
    const verdict = classify({ body });
    expect(verdict.ok).toBe(false);
    expect(verdict.kind).toBe('none');
  });

  it('refuses a reference GitHub would not read either — inside a fenced block', () => {
    const body = ['## Summary', '', '```markdown', 'Closes #12', '```'].join('\n');
    expect(classify({ body }).ok).toBe(false);
  });

  it('refuses a reference left in an unfilled template comment', () => {
    expect(classify({ body: '<!-- Closes #12 -->\n## Summary' }).ok).toBe(false);
  });

  it('refuses a reference whose ONLY appearance is inside an inline code span', () => {
    expect(classify({ body: 'Example: `Closes #12`. This PR closes nothing.' }).ok).toBe(
      false,
    );
  });

  it.each([
    [
      'a backticked form copied out of create-pr.md',
      'Use `Closes owner/repo#N` when cross-repo.',
    ],
    ['a backticked issue URL', 'Paste `Closes https://github.com/o/r/issues/12` in the body.'],
    ['a backticked Refs', 'The escape is `Refs owner/repo#N`, for a mid-plan merge.'],
    ['a double-backtick span', 'Spelled ``Closes #12`` in the docs.'],
    ['every reference backticked', '`Closes #1` and `Fixes #2` are the two forms.'],
  ])('refuses %s', (_name, body) => {
    expect(classify({ body }).ok).toBe(false);
  });

  it('treats an unterminated fence as fenced to the end, not as prose', () => {
    expect(classify({ body: '```\nCloses #12' }).ok).toBe(false);
  });

  it('handles a missing body and missing labels without throwing', () => {
    expect(classify().ok).toBe(false);
    expect(classify({ body: undefined, labels: undefined }).ok).toBe(false);
    expect(classify({ body: 'x', labels: 'no-issue' }).ok).toBe(false);
  });
});

describe('classify — a real reference beside a backticked example', () => {
  it('accepts a body carrying both', () => {
    const body = [
      '## Summary',
      '',
      '- Documented the `Closes owner/repo#N` form for cross-repo issues.',
      '',
      'Closes #12',
    ].join('\n');
    const verdict = classify({ body });
    expect(verdict.ok).toBe(true);
    expect(verdict.kind).toBe('closes');
    expect(verdict.matches).toEqual(['Closes #12']);
  });

  it('accepts a real Refs beside a backticked Closes', () => {
    const verdict = classify({
      body: 'The form is `Closes #N`.\n\nRefs galanov-and-co/gco-wiki#7',
    });
    expect(verdict.ok).toBe(true);
    expect(verdict.kind).toBe('refs');
  });
});

describe('stripNonProse', () => {
  it('keeps prose outside the stripped regions', () => {
    expect(stripNonProse('a\n```\nb\n```\nc')).toContain('a');
    expect(stripNonProse('a\n```\nb\n```\nc')).not.toContain('b');
  });

  it('strips inline spans without eating the prose between two of them', () => {
    const stripped = stripNonProse('`a` keep Closes #12 `b`');
    expect(stripped).not.toContain('a');
    expect(stripped).not.toContain('b');
    expect(stripped).toContain('Closes #12');
  });

  it('leaves an unterminated inline backtick alone — GitHub renders it as prose', () => {
    expect(stripNonProse('Use `--force to skip. Closes #12')).toContain('Closes #12');
  });

  it('strips the fence before the inline pass, so fence delimiters are not mispaired', () => {
    const stripped = stripNonProse('```\nCloses #12\n```\n\nCloses #34');
    expect(stripped).not.toContain('#12');
    expect(stripped).toContain('Closes #34');
  });
});

describe('report', () => {
  const at = (kind: Kind, matches: string[] = []): Verdict => ({
    ok: kind !== 'none',
    kind,
    matches,
  });

  it('names all three accepted forms when it refuses', () => {
    const text = report({
      verdict: at('none'),
      baseRef: 'main',
      defaultBranch: 'main',
    }).join('\n');
    expect(text).toContain('Closes #N');
    expect(text).toContain('Refs owner/repo#N');
    expect(text).toContain(NO_ISSUE_LABEL);
    expect(text).toContain('work-tracking.md');
  });

  it('says outright that no-issue is not a route around an existing issue', () => {
    expect(
      report({ verdict: at('none'), baseRef: 'main', defaultBranch: 'main' }).join('\n'),
    ).toMatch(/route around an issue that exists/);
  });

  it('warns that a non-default base branch makes the keyword inert', () => {
    const text = report({
      verdict: at('closes', ['Closes #12']),
      baseRef: 'release/1.x',
      defaultBranch: 'main',
    }).join('\n');
    expect(text).toContain('WARNING');
    expect(text).toContain('release/1.x');
  });

  it('does not warn when the pull request targets the default branch', () => {
    const text = report({
      verdict: at('closes', ['Closes #12']),
      baseRef: 'main',
      defaultBranch: 'main',
    }).join('\n');
    expect(text).not.toContain('WARNING');
  });

  it('tells a Refs author when Closes was the right form', () => {
    const text = report({
      verdict: at('refs', ['Refs #22']),
      baseRef: 'main',
      defaultBranch: 'main',
    }).join('\n');
    expect(text).toContain('links without closing');
  });

  it('says why an exempt pull request passed', () => {
    const text = report({
      verdict: at('no-issue'),
      baseRef: 'main',
      defaultBranch: 'main',
    }).join('\n');
    expect(text).toContain(NO_ISSUE_LABEL);
  });

  it('names the bot label as an exemption, scoped to machine-authored pull requests', () => {
    const text = report({
      verdict: at('none'),
      baseRef: 'main',
      defaultBranch: 'main',
    }).join('\n');
    expect(text).toContain(`\`${BOT_LABEL}\``);
    expect(text).toMatch(/machine-authored pull\s+requests only/);
    // The backfill carve-out is load-bearing, not incidental prose: release-please and
    // Dependabot label only on the create path, so a pull request opened before its bot
    // was configured can be exempted ONLY by a human applying the label. An earlier
    // revision printed "it is not yours to apply", which contradicted work-tracking.md §6
    // and told the operator performing that backfill to stop.
    expect(text).toMatch(/backfill/);
  });

  it('attributes a bot exemption to machine authorship, not to a human judgement', () => {
    const text = report({
      verdict: at('bot'),
      baseRef: 'main',
      defaultBranch: 'main',
    }).join('\n');
    expect(text).toContain(`\`${BOT_LABEL}\``);
    expect(text).toContain('machine-authored');
    // The whole point of a second label: a bot exemption must never read as a human's
    // judgement that the change needed no issue.
    expect(text).not.toContain(`\`${NO_ISSUE_LABEL}\``);
  });

  it('attributes a no-issue exemption without claiming machine authorship', () => {
    const text = report({
      verdict: at('no-issue'),
      baseRef: 'main',
      defaultBranch: 'main',
    }).join('\n');
    expect(text).not.toContain(`\`${BOT_LABEL}\``);
  });
});

describe('main', () => {
  /** A sink, not a stub: these rows assert the exit code, and the output is noise. */
  const silent = (): void => undefined;

  function makeLog(): { log: (line?: unknown) => void; text: () => string } {
    const lines: string[] = [];
    return {
      log: (line: unknown = '') => lines.push(String(line)),
      text: () => lines.join('\n'),
    };
  }

  /**
   * Every run reads the pull request from the API (gco-devkit#958), so these rows feed it
   * through `fetch`. `labels` is passed through verbatim so a row can choose its shape.
   */
  function run(
    pull: { body?: unknown; labels?: unknown; head?: unknown },
    log = silent,
  ): Promise<number> {
    return main({
      env: { PR_NUMBER: '7', GITHUB_REPOSITORY: 'o/r', GITHUB_TOKEN: 't' },
      log,
      fetch: () =>
        Promise.resolve(
          new Response(
            JSON.stringify({
              head: { ref: BOT_REF },
              ...pull,
              base: { ref: 'main', repo: { default_branch: 'main' } },
            }),
            { status: 200 },
          ),
        ),
    });
  }

  it('exits zero on a body carrying a closing reference', async () => {
    const log = makeLog();
    expect(await run({ body: 'Closes #12', labels: [] }, log.log)).toBe(0);
    expect(log.text()).toContain('#12');
  });

  it('exits non-zero on a body carrying none', async () => {
    const log = makeLog();
    expect(await run({ body: 'nothing', labels: [] }, log.log)).toBe(EXIT_REFUSED);
    expect(log.text()).toContain('names no issue');
  });

  it('reads labels as the API serialises them — objects with a name', async () => {
    expect(await run({ body: '', labels: [{ name: 'no-issue' }] })).toBe(0);
  });

  it('reads labels serialised as plain strings', async () => {
    expect(await run({ body: '', labels: ['no-issue'] })).toBe(0);
  });

  it('treats a null body as empty rather than crashing', async () => {
    expect(await run({ body: null, labels: [] })).toBe(EXIT_REFUSED);
  });

  it('exits zero for a bot pull request labelled as the API serialises it', async () => {
    const log = makeLog();
    const code = await run(
      {
        body: 'This PR contains the following updates:',
        labels: [{ name: 'dependencies' }, { name: 'bot' }],
      },
      log.log,
    );
    expect(code).toBe(0);
    expect(log.text()).toContain('machine-authored');
  });

  it('refuses the same bot pull request when the label is absent', async () => {
    const log = makeLog();
    const code = await run(
      { body: 'This PR contains the following updates:', labels: [{ name: 'dependencies' }] },
      log.log,
    );
    expect(code).toBe(EXIT_REFUSED);
    expect(log.text()).toContain('names no issue');
  });

  it('refuses a bot-labelled pull request on a hand-pushed head ref', async () => {
    const log = makeLog();
    const code = await run(
      { body: '', labels: [{ name: 'bot' }], head: { ref: 'fix/bot-label-head-ref' } },
      log.log,
    );
    expect(code).toBe(EXIT_REFUSED);
    expect(log.text()).toContain('a branch no bot pushes');
  });

  it('fails closed on a bot label when the API reports no head ref', async () => {
    const log = makeLog();
    const code = await run({ body: '', labels: [{ name: 'bot' }], head: null }, log.log);
    expect(code).toBe(EXIT_REFUSED);
    expect(log.text()).toContain("the pull request's head ref could not be read");
    expect(log.text()).not.toContain('a branch no bot pushes');
  });

  it('fails closed when labels is not an array', async () => {
    expect(await run({ body: '', labels: { a: 1 } })).toBe(EXIT_UNREADABLE);
  });

  it('defaults the environment to nothing useful and still fails closed cleanly', async () => {
    expect(await main({ env: {}, log: silent })).toBe(EXIT_UNREADABLE);
  });
});

/**
 * gco-devkit#958. A run's event payload is frozen when the event fires, and a re-run
 * replays it. On one release pull request two of three runs carried payloads from before `bot`
 * landed, failed, and could never pass on re-run — while GitHub judged the required check
 * per check suite, so the pull request stayed BLOCKED. The check therefore reads the pull
 * request's labels and body from the API at run time; the payload contributes the number.
 */
describe('main — judges the pull request as it is now, not as the payload froze it', () => {
  const REPO = 'galanov-and-co/gco-devkit';
  const RELEASE_BODY = ':robot: I have created a release *beep* *boop*';

  /** The environment a run carries: the payload's view, plus what the API read needs. */
  function runEnv(payloadLabels: string[]): Record<string, string> {
    return {
      PR_NUMBER: '952',
      GITHUB_REPOSITORY: REPO,
      GITHUB_API_URL: 'https://api.github.com',
      GITHUB_TOKEN: 'ghs_test-token',
      // What the old check judged by. Present so a payload-trusting check is caught.
      PR_BODY: RELEASE_BODY,
      PR_LABELS: JSON.stringify(payloadLabels),
      PR_BASE_REF: 'main',
      DEFAULT_BRANCH: 'main',
    };
  }

  interface Call {
    url: string;
    headers: Record<string, string>;
  }

  /** A `fetch` answering one pull request, recording what it was asked. */
  function apiReturning(labels: string[], body = RELEASE_BODY) {
    const calls: Call[] = [];
    const fetch = (url: string, init?: { headers?: Record<string, string> }) => {
      calls.push({ url, headers: init?.headers ?? {} });
      const pull = {
        number: 952,
        body,
        labels: labels.map((name) => ({ name })),
        head: { ref: 'release-please--branches--main--components--gco-devkit' },
        base: { ref: 'main', repo: { default_branch: 'main' } },
      };
      return Promise.resolve(new Response(JSON.stringify(pull), { status: 200 }));
    };
    return { fetch, calls };
  }

  function capture(): {
    log: (line?: unknown) => void;
    text: () => string;
    lines: () => readonly string[];
  } {
    const lines: string[] = [];
    return {
      log: (line: unknown = '') => lines.push(String(line)),
      text: () => lines.join('\n'),
      lines: () => lines,
    };
  }

  /**
   * A `fetch` that honours `init.signal` the way the real one does: the request itself, or
   * the response body, rejects with the signal's reason once it aborts. `stall` picks which
   * of the two never completes on its own.
   */
  function stalling(stall: 'request' | 'body', status = 200) {
    return (_url: string, init?: { signal?: AbortSignal }): Promise<Response> => {
      const signal = init?.signal;
      if (!signal) return Promise.reject(new Error('no signal passed — the read has no timeout'));
      if (stall === 'request') {
        return new Promise((_, reject) => {
          signal.addEventListener('abort', () => reject(signal.reason as Error));
        });
      }
      const body = new ReadableStream<Uint8Array>({
        start(controller) {
          controller.enqueue(new TextEncoder().encode('{"labels": ['));
          signal.addEventListener('abort', () => controller.error(signal.reason));
        },
      });
      return Promise.resolve(new Response(body, { status }));
    };
  }

  it('passes when the payload predates the bot label and the API carries it', async () => {
    const api = apiReturning(['autorelease: pending', 'bot']);
    const out = capture();
    const code = await main({
      env: runEnv(['autorelease: pending']),
      log: out.log,
      fetch: api.fetch,
    });
    expect(code, out.text()).toBe(0);
    expect(out.text()).toContain('machine-authored');
    expect(api.calls.map((call) => call.url)).toEqual([
      `https://api.github.com/repos/${REPO}/pulls/952`,
    ]);
    expect(api.calls[0]?.headers['Authorization']).toBe('Bearer ghs_test-token');
  });

  it('judges by the API when the payload has the label and the API no longer does', async () => {
    const out = capture();
    const code = await main({
      env: runEnv(['bot']),
      log: out.log,
      fetch: apiReturning([]).fetch,
    });
    expect(code).toBe(EXIT_REFUSED);
    expect(out.text()).toContain('names no issue');
  });

  it('reads the body from the API too: a Closes line added after the event passes', async () => {
    const out = capture();
    const code = await main({
      env: runEnv([]),
      log: out.log,
      fetch: apiReturning([], 'Fixes galanov-and-co/gco-devkit#958').fetch,
    });
    expect(code, out.text()).toBe(0);
    expect(out.text()).toContain('galanov-and-co/gco-devkit#958');
  });

  it.each([
    [
      'an HTTP error',
      () => Promise.resolve(new Response('{"message":"Not Found"}', { status: 404 })),
    ],
    ['a network failure', () => Promise.reject(new TypeError('fetch failed'))],
    ['a body that is not JSON', () => Promise.resolve(new Response('<html>', { status: 200 }))],
    [
      'a pull request with no labels array',
      () => Promise.resolve(new Response(JSON.stringify({ body: 'x' }), { status: 200 })),
    ],
  ])('fails closed, saying so, on %s — even when the payload carries the label', async (_, fetch) => {
    const out = capture();
    const code = await main({ env: runEnv(['bot']), log: out.log, fetch });
    expect(code).toBe(EXIT_UNREADABLE);
    expect(out.text()).toContain('could not read pull request #952');
    expect(out.text()).not.toContain('Exempt');
  });

  it.each(['PR_NUMBER', 'GITHUB_REPOSITORY', 'GITHUB_TOKEN'])(
    'fails closed without calling the API when %s is missing',
    async (name) => {
      const api = apiReturning(['bot']);
      const out = capture();
      const env: Record<string, string | undefined> = { ...runEnv(['bot']), [name]: undefined };
      expect(await main({ env, log: out.log, fetch: api.fetch })).toBe(EXIT_UNREADABLE);
      expect(out.text()).toContain(name);
      expect(api.calls).toEqual([]);
    },
  );

  it('keeps the ::error annotation on one line when GitHub answers a multi-line body', async () => {
    const out = capture();
    const pretty = '{\n  "message": "Bad credentials",\r\n  "status": "401" 100%\n}';
    const fetch = () => Promise.resolve(new Response(pretty, { status: 401 }));
    expect(await main({ env: runEnv([]), log: out.log, fetch })).toBe(EXIT_UNREADABLE);
    const annotations = out.lines().filter((line) => line.startsWith('::error'));
    expect(annotations).toHaveLength(1);
    // Workflow commands end at the first newline: everything after it is lost from the
    // annotation, which then reads "answered HTTP 401: {".
    expect(annotations[0]).not.toMatch(/[\r\n]/);
    expect(annotations[0]).toContain('Bad credentials');
    expect(annotations[0]).toContain('HTTP 401');
    // `%` is the runner's escape character: left raw, `100%` followed by a hex pair would
    // decode to something else in the annotation.
    expect(annotations[0]).toContain('100%25');
  });

  it('escapes a multi-line network error, which no body collapse touches', async () => {
    const out = capture();
    const fetch = () =>
      Promise.reject(new Error('connect failed\r\nproxy said: 100%0A done\nretry later'));
    expect(await main({ env: runEnv([]), log: out.log, fetch })).toBe(EXIT_UNREADABLE);
    const annotations = out.lines().filter((line) => line.startsWith('::error'));
    expect(annotations).toHaveLength(1);
    expect(annotations[0]).not.toMatch(/[\r\n]/);
    expect(annotations[0]).toContain(
      'connect failed%0D%0Aproxy said: 100%250A done%0Aretry later',
    );
  });

  it.each(['request', 'body'] as const)(
    'reports a %s that outlives the read timeout as a timeout, not as malformed JSON',
    async (stall) => {
      const out = capture();
      const code = await main({
        env: runEnv(['bot']),
        log: out.log,
        fetch: stalling(stall),
        timeoutMs: 20,
      });
      expect(code).toBe(EXIT_UNREADABLE);
      expect(out.text()).toContain('timed out after 20 ms');
      expect(out.text()).not.toContain('not JSON');
    },
    2_000,
  );

  it(
    'reports an error body that outlives the read timeout as a timeout, not an empty HTTP 401',
    async () => {
      const out = capture();
      const code = await main({
        env: runEnv([]),
        log: out.log,
        fetch: stalling('body', 401),
        timeoutMs: 20,
      });
      expect(code).toBe(EXIT_UNREADABLE);
      expect(out.text()).toContain('timed out after 20 ms');
      expect(out.text()).not.toContain('HTTP 401');
    },
    2_000,
  );

  it('does not blame caller permissions a starting job must already have', async () => {
    const out = capture();
    const fetch = () => Promise.resolve(new Response('{"message":"Not Found"}', { status: 404 }));
    await main({ env: runEnv([]), log: out.log, fetch });
    // A caller without `pull-requests: read` never starts this job, so the hint cannot be
    // the cause of any failure it prints under.
    expect(out.text()).not.toContain('must grant');
    expect(out.text()).toContain('Re-run the check');
    // What it says instead: which failures are transient, and what a persistent one means.
    const hint = out.text().replace(/\s+/g, ' ');
    expect(hint).toContain('a timeout, network error, 5xx or rate-limit 403 is transient');
    expect(hint).toContain(
      'A 401, 403 or 404 that persists means this job token cannot see the pull request',
    );
  });
});

describe('escapeCommandData', () => {
  it.each([
    ['100%', '100%25'],
    ['a\r\nb', 'a%0D%0Ab'],
    ['%0A', '%250A'],
    ['plain', 'plain'],
  ])('escapes %j as %j', (raw, escaped) => {
    expect(escapeCommandData(raw)).toBe(escaped);
  });
});

// ── the delivery mechanism ──────────────────────────────────────────────────────

describe('the reusable pins the context name and carries the script itself', () => {
  it('names the job so the caller context is exactly the pinned string', async () => {
    const doc = asRecord(parseYaml(await readFile(REUSABLE, 'utf8')) as unknown);
    const jobs = asRecord(doc?.['jobs']) ?? {};

    expect(
      Object.keys(jobs),
      'the reusable must expose exactly one job — a second one would report a second, ' +
        'unrequired context',
    ).toEqual([CALLER_JOB_ID]);

    const job = asRecord(jobs[CALLER_JOB_ID]);
    expect(
      job?.['name'],
      `renaming this job un-requires "${CONTEXT}" in every repository at once`,
    ).toBe(REUSABLE_JOB_NAME);
    expect(`${CALLER_JOB_ID} / ${String(job?.['name'])}`).toBe(CONTEXT);
  });

  it('is workflow_call only, least-privileged, fleet-routed, and bounded', async () => {
    const doc = asRecord(parseYaml(await readFile(REUSABLE, 'utf8')) as unknown);
    // `on:` parses as the YAML boolean `true` — the 1.1 spelling GitHub relies on.
    const on = asRecord(doc?.['on'] ?? doc?.[true as unknown as string]);
    expect(Object.keys(on ?? {})).toEqual(['workflow_call']);

    // `pull-requests: read` is the run-time read of the pull request (gco-devkit#958);
    // nothing broader.
    expect(doc?.['permissions']).toEqual({ contents: 'read', 'pull-requests': 'read' });

    const job = asRecord(asRecord(doc?.['jobs'])?.[CALLER_JOB_ID]);
    // No secret, read scopes only and no fork pull request in any portfolio repository:
    // no §10 exclusion applies, so it takes the fleet route (gco-devkit#631).
    expect(job?.['runs-on']).toBe("${{ vars.GCO_RUNNER || 'ubuntu-24.04-arm' }}");
    // A required check that hangs blocks the merge as effectively as a failing one.
    expect(typeof job?.['timeout-minutes']).toBe('number');
    expect(job?.['secrets']).toBeUndefined();
  });

  it('checks nothing out, so no byte of the pull request under test is on disk', async () => {
    const doc = asRecord(parseYaml(await readFile(REUSABLE, 'utf8')) as unknown);
    const job = asRecord(asRecord(doc?.['jobs'])?.[CALLER_JOB_ID]);
    const steps = Array.isArray(job?.['steps']) ? job['steps'] : [];
    const uses = steps.map((step) => asRecord(step)?.['uses']).filter(Boolean);

    expect(
      uses.filter((ref) => String(ref).startsWith('actions/checkout')),
      'checking the caller out would put the pull request’s own tree beside the ' +
        'check — the self-approval hole this arrangement closes',
    ).toEqual([]);
    expect(
      uses,
      'the script must arrive through the pinned composite action, not from the caller',
    ).toContain('galanov-and-co/gco-devkit/.github/actions/pr-issue-reference@v1');
  });

  it('the composite carries the script and passes untrusted input through env only', async () => {
    const action = await readFile(path.join(ACTION_DIR, 'action.yml'), 'utf8');
    const doc = asRecord(parseYaml(action) as unknown);
    const steps = Array.isArray(asRecord(doc?.['runs'])?.['steps'])
      ? (asRecord(doc?.['runs'])?.['steps'] as unknown[])
      : [];

    const runOf = (step: Record<string, unknown> | undefined): string =>
      typeof step?.['run'] === 'string' ? step['run'] : '';
    const runner = steps
      .map((step) => asRecord(step))
      .find((step) => runOf(step).includes('pr-issue-reference.mjs'));
    expect(runner, 'no step runs the check script').toBeDefined();

    // The script path is expanded by the SHELL (`${GITHUB_ACTION_PATH}`), never by the
    // workflow templating engine — so no `${{ }}` appears in the run body at all, which
    // is what makes an attacker-controlled body inert here.
    expect(runOf(runner)).not.toMatch(/\$\{\{/);
    expect(runOf(runner)).toContain('${GITHUB_ACTION_PATH}');

    // Only the NUMBER comes from the payload; body and labels are read from the API at
    // run time, because the payload is frozen and a re-run replays it (gco-devkit#958).
    expect(asRecord(runner?.['env'])).toEqual({
      PR_NUMBER: '${{ github.event.pull_request.number }}',
      GITHUB_TOKEN: '${{ github.token }}',
      DEFAULT_BRANCH: '${{ github.event.repository.default_branch }}',
    });

    // `pull_request_target` is refused along with everything else: it runs against the
    // base ref with a token a fork can influence the inputs of, and nothing here needs it.
    expect(action).toContain("github.event_name != 'pull_request'");
  });

  it('the script it ships is the dependency-free module these tests exercised', async () => {
    const source = await readFile(SCRIPT, 'utf8');
    const specifiers = [...source.matchAll(/^import .* from '([^']+)';$/gm)].map(
      (match) => match[1],
    );
    expect(specifiers.length).toBeGreaterThan(0);
    expect(
      specifiers.filter((specifier) => !specifier?.startsWith('node:') && specifier !== '../step-output.mjs'),
      'the action runs no install step — a third-party import would fail at runtime, in a ' +
        'required merge gate',
    ).toEqual([]);
  });
});

// ── the configs that put the label there in the first place ─────────────────────

/**
 * The script is only half the mechanism. It exempts a pull request that ALREADY CARRIES
 * the label, and nothing in it ever applies one — three configs do that, one per bot, each
 * applying the label as the pull request is created (a labelling workflow reacting to
 * `opened` would race the check's own `opened` run). Two of the three live in this
 * repository and are read straight off `DEVKIT_ROOT`, in the same spirit as the reusable
 * and caller shapes above. Dependabot's `labels:` is the third and is NOT assertable here:
 * it lives in each consuming repository, out of devkit's reach.
 *
 * Measured before these rows existed: deleting `"bot"` from the Renovate preset, or
 * `"extra-label"` from the release-please config, left this file green at 82 passed while
 * every machine-authored pull request in the portfolio would have begun failing a REQUIRED
 * check.
 *
 * The label name comes from the script's own exported constant, never a repeated literal:
 * a rename that reached the script but not the configs must fail here, not in production.
 */

const RENOVATE_PRESET = path.join(DEVKIT_ROOT, 'configs/renovate/default.json');
const RELEASE_PLEASE_CONFIG = path.join(
  DEVKIT_ROOT,
  '.github/release-please-config.json',
);

async function readJson(file: string): Promise<Record<string, unknown> | undefined> {
  return asRecord(JSON.parse(await readFile(file, 'utf8')) as unknown);
}

describe('the configs that apply the bot label at creation', () => {
  it('the shared Renovate preset carries the label in its top-level `labels`', async () => {
    const preset = await readJson(RENOVATE_PRESET);
    const labels = Array.isArray(preset?.['labels']) ? preset['labels'].map(String) : [];

    expect(
      labels,
      'every repository in the portfolio extends this preset — dropping the label here ' +
        'makes every Renovate pull request fail the required `Issue Reference` check',
    ).toContain(BOT_LABEL);
  });

  it('no packageRule sets `labels`, which would replace that list wholesale', async () => {
    const preset = await readJson(RENOVATE_PRESET);
    const rules = Array.isArray(preset?.['packageRules']) ? preset['packageRules'] : [];

    // A mistyped path or a renamed key would otherwise let this row pass over nothing.
    expect(rules, 'the preset declares no packageRules at all').not.toHaveLength(0);

    const overriding = rules
      .map((rule) => asRecord(rule))
      .filter((rule) => rule?.['labels'] !== undefined)
      .map((rule) => {
        const description = rule?.['description'];
        return typeof description === 'string' ? description : '(rule with no description)';
      });

    expect(
      overriding,
      "Renovate's `labels` is LAST-WINS, not merged: a packageRule setting it replaces " +
        `the preset's list wholesale, dropping \`${BOT_LABEL}\` for every dependency that ` +
        'rule matches. `addLabels` is the additive spelling — use that instead.',
    ).toEqual([]);
  });

  it("devkit's own release-please config carries `extra-label` at the root", async () => {
    const config = await readJson(RELEASE_PLEASE_CONFIG);

    expect(
      config?.['extra-label'],
      'release-please applies this label as it opens the release pull request; without ' +
        'it no release in this repository can satisfy the required check',
    ).toBe(BOT_LABEL);
  });
});

// ── the caller shape, which nothing at runtime can enforce ──────────────────────

/**
 * Every problem with a workflow that calls the issue-reference reusable. Kept in this file
 * rather than in `harness/` because it has exactly one consumer; move it out when a second
 * appears.
 */
function callerProblems(file: string, doc: unknown): { calls: number; problems: string[] } {
  const root = asRecord(doc);
  const jobs = asRecord(root?.['jobs']) ?? {};
  const problems: string[] = [];
  let calls = 0;

  for (const [jobKey, rawJob] of Object.entries(jobs)) {
    const uses = asRecord(rawJob)?.['uses'];
    if (typeof uses !== 'string' || !uses.includes('gco-issue-reference.yml')) continue;
    calls += 1;

    if (jobKey !== CALLER_JOB_ID) {
      problems.push(
        `${file}#${jobKey}: the caller job id must be \`${CALLER_JOB_ID}\` — the reported ` +
          `context is \`<caller job id> / ${REUSABLE_JOB_NAME}\`, and every repository ` +
          `requires \`${CONTEXT}\``,
      );
    }
    if (uses !== REUSABLE_REF) {
      problems.push(`${file}#${jobKey}: must reference \`${REUSABLE_REF}\`, not \`${uses}\``);
    }

    // `on:` is the YAML 1.1 boolean `true` once parsed.
    const on = asRecord(root?.['on'] ?? root?.[true as unknown as string]);
    const rawTypes = asRecord(on?.['pull_request'])?.['types'];
    const types = Array.isArray(rawTypes) ? rawTypes.map(String) : [];
    const missing = REQUIRED_TYPES.filter((type) => !types.includes(type));
    if (missing.length > 0) {
      problems.push(
        `${file}: on.pull_request.types is missing ${missing.join(', ')} — the remedy for ` +
          'a red check (editing the body, applying `no-issue`) would never re-trigger it',
      );
    }
    const rootPermissions = root?.['permissions'];
    const jobPermissions = asRecord(rawJob)?.['permissions'];
    if (rootPermissions === undefined) {
      problems.push(
        `${file}: declares no workflow-level permissions block (cicd.md §7)` +
          (jobPermissions === undefined ? '' : ' — a job-level block does not satisfy it'),
      );
    }
    // A job-level block REPLACES the workflow-level one for that job, so it is the grant
    // the reusable actually inherits whenever it is present.
    const [where, effective] =
      jobPermissions === undefined
        ? ['workflow-level', rootPermissions]
        : [`job \`${jobKey}\``, jobPermissions];
    if (effective === undefined) {
      // Already reported above: nothing declared anywhere.
    } else if (typeof effective === 'string') {
      // DELIBERATELY fail-closed: `read-all` / `write-all` include `pull-requests: read`,
      // but the caller shape is a scoped mapping, and `write-all` would hand a fleet job
      // write scopes (reusable-workflows.md §10). Refused even where GitHub would run it.
      problems.push(
        `${file}: ${where} permissions are the blanket \`${effective}\` — declare a scoped ` +
          'mapping granting `contents: read` and `pull-requests: read`',
      );
    } else if (asRecord(effective)?.['pull-requests'] !== 'read') {
      problems.push(
        `${file}: must grant \`pull-requests: read\` — the check reads the pull request ` +
          'from the API (gco-devkit#958), and a reusable cannot widen its caller’s token',
      );
    }
  }
  return { calls, problems };
}

describe('caller shape — the predicate rejects what it claims to', () => {
  const good = [
    'name: Issue Reference',
    'on:',
    '  pull_request:',
    `    types: [${REQUIRED_TYPES.join(', ')}]`,
    'permissions:',
    '  contents: read',
    '  pull-requests: read',
    'jobs:',
    `  ${CALLER_JOB_ID}:`,
    `    uses: ${REUSABLE_REF}`,
  ].join('\n');

  const parsed = (text: string): unknown => parseYaml(text) as unknown;

  it('accepts the documented caller verbatim', () => {
    const audit = callerProblems('good.yml', parsed(good));
    expect(audit.calls).toBe(1);
    expect(audit.problems, audit.problems.join('\n')).toEqual([]);
  });

  it('rejects a renamed job id — the half of the context the caller owns', () => {
    const audit = callerProblems('bad.yml', parsed(good.replace(CALLER_JOB_ID, 'pr-check')));
    expect(audit.problems.join('\n')).toContain('the caller job id must be');
  });

  it.each(['edited', 'labeled', 'unlabeled'])('rejects a caller dropping `%s`', (type) => {
    const trimmed = REQUIRED_TYPES.filter((candidate) => candidate !== type);
    const audit = callerProblems(
      'bad.yml',
      parsed(good.replace(`types: [${REQUIRED_TYPES.join(', ')}]`, `types: [${trimmed.join(', ')}]`)),
    );
    expect(audit.problems.join('\n')).toContain(`missing ${type}`);
  });

  it('rejects an unpinned or floating reusable reference', () => {
    const audit = callerProblems(
      'bad.yml',
      parsed(good.replace(REUSABLE_REF, REUSABLE_REF.replace('@v1', '@main'))),
    );
    expect(audit.problems.join('\n')).toContain('must reference');
  });

  it('rejects a caller with no permissions block', () => {
    const audit = callerProblems(
      'bad.yml',
      parsed(good.replace('permissions:\n  contents: read\n  pull-requests: read\n', '')),
    );
    expect(audit.problems.join('\n')).toContain('declares no workflow-level permissions block');
  });

  it('names a job-level-only block as the reason, not a missing block outright', () => {
    const audit = callerProblems(
      'bad.yml',
      parsed(
        good
          .replace('permissions:\n  contents: read\n  pull-requests: read\n', '')
          .replace(
            `    uses: ${REUSABLE_REF}`,
            `    permissions:\n      contents: read\n      pull-requests: read\n    uses: ${REUSABLE_REF}`,
          ),
      ),
    );
    expect(audit.problems.join('\n')).toContain('a job-level block does not satisfy it');
  });

  it.each([
    ['workflow-level', 'permissions:\n  contents: read\n  pull-requests: read\n', 'permissions: read-all\n', 'read-all'],
    ['job-level', `    uses: ${REUSABLE_REF}`, `    permissions: write-all\n    uses: ${REUSABLE_REF}`, 'write-all'],
  ])('refuses %s blanket permissions by name, deliberately', (where, from, to, blanket) => {
    const audit = callerProblems('bad.yml', parsed(good.replace(from, to)));
    const text = audit.problems.join('\n');
    expect(text).toContain(`permissions are the blanket \`${blanket}\``);
    expect(text, where).not.toContain('declares no workflow-level permissions block');
  });

  it('rejects a caller that does not grant `pull-requests: read`', () => {
    const audit = callerProblems(
      'bad.yml',
      parsed(good.replace('  pull-requests: read\n', '')),
    );
    expect(audit.problems.join('\n')).toContain('must grant `pull-requests: read`');
  });

  it('rejects a caller job whose own `permissions` drop `pull-requests: read`', () => {
    // Job-level `permissions:` replace the workflow-level block for that job, so the
    // workflow-level grant above does not reach the reusable.
    const audit = callerProblems(
      'bad.yml',
      parsed(
        good.replace(
          `    uses: ${REUSABLE_REF}`,
          `    permissions:\n      contents: read\n    uses: ${REUSABLE_REF}`,
        ),
      ),
    );
    expect(audit.problems.join('\n')).toContain('must grant `pull-requests: read`');
  });

  it('accepts a caller job whose own `permissions` grant `pull-requests: read`', () => {
    const audit = callerProblems(
      'good-job.yml',
      parsed(
        good.replace(
          `    uses: ${REUSABLE_REF}`,
          `    permissions:\n      contents: read\n      pull-requests: read\n    uses: ${REUSABLE_REF}`,
        ),
      ),
    );
    expect(audit.problems, audit.problems.join('\n')).toEqual([]);
  });

  it('ignores a workflow that calls something else entirely', () => {
    const audit = callerProblems(
      'other.yml',
      parsed(
        [
          'on:',
          '  pull_request:',
          'jobs:',
          '  doctor:',
          '    uses: galanov-and-co/gco-devkit/.github/workflows/gco-doctor.yml@v1',
        ].join('\n'),
      ),
    );
    expect(audit.calls).toBe(0);
    expect(audit.problems).toEqual([]);
  });
});

describe('caller shape — every caller devkit can see', () => {
  /**
   * The callers that exist today, in devkit's own workflows and in the scaffolder's
   * templates. gco-devkit's own caller is the first entry: it landed with this list, in the
   * same change, which is the only way this sweep is allowed to move. The other portfolio
   * repositories carry their own callers, out of devkit's reach, so this list only ever
   * grows by a devkit workflow or a scaffolder template.
   *
   * Adding a devkit workflow here is a two-part act: the caller file AND the required-check
   * registration for gco-devkit. A caller whose context is never required is a check that
   * reports and blocks nothing.
   *
   * A template entry is different: it ships the caller into every scaffolded repository,
   * and each of those registers the context itself, once it has been observed reporting
   * (`portfolio/how-to/devops/protect-main.md`). Nothing in devkit can register it for them.
   */
  const KNOWN_CALLERS: string[] = [
    '.github/workflows/devkit-issue-reference.yml',
    'templates/.github/workflows/common/issue-reference.yml',
  ];

  /** Counts every workflow file the walk visited, so an empty result cannot be a bad path. */
  let visited = 0;

  async function callerFiles(): Promise<{ label: string; text: string }[]> {
    const found: { label: string; text: string }[] = [];
    visited = 0;
    for (const [dir, prefix] of [
      [WORKFLOWS, '.github/workflows'],
      [WORKFLOW_TEMPLATES, 'templates/.github/workflows'],
    ] as const) {
      const entries = await readdir(dir, { withFileTypes: true, recursive: true });
      for (const entry of entries) {
        if (!entry.isFile() || !/\.ya?ml(?:\.eta)?$/.test(entry.name)) continue;
        visited += 1;
        const full = path.join(entry.parentPath, entry.name);
        // The reusable names itself in its own header; it is the callee, not a caller.
        if (full === REUSABLE) continue;
        const text = await readFile(full, 'utf8');
        if (!text.includes('gco-issue-reference.yml')) continue;
        found.push({ label: path.join(prefix, path.relative(dir, full)), text });
      }
    }
    return found;
  }

  it('holds every caller to the pinned shape', async () => {
    const files = await callerFiles();
    // The walk has to prove it read something: a mistyped directory would find no caller
    // and no workflow, and the equality below would keep passing the day KNOWN_CALLERS
    // empties out again.
    expect(visited, 'the caller walk read no workflow files at all').toBeGreaterThan(30);
    expect(
      files.map((file) => file.label).sort(),
      'the set of issue-reference callers changed — update KNOWN_CALLERS deliberately, ' +
        `and register the context "${CONTEXT}" for the repository it belongs to`,
    ).toEqual(KNOWN_CALLERS);

    const problems = files.flatMap(
      (file) => callerProblems(file.label, parseYaml(file.text) as unknown).problems,
    );
    expect(problems, problems.join('\n')).toEqual([]);
  });
});
