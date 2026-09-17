/**
 * `issues schema apply` at repo creation (plan phase 7, step 7.6).
 *
 * Every case asserts the OUTCOME LINE, not just the exit path: the design's requirement is
 * that a failure is reported and names the fallback, and a message that merely exists
 * satisfies neither half. The runner is injected so the cases are the ones a developer
 * machine cannot be relied on to produce — no `gh`, a privileged login, a non-zero apply.
 *
 * The load-bearing case is `never passes --apply, even on a login that carries every scope`:
 * the module used to escalate to `--apply` on a `project`-scoped login, which could not create
 * a single label in the repository being scaffolded and could write to every OTHER repository
 * in the organization (gco-devkit#444). The stub gives it the most privileged status `gh` can
 * print, so the assertion fails the moment the escalation comes back.
 */

import { describe, expect, it } from 'vitest';
import {
  applyIssueSchema,
  FALLBACK,
  reportFor,
  type CommandOutcome,
  type CommandRunner,
} from './apply-issue-schema.js';

const AUTH_WITH_SCOPE =
  "github.com\n  ✓ Logged in to github.com account someone (keyring)\n" +
  "  - Token scopes: 'admin:org', 'gist', 'project', 'repo'\n";
const AUTH_WITHOUT_SCOPE =
  "github.com\n  ✓ Logged in to github.com account someone (keyring)\n" +
  "  - Token scopes: 'gist', 'read:packages', 'repo'\n";

interface Invocation {
  readonly file: string;
  readonly args: readonly string[];
}

/** A runner that replays canned outcomes and records what it was asked to run. */
function stubRunner(outcomes: Record<string, CommandOutcome>): {
  run: CommandRunner;
  calls: Invocation[];
} {
  const calls: Invocation[] = [];
  const run: CommandRunner = (file, args) => {
    calls.push({ file, args });
    const outcome = outcomes[file];
    if (outcome === undefined) throw new Error(`no stubbed outcome for ${file}`);
    return Promise.resolve(outcome);
  };
  return { run, calls };
}

describe('applyIssueSchema', () => {
  it('runs the dry form on an unprivileged login', async () => {
    const { run, calls } = stubRunner({
      gh: { exitCode: 0, output: AUTH_WITHOUT_SCOPE },
      pnpm: { exitCode: 0, output: 'issues schema apply: dry run\n' },
    });

    const result = await applyIssueSchema({ projectRoot: '/tmp/project', run });

    expect(calls[1]?.args).toEqual(['exec', 'issues', 'schema', 'apply']);
    expect(result).toMatchObject({ ran: true, ok: true });
    expect(result.message).toContain(FALLBACK);
  });

  it('never passes --apply, even on a login that carries every scope', async () => {
    const { run, calls } = stubRunner({
      gh: { exitCode: 0, output: AUTH_WITH_SCOPE },
      pnpm: { exitCode: 0, output: 'issues schema apply: dry run\n' },
    });

    const result = await applyIssueSchema({ projectRoot: '/tmp/project', run });

    // The whole of gco-devkit#444: a `project`-scoped login must change nothing here.
    expect(calls[1]?.args).toEqual(['exec', 'issues', 'schema', 'apply']);
    expect(
      calls.some((call) => call.args.includes('--apply')),
      'the scaffolder escalated to an organization-wide write on the operator credential',
    ).toBe(false);
    expect(result).toMatchObject({ ran: true, ok: true });

    // The success line is asserted for the same reason the failure lines are: this step runs
    // BEFORE the GitHub repository exists, so nothing it did put the new repository's labels
    // in place. A line implying otherwise sends the operator away from the one thing that
    // does close it, which is why the fallback is asserted on the success path too.
    expect(
      result.message,
      'the success line must not claim this repository is covered — it does not exist yet',
    ).toMatch(/before[\s\S]*repository exists on GitHub/);
    expect(result.message, 'the success line names no fallback').toContain(FALLBACK);
  });

  it('reports a failed apply, with its output and the fallback', async () => {
    const { run } = stubRunner({
      gh: { exitCode: 0, output: AUTH_WITH_SCOPE },
      pnpm: { exitCode: 1, output: 'label_missing: acme/thing label `p0`\n' },
    });

    const result = await applyIssueSchema({ projectRoot: '/tmp/project', run });

    expect(result).toMatchObject({ ran: true, ok: false });
    expect(result.message).toContain('exited 1');
    expect(result.message, 'the failure was swallowed').toContain('label_missing');
    expect(result.message).toContain(FALLBACK);
  });

  it('reports rather than throwing when `gh` cannot answer', async () => {
    const { run, calls } = stubRunner({
      gh: { exitCode: 127, output: 'command not found: gh\n' },
    });

    const result = await applyIssueSchema({ projectRoot: '/tmp/project', run });

    expect(calls, 'apply must not run on an unauthenticated login').toHaveLength(1);
    expect(result).toMatchObject({ ran: false, ok: false });
    expect(result.message).toContain(FALLBACK);
  });

  it('names the fallback in every non-clean outcome', () => {
    // The fallback is what makes an always-dry step safe, so it is asserted as a property
    // of the message rather than case by case.
    expect(FALLBACK).toContain('issues schema verify');
    expect(FALLBACK).toContain('issues schema apply');
  });

  it('does not tell the operator the daily verify closes the gap', () => {
    // The daily job REPORTS and never creates: `gco-issues-schema-verify.yml` declares
    // `apply` with `default: false` and only `workflow_dispatch` passes true. An earlier
    // wording said the new repository was "normally closed by the next daily verify",
    // which named a mechanism that does not exist and would have left the operator
    // waiting for a creation that never comes.
    //
    // This pattern was checked against BOTH wordings before being committed: it matches the
    // old sentence ("covers a repository created without this") and not the current one. A
    // first attempt keyed on /daily[^.]*(closes|creates)/ did neither — it missed "covers"
    // entirely, and then fired on the new text because that says "it never creates". A guard
    // nobody has run against the string it is meant to reject is not a guard.
    expect(FALLBACK.toLowerCase()).not.toMatch(/\b(covers?|closed|closes?)\b/);
    expect(FALLBACK.toLowerCase()).toContain('reports');
  });
});

