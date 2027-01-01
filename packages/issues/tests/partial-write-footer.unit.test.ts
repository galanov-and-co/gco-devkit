// Exit 2 after a write has landed must not say "Nothing was written". The fail-loud footer
// invites the human to file the item by hand, and after a partial write that files it TWICE:
// most harmfully after `capture` has created the issue. Every site where exit 2 follows a
// successful write names what landed and says not to file the item again; every site where
// nothing landed keeps the unchanged footer.

import { describe, expect, it } from 'vitest';

import { EXIT_CANNOT_RUN } from '../src/gh.js';
import {
  issueNode,
  refusalMessage,
  refusedReply,
  run,
  TODAY,
  type Board,
  type FieldWriteCall,
} from './helpers.js';

const UNCHANGED = 'Nothing was written, and nothing was saved locally.';
const PARTIAL = 'Some of this WAS written, and nothing was saved locally:';
const DO_NOT_REFILE = 'Do not file or capture this item again';
const CREATED = 'https://github.com/galanov-and-co/gco-portfolio/issues/42';

/** The footer, from its first line to the end: what a human acts on. */
function footer(text: string): string {
  const at = text.indexOf(PARTIAL);
  return at === -1 ? '' : text.slice(at);
}

/** A partial-write footer listing exactly these writes, in order, and no "nothing" claim. */
function expectPartial(text: string, written: readonly string[]): void {
  expect(text).not.toContain('Nothing was written');
  const tail = footer(text);
  expect(tail).toContain(DO_NOT_REFILE);
  const listed = tail
    .split('\n')
    .filter((line) => line.startsWith('  - '))
    .map((line) => line.slice(4));
  expect(listed).toEqual(written);
}

const refuseOption =
  (optionId: string) =>
  (write: FieldWriteCall): boolean =>
    write.optionId === optionId;

describe('capture, after the issue exists', () => {
  const capture = ['capture', '--repo', 'gco-portfolio', '--title', 'A finding'];

  it('names the created issue when the project add is refused', async () => {
    const { code, text } = await run(capture, { refuseMutation: ['addProjectV2ItemById'] });
    expect(code).toBe(EXIT_CANNOT_RUN);
    expectPartial(text, [`${CREATED} was created, labelled \`needs-triage\` and \`from-agent\``]);
  });

  it('names the created, boarded issue when the Status seed is refused', async () => {
    const { code, text } = await run(capture, { refuseWrite: refuseOption('opt_inbox') });
    expect(code).toBe(EXIT_CANNOT_RUN);
    expectPartial(text, [`${CREATED} was created, labelled \`needs-triage\` and \`from-agent\``, `${CREATED} was added to the project board`]);
  });

  it('names the Status too when only the incident Priority is refused', async () => {
    const { code, text } = await run([...capture, '--priority', 'P0', '--incident'], {
      refuseWrite: refuseOption('ifo_p0'),
    });
    expect(code).toBe(EXIT_CANNOT_RUN);
    expectPartial(text, [
      `${CREATED} was created, labelled \`needs-triage\` and \`from-agent\``,
      `${CREATED} was added to the project board`,
      `${CREATED}: Status = Inbox`,
    ]);
  });

  it('keeps the unchanged footer when the create itself is refused', async () => {
    const { code, text } = await run(capture, { refuseMutation: ['createIssue'] });
    expect(code).toBe(EXIT_CANNOT_RUN);
    expect(text).toContain(UNCHANGED);
    expect(text).not.toContain(PARTIAL);
  });
});

