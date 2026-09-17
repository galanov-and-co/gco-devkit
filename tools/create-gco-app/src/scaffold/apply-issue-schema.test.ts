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