describe('reportFor', () => {
  // This step NEVER aborts the scaffold, so its output is the whole of its signal.
  // Before this block the branch choosing that signal was reached by no test — the
  // plan's own review recorded the print path as covered by nothing — and the failure
  // path was a yellow line followed by `Done!`, so the last thing an operator read
  // said the scaffold finished cleanly.

  it('says Done only when the step actually succeeded', () => {
    const report = reportFor({ ran: true, ok: true, message: 'fine' }, 'acme');
    expect(report).toEqual({ level: 'info', outro: 'Done! Run: cd acme' });
  });

  it('is an ERROR, and never says Done, when the step ran and reported a problem', () => {
    const report = reportFor({ ran: true, ok: false, message: 'exited 1' }, 'acme');

    expect(report.level, 'a finding about the store printed as a mere warning').toBe('error');
    expect(report.outro, 'the outro claimed a clean finish over a reported problem').not.toMatch(
      /^Done!/,
    );
    expect(report.outro).toContain('reported a problem');
    expect(report.outro, 'the operator is not told where to look').toContain('error above');
    expect(report.outro, 'the operator is not told where the project is').toContain('cd acme');
  });

  it('is a WARNING, and never says Done, when the step could not run at all', () => {
    // No `gh`, or not logged in. That is a gap in the machine, not a finding about the
    // store, so it is not dressed up as one — but it still must not read as success,
    // because nothing was checked.
    const report = reportFor({ ran: false, ok: false, message: 'gh missing' }, 'acme');

    expect(report.level).toBe('warn');
    expect(report.outro).not.toMatch(/^Done!/);
    expect(report.outro).toContain('not checked');
    expect(report.outro).toContain('cd acme');
  });

  it('distinguishes the two failures rather than collapsing them', () => {
    const ranAndFailed = reportFor({ ran: true, ok: false, message: 'x' }, 'acme');
    const neverRan = reportFor({ ran: false, ok: false, message: 'x' }, 'acme');

    expect(ranAndFailed.level).not.toBe(neverRan.level);
    expect(ranAndFailed.outro).not.toBe(neverRan.outro);
  });

  it('renders every outcome applyIssueSchema can actually return', async () => {
    // A table test over invented shapes would pass while the real verb returned a
    // fourth one. These come from the module itself.
    const stubSets: Record<string, CommandOutcome>[] = [
      { gh: { exitCode: 0, output: AUTH_WITH_SCOPE }, pnpm: { exitCode: 0, output: 'ok' } },
      { gh: { exitCode: 0, output: AUTH_WITH_SCOPE }, pnpm: { exitCode: 1, output: 'boom' } },
      { gh: { exitCode: 127, output: 'not found' } },
    ];
    const outcomes = await Promise.all(
      stubSets.map((stubs) =>
        applyIssueSchema({ projectRoot: '/tmp/project', run: stubRunner(stubs).run }),
      ),
    );

    expect(outcomes.map((outcome) => reportFor(outcome, 'acme').level)).toEqual([
      'info',
      'error',
      'warn',
    ]);
  });
});