describe('set, park and reject, after a field or the label was written', () => {
  const issue = ['--issue', 'gco-portfolio#3'];
  const groomed = [`gco-portfolio#3: Groomed = ${TODAY}`];
  const unlabelled = [...groomed, 'gco-portfolio#3: `needs-triage` removed'];
  const commented = [...unlabelled, 'gco-portfolio#3: grooming rationale posted'];

  it('set: a refused second field names the first', async () => {
    const { code, text } = await run(['set', ...issue, '--effort', 'M', '--priority', 'P1', '--rationale', 'below #7'], {
      refuseWrite: refuseOption('ifo_p1'),
    });
    expect(code).toBe(EXIT_CANNOT_RUN);
    expectPartial(text, ['gco-portfolio#3: Effort = M']);
  });

  it('set: a refused FIRST field keeps the unchanged footer (a pre-write site)', async () => {
    const { code, text } = await run(['set', ...issue, '--effort', 'M'], { refuseWrite: () => true });
    expect(code).toBe(EXIT_CANNOT_RUN);
    expect(text).toContain(UNCHANGED);
    expect(text).not.toContain(PARTIAL);
  });

  it('set --priority: a refused label removal names the fields and the Groomed stamp', async () => {
    const { code, text } = await run(['set', ...issue, '--priority', 'P1', '--rationale', 'below #7'], {
      refuseMutation: ['removeLabelsFromLabelable'],
    });
    expect(code).toBe(EXIT_CANNOT_RUN);
    expectPartial(text, ['gco-portfolio#3: Priority = P1', ...groomed]);
  });

  it('set --priority: a refused rationale comment names the label removal too', async () => {
    const { code, text } = await run(['set', ...issue, '--priority', 'P1', '--rationale', 'below #7'], {
      refuseMutation: ['addComment'],
    });
    expect(code).toBe(EXIT_CANNOT_RUN);
    expectPartial(text, ['gco-portfolio#3: Priority = P1', ...unlabelled]);
  });

  it('park: a refused Status=Watch names the whole grooming', async () => {
    const { code, text } = await run(['park', ...issue, '--rationale', 'later'], {
      refuseWrite: refuseOption('opt_watch'),
    });
    expect(code).toBe(EXIT_CANNOT_RUN);
    expectPartial(text, commented);
  });

  it('park: a refused Groomed stamp keeps the unchanged footer (a pre-write site)', async () => {
    const { code, text } = await run(['park', ...issue, '--rationale', 'later'], {
      refuseWrite: (write) => write.date !== null,
    });
    expect(code).toBe(EXIT_CANNOT_RUN);
    expect(text).toContain(UNCHANGED);
  });

  it('reject: a refused close ("groomed but not closed") names the whole grooming', async () => {
    const { code, text } = await run(['reject', ...issue, '--rationale', 'dead'], { refuseMutation: ['closeIssue'] });
    expect(code).toBe(EXIT_CANNOT_RUN);
    expect(text).toContain('groomed but not closed');
    expectPartial(text, commented);
  });

  it('reject: a refused label removal names the Groomed stamp', async () => {
    const { code, text } = await run(['reject', ...issue, '--rationale', 'dead'], {
      refuseMutation: ['removeLabelsFromLabelable'],
    });
    expect(code).toBe(EXIT_CANNOT_RUN);
    expectPartial(text, groomed);
  });

  it('does not claim a label removal when the repository has no such label', async () => {
    const { code, text } = await run(['park', ...issue, '--rationale', 'later'], {
      triageLabel: false,
      refuseWrite: refuseOption('opt_watch'),
    });
    expect(code).toBe(EXIT_CANNOT_RUN);
    expectPartial(text, [...groomed, 'gco-portfolio#3: grooming rationale posted']);
  });
});

describe('add and link, after the board add', () => {
  it('add: a refused Status seed names the add', async () => {
    const { code, text } = await run(['add', '--issue', 'gco-wiki#99'], { refuseWrite: refuseOption('opt_inbox') });
    expect(code).toBe(EXIT_CANNOT_RUN);
    expectPartial(text, ['gco-wiki#99: labelled `from-human`', 'gco-wiki#99 was added to the project board']);
  });

  it('add: a refused add names the label written before it', async () => {
    const { code, text } = await run(['add', '--issue', 'gco-wiki#99'], { refuseMutation: ['addProjectV2ItemById'] });
    expect(code).toBe(EXIT_CANNOT_RUN);
    expectPartial(text, ['gco-wiki#99: labelled `from-human`']);
  });

  it('add: a refused label keeps the unchanged footer (a pre-write site)', async () => {
    const { code, text } = await run(['add', '--issue', 'gco-wiki#99'], { refuseMutation: ['addLabelsToLabelable'] });
    expect(code).toBe(EXIT_CANNOT_RUN);
    expect(text).toContain(UNCHANGED);
  });

  it('link: a refused sub-issue link names the child it boarded first', async () => {
    const board: Board = { nodes: [issueNode('gco-portfolio', 81)], subIssue: null };
    const { code, text } = await run(['link', '--issue', 'gco-portfolio#79', '--parent', 'gco-portfolio#81'], board);
    expect(code).toBe(EXIT_CANNOT_RUN);
    expect(text).toContain('was NOT hung under gco-portfolio#81');
    expectPartial(text, ['gco-portfolio#79 was added to the project board', 'gco-portfolio#79: Status = Inbox']);
  });

  it('link: a refused seed of the PARENT names the child boarded before it', async () => {
    // Both adds return the same item id, so the second seed is told apart by counting.
    let seeds = 0;
    const { code, text } = await run(['link', '--issue', 'gco-portfolio#79', '--parent', 'gco-portfolio#81'], {
      nodes: [],
      fail: (call) => {
        if (!call.query.includes('updateProjectV2ItemFieldValue')) return undefined;
        seeds += 1;
        if (seeds === 1) return undefined;
        const path = 'updateProjectV2ItemFieldValue';
        return refusedReply({ [path]: null }, [{ path, message: refusalMessage('PVTI_new') }]);
      },
    });
    expect(code).toBe(EXIT_CANNOT_RUN);
    expectPartial(text, [
      'gco-portfolio#79 was added to the project board',
      'gco-portfolio#79: Status = Inbox',
      'gco-portfolio#81 was added to the project board',
    ]);
  });

  it('link: a refused link with both ends already on the board keeps the unchanged footer', async () => {
    const board: Board = { nodes: [issueNode('gco-portfolio', 79), issueNode('gco-portfolio', 81)], subIssue: null };
    const { code, text } = await run(['link', '--issue', 'gco-portfolio#79', '--parent', 'gco-portfolio#81'], board);
    expect(code).toBe(EXIT_CANNOT_RUN);
    expect(text).toContain(UNCHANGED);
  });
});
