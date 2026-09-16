import { describe, expect, it } from 'vitest';

import type { ItemNode } from '../src/board.js';
import { createVerbContext } from '../src/context.js';
import { EXIT_CANNOT_RUN, EXIT_OK, EXIT_REFUSED } from '../src/gh.js';
import { set } from '../src/verbs/set.js';
import { BOARD_NODES, callsTo, ESCALATION_LABEL_ID, fieldWrites, issueId, makeGh, makeNode, mutations, run, TRIAGE_LABEL_ID } from './helpers.js';
import { mutatedSchema } from './schema-fixtures.js';

const issue = ['--issue', 'gco-portfolio#3'];

describe('issues set', () => {
  it('sets a non-priority field by name', async () => {
    const { code, calls } = await run(['set', ...issue, '--effort', 'M']);
    expect(code).toBe(EXIT_OK);
    // `Effort` is the ISSUE's since plan step 4.3: the write is a `setIssueFieldValue` on
    // the issue id, resolved against the ORGANIZATION's field list, not the project's.
    expect(fieldWrites(calls)).toEqual([
      { alias: null, itemId: issueId('gco-portfolio', 3), fieldId: 'IFSS_effort_org', optionId: 'ifo_m', date: null, surface: 'issue' },
    ]);
  });

  it('rejects a value outside the enum without calling gh at all', async () => {
    const { code, text, calls } = await run(['set', ...issue, '--effort', 'XXL']);
    expect(code).toBe(EXIT_REFUSED);
    expect(text).toContain('XXL');
    expect(text).toContain('Valid: XS (xs), S (s), M (m), L (l)');
    expect(calls).toEqual([]);
  });

  it('resolves --effort by key or by display name, in any case, to the identical mutation', async () => {
    const writes = await Promise.all(
      ['xs', 'XS', 'Xs'].map(async (value) => {
        const { code, calls } = await run(['set', ...issue, '--effort', value]);
        expect(code, value).toBe(EXIT_OK);
        return mutations(calls).map((call) => call.query);
      }),
    );
    expect(writes[0]).toHaveLength(1);
    expect(writes[0]?.[0]).toContain('"ifo_xs"');
    expect(writes[1]).toEqual(writes[0]);
    expect(writes[2]).toEqual(writes[0]);
  });

  it('refuses --effort xsmall, printing the display form and the key of every option', async () => {
    const { code, text, calls } = await run(['set', ...issue, '--effort', 'xsmall']);
    expect(code).toBe(EXIT_REFUSED);
    expect(text).toContain('issues set: `xsmall` is not a valid Effort.');
    const valid = /Valid: (.*)/.exec(text)?.[1] ?? '';
    const pairs = valid.split(', ').map((entry) => /^(\S+) \((\S+)\)$/.exec(entry)?.slice(1));
    expect(pairs).toEqual([['XS', 'xs'], ['S', 's'], ['M', 'm'], ['L', 'l']]);
    expect(calls).toEqual([]);
  });

  it('matches the KEY, not only a lowercased name: an overridden key resolves to its display option', async () => {
    const schema = mutatedSchema((raw) => {
      const effort = raw.fields.find((field) => field['key'] === 'effort') as { options: Array<Record<string, unknown>> };
      effort.options[0]!['key'] = 'extra-small';
    });
    const { gh, calls } = makeGh();
    const lines: string[] = [];
    const context = createVerbContext({ gh, schema, flags: { issue: 'gco-portfolio#3', effort: 'Extra-Small' }, log: (line = '') => lines.push(line) });
    expect(await set(context)).toBe(EXIT_OK);
    expect(lines).toContain('gco-portfolio#3: Effort = XS');
    expect(mutations(calls)[0]?.query).toContain('"ifo_xs"');
  });

  it('resolves --priority by key, writing the display option', async () => {
    const upper = await run(['set', ...issue, '--priority', 'P1', '--rationale', 'below gco-devkit#7']);
    const lower = await run(['set', ...issue, '--priority', 'p1', '--rationale', 'below gco-devkit#7']);
    expect(lower.code).toBe(upper.code);
    expect(mutations(lower.calls).map((call) => call.query)).toEqual(mutations(upper.calls).map((call) => call.query));
    expect(lower.text).toContain('Priority = P1');
  });

  it('refuses --status outright — Status is not this verb to write', async () => {
    const { code, text, calls } = await run(['set', ...issue, '--status', 'In Progress']);
    expect(code).toBe(EXIT_REFUSED);
    expect(text).toMatch(/issues:start|issues:park/);
    expect(calls).toEqual([]);
  });

  it('refuses when no field was named', async () => {
    const { code, text } = await run(['set', ...issue]);
    expect(code).toBe(EXIT_REFUSED);
    expect(text).toMatch(/no field/i);
  });

  it('refuses an unparseable --issue', async () => {
    const { code } = await run(['set', '--issue', 'nonsense', '--effort', 'M']);
    expect(code).toBe(EXIT_REFUSED);
  });

  it('refuses when the issue is not a project item', async () => {
    const { code, text } = await run(['set', '--issue', 'gco-wiki#999', '--effort', 'M']);
    expect(code).toBe(EXIT_REFUSED);
    expect(text).toMatch(/issues:add/);
  });

  it('never scans the board for a write that prints no band', async () => {
    const { calls } = await run(['set', ...issue, '--effort', 'M']);
    expect(calls.some((call) => call.query.includes('items(first:'))).toBe(false);
  });

  describe('--priority', () => {
    const rationale = ['--rationale', 'less severe than #7 — no data loss'];

    it('prints the target band before writing, and writes Priority and Groomed', async () => {
      const { code, text, calls } = await run(['set', ...issue, '--priority', 'P1', ...rationale]);
      expect(code).toBe(EXIT_OK);
      expect(text).toContain('P1');
      expect(text).toContain('gco-devkit#7');
      expect(fieldWrites(calls).map((write) => [write.surface, write.fieldId, write.optionId ?? write.date])).toEqual([
        ['issue', 'IFSS_priority_org', 'ifo_p1'],
        ['issue', 'IFD_groomed', '2026-08-14'],
      ]);
    });

    it('removes needs-triage and posts the rationale as a comment', async () => {
      const { calls } = await run(['set', ...issue, '--priority', 'P1', ...rationale]);
      const [removal] = callsTo(calls, 'removeLabelsFromLabelable');
      expect(removal?.query).toContain(`labelableId: "${issueId('gco-portfolio', 3)}"`);
      expect(removal?.query).toContain(`labelIds: ["${TRIAGE_LABEL_ID}"]`);
      const [comment] = callsTo(calls, 'addComment');
      expect(comment?.variables['body']).toContain('less severe than #7');
      expect(comment?.variables['body']).toMatch(/^\*\*Grooming rationale\*\*/);
    });

    it('skips the label removal when the repository has no needs-triage label', async () => {
      const { code, calls } = await run(['set', ...issue, '--priority', 'P1', ...rationale], { triageLabel: false });
      expect(code).toBe(EXIT_OK);
      expect(callsTo(calls, 'removeLabelsFromLabelable')).toEqual([]);
      expect(callsTo(calls, 'addComment')).toHaveLength(1);
    });

    it('says the label was removed only when it was, and says why when it was not', async () => {
      const removed = await run(['set', ...issue, '--priority', 'P1', ...rationale]);
      expect(removed.text).toContain('gco-portfolio#3: rationale recorded, `needs-triage` removed.');

      const skipped = await run(['set', ...issue, '--priority', 'P1', ...rationale], { triageLabel: false });
      expect(skipped.text).not.toContain('`needs-triage` removed');
      expect(skipped.text).toContain(
        'gco-portfolio#3: rationale recorded; galanov-and-co/gco-portfolio has no `needs-triage` label, so there was none to remove.',
      );
    });

    it('refuses without --rationale — and prints the band first, not after', async () => {
      const { code, text } = await run(['set', ...issue, '--priority', 'P1']);
      expect(code).toBe(EXIT_REFUSED);
      expect(text).toContain('--rationale');
      expect(text).toContain('gco-devkit#7');
      expect(text.indexOf('gco-devkit#7')).toBeLessThan(text.indexOf('--priority requires --rationale'));
    });

    it('refuses a rationale that cites no issue, having printed the band first', async () => {
      const { code, text } = await run(['set', ...issue, '--priority', 'P1', '--rationale', 'it feels urgent']);
      expect(code).toBe(EXIT_REFUSED);
      expect(text).toMatch(/cite/i);
      // Guard the ordering: indexOf returns -1 when the band is absent.
      expect(text).toContain('gco-devkit#7');
      expect(text.indexOf('gco-devkit#7')).toBeLessThan(text.indexOf('must cite'));
    });

    it('refuses a rationale whose only citation is the item being groomed', async () => {
      const { code, text, calls } = await run([
        'set',
        ...issue,
        '--priority',
        'P1',
        '--rationale',
        'gco-portfolio#3 is worse than it looks',
      ]);
      expect(code).toBe(EXIT_REFUSED);
      expect(text).toMatch(/itself is not a comparison/);
      expect(mutations(calls)).toEqual([]);
    });

    it('accepts a rationale that cites the item alongside a peer', async () => {
      const { code, calls } = await run([
        'set',
        ...issue,
        '--priority',
        'P1',
        '--rationale',
        'gco-portfolio#3 sits just below #7 — smaller blast radius',
      ]);
      expect(code).toBe(EXIT_OK);
      expect(fieldWrites(calls).some((write) => write.optionId === 'ifo_p1')).toBe(true);
    });

    it('writes nothing on either refusal', async () => {
      for (const extra of [[], ['--rationale', 'it feels urgent']]) {
        const { calls } = await run(['set', ...issue, '--priority', 'P1', ...extra]);
        expect(mutations(calls)).toEqual([]);
      }
    });

    /** 40 P0 occupants plus the item being groomed. */
    function bigBand(): ItemNode[] {
      return Array.from({ length: 40 }, (_, index) =>
        makeNode({
          id: `PVTI_${index}`,
          fields: { Status: 'Ready', Priority: 'P0' },
          content: {
            number: 100 + index,
            title: `Occupant ${index}`,
            url: `https://github.com/galanov-and-co/gco-wiki/issues/${100 + index}`,
            repository: { nameWithOwner: 'galanov-and-co/gco-wiki' },
          },
        }),
      ).concat(makeNode());
    }

    it('prints a large band in full — no cap is enforced and none exists', async () => {
      const { code, text } = await run(['set', ...issue, '--priority', 'P0', ...rationale], { band: bigBand() });
      expect(code).toBe(EXIT_OK);
      for (const index of [0, 20, 39]) expect(text).toContain(`Occupant ${index}`);
      expect(text).not.toMatch(/band is full|capped at|too many|at capacity/i);
    });

    it('fetches every occupant of a large band', async () => {
      const comments = Object.fromEntries(
        Array.from({ length: 40 }, (_, index) => [
          String(100 + index),
          [`**Grooming rationale**\n\nranked against #7 — occupant ${index}`],
        ]),
      );
      const { code, text } = await run(['set', ...issue, '--priority', 'P0', ...rationale], { band: bigBand(), comments });
      expect(code).toBe(EXIT_OK);
      expect(text).toContain('ranked against #7 — occupant 39');
      expect(text).not.toContain('rationale not fetched');
    });

    it('batches the whole band into one call rather than one per occupant', async () => {
      const { calls } = await run(['set', ...issue, '--priority', 'P0', ...rationale], { band: bigBand() });
      const batches = calls.filter((call) => call.query.includes('comments(last:'));
      expect(batches).toHaveLength(1);
      expect(batches[0]?.query).toContain('o0: repository(');
      expect(batches[0]?.query).toContain('o39: repository(');
    });

    it('splits a band past 50 occupants into one aliased read per 50', async () => {
      const band = Array.from({ length: 120 }, (_, index) =>
        makeNode({
          id: `PVTI_${index}`,
          fields: { Priority: 'P0' },
          content: { number: 1000 + index, repository: { nameWithOwner: 'galanov-and-co/gco-wiki' } },
        }),
      );
      const { code, calls } = await run(['set', ...issue, '--priority', 'P0', ...rationale], { band });
      expect(code).toBe(EXIT_OK);
      expect(calls.filter((call) => call.query.includes('comments(last:'))).toHaveLength(3);
    });

    it('degrades ONE line when a single occupant is inaccessible, never the band', async () => {
      const { code, text } = await run(['set', ...issue, '--priority', 'P0', ...rationale], {
        band: bigBand(),
        comments: { 100: null, 101: ['**Grooming rationale**\n\nsurvives the partial failure'] },
      });
      expect(code).toBe(EXIT_OK);
      expect(text).toContain('(rationale unavailable)');
      expect(text).toContain('survives the partial failure');
    });

    // Measured 2026-09-16 against the live API: a value predicate GitHub cannot parse is
    // DROPPED, not refused — `project:galanov-and-co/6 field.start-date:"P1"` returned 693,
    // the whole board. So the band read can come back broad rather than empty, and the empty
    // branch that names the query never runs. These fixtures are that reply: the double is
    // told to return the band regardless of the qualifier, exactly as GitHub did.
    it('refuses rather than printing when the band read comes back broad', async () => {
      const wholeBoard = [
        makeNode({ id: 'PVTI_x', fields: { Priority: 'P0' }, content: { number: 100, repository: { nameWithOwner: 'galanov-and-co/gco-wiki' } } }),
        makeNode({ id: 'PVTI_y', fields: { Priority: 'P2' }, content: { number: 101, repository: { nameWithOwner: 'galanov-and-co/gco-wiki' } } }),
        makeNode({ id: 'PVTI_z', fields: {}, content: { number: 102, repository: { nameWithOwner: 'galanov-and-co/gco-wiki' } } }),
      ];
      const { code, text, calls } = await run(['set', ...issue, '--priority', 'P0', ...rationale], { band: wholeBoard });
      expect(code).toBe(EXIT_CANNOT_RUN);
      expect(text).toContain('read back 2 of 3 item(s) that are not in it');
      expect(text).toContain('gco-wiki#101 = P2');
      expect(text).toContain('gco-wiki#102 = unset');
      // The query is named on THIS branch, which is the one a broken qualifier reaches.
      expect(text).toContain('project:galanov-and-co/6 field.priority:"P0"');
      // And nothing was written: a groomer never saw a band to rank into.
      expect(mutations(calls)).toEqual([]);
    });

    it('does not read rationales for a band it is about to refuse', async () => {
      const wholeBoard = Array.from({ length: 60 }, (_, index) =>
        makeNode({
          id: `PVTI_${index}`,
          fields: { Priority: index === 0 ? 'P0' : 'P3' },
          content: { number: 200 + index, repository: { nameWithOwner: 'galanov-and-co/gco-wiki' } },
        }),
      );
      const { code, calls } = await run(['set', ...issue, '--priority', 'P0', ...rationale], { band: wholeBoard });
      expect(code).toBe(EXIT_CANNOT_RUN);
      expect(calls.filter((call) => call.query.includes('comments(last:'))).toEqual([]);
    });

    it('prints a band whose every occupant really carries the value', async () => {
      const { code, text } = await run(['set', ...issue, '--priority', 'P0', ...rationale], { band: bigBand() });
      expect(code).toBe(EXIT_OK);
      expect(text).not.toContain('not in the band');
    });

    it('says so plainly when the band is empty', async () => {
      const { code, text } = await run(['set', ...issue, '--priority', 'P3', ...rationale]);
      expect(code).toBe(EXIT_OK);
      expect(text).toMatch(/no items/i);
    });

    it('fails loud and echoes the intended write when the field edit fails', async () => {
      const { code, text } = await run(['set', ...issue, '--priority', 'P1', ...rationale], { refuseWrite: () => true });
      expect(code).toBe(EXIT_CANNOT_RUN);
      expect(text).toContain('gco-portfolio#3');
      expect(text).toContain('less severe than #7');
    });

    it('a band print carries each occupant title and rationale, and excludes the subject', async () => {
      const { code, text, calls } = await run(['set', ...issue, '--priority', 'P1', '--rationale', 'below #7'], {
        comments: { 7: ['**Grooming rationale**\n\nthe vacuity class, one repo'] },
      });
      expect(code).toBe(EXIT_OK);
      expect(text).toContain('gco-devkit#7  Secrets scan passes while scanning nothing');
      expect(text).toContain('the vacuity class, one repo');
      // Bind the read to the call site, not to the fixture: the double returns whole nodes
      // whatever the query asked for. Since plan step 4.5 the band is ONE SEARCH — no board
      // page is fetched at all — and the search carries the band as a value qualifier.
      const [search] = calls.filter((call) => call.query.includes('issueCount'));
      expect(search?.pool).toBe('search');
      expect(search?.variables['q']).toBe('project:galanov-and-co/6 field.priority:"P1"');
      expect(search?.query).toContain('repository { nameWithOwner }');
      expect(search?.query).toContain('title');
      expect(calls.some((call) => call.query.includes('items(first:'))).toBe(false);
      const band = text.split('P1 — the band you are ranking into')[1]?.split('\n\n')[0] ?? '';
      expect(band).not.toContain('gco-portfolio#3');
    });

    it('excludes the subject from its own band when it is being re-ranked within it', async () => {
      // The fixture above leaves the subject's band empty, so it cannot tell an excluded
      // subject from an absent one. Here #3 already sits at P1 beside #7.
      const nodes = [makeNode({ fields: { Priority: 'P1' } }), BOARD_NODES[1] ?? makeNode()];
      const { code, text } = await run(['set', ...issue, '--priority', 'P1', '--rationale', 'below #7'], { nodes });
      expect(code).toBe(EXIT_OK);
      const band = text.split('P1 — the band you are ranking into')[1]?.split('\n\n')[0] ?? '';
      expect(band).toContain('gco-devkit#7');
      expect(band).toContain('1 item(s):');
      expect(band).not.toContain('gco-portfolio#3');
    });

    it('lists the band when a rationale batch cannot run, marking those lines unavailable', async () => {
      const { code, text } = await run(['set', ...issue, '--priority', 'P1', '--rationale', 'below #7'], {
        fail: (call) => (call.query.includes('comments(last:') ? { code: 1, stderr: 'HTTP 502' } : undefined),
      });
      expect(code).toBe(EXIT_OK);
      expect(text).toContain('gco-devkit#7');
      expect(text).toContain('(rationale unavailable)');
    });

    it('fails loud when the band READ itself cannot run', async () => {
      const { code, text } = await run(['set', ...issue, '--priority', 'P1', '--rationale', 'below #7'], {
        fail: (call) => (call.query.includes('issueCount') ? { code: 1, stderr: 'HTTP 502' } : undefined),
      });
      expect(code).toBe(EXIT_CANNOT_RUN);
      expect(text).toContain('Nothing was written');
    });
  });

  // Plan step 5.0. `needs-human` is the escalation marker the agent runtime reads, and the
  // two flags are its only writers — a flag rather than a verb, so the `issues:*` script
  // block is unchanged and no repository re-runs `install-scripts`.
  describe('--escalate and --resolve', () => {
    /** `gco-portfolio#3`, already ranked — the state escalation is allowed from. */
    const ranked = [makeNode({ fields: { Priority: 'P2' } }), BOARD_NODES[1] ?? makeNode()];

    it('applies needs-human to an issue that is already ranked', async () => {
      const { code, calls } = await run(['set', ...issue, '--escalate'], { nodes: ranked });
      expect(code).toBe(EXIT_OK);
      const [applied] = callsTo(calls, 'addLabelsToLabelable');
      expect(applied?.query).toContain(`labelableId: "${issueId('gco-portfolio', 3)}"`);
      expect(applied?.query).toContain(`labelIds: ["${ESCALATION_LABEL_ID}"]`);
    });

    it('escalates in the same call that ranks the item', async () => {
      const { code, calls } = await run(
        ['set', ...issue, '--priority', 'P1', '--rationale', 'below gco-devkit#7', '--escalate'],
        { issueLabels: ['needs-triage'] },
      );
      expect(code).toBe(EXIT_OK);
      expect(fieldWrites(calls).map((write) => write.optionId ?? write.date)).toEqual(['ifo_p1', '2026-08-14']);
      expect(callsTo(calls, 'addLabelsToLabelable')).toHaveLength(1);
    });

    // An escalated item is RANKED, not parked: the runtime that reads `needs-human` has to be
    // able to order what it finds. So the band must already be set, or be set in this call.
    it('refuses to escalate an item with no Priority, and writes nothing', async () => {
      const { code, text, calls } = await run(['set', ...issue, '--escalate']);
      expect(code).toBe(EXIT_REFUSED);
      expect(text).toContain('issues set: gco-portfolio#3 has no Priority, so it cannot be escalated.');
      expect(text).toContain('--priority');
      expect(mutations(calls)).toEqual([]);
    });

    it('removes needs-human from an issue carrying it', async () => {
      const { code, calls } = await run(['set', ...issue, '--resolve'], { issueLabels: ['needs-human'] });
      expect(code).toBe(EXIT_OK);
      const [removal] = callsTo(calls, 'removeLabelsFromLabelable');
      expect(removal?.query).toContain(`labelableId: "${issueId('gco-portfolio', 3)}"`);
      expect(removal?.query).toContain(`labelIds: ["${ESCALATION_LABEL_ID}"]`);
    });

    // IDEMPOTENT, and the assertion is the ABSENCE of the mutation, not the exit code: a
    // caller retrying a resume must not fail on its second attempt, and must not spend a
    // write re-removing what is already gone.
    it('exits 0 and sends no mutation when the issue does not carry needs-human', async () => {
      const { code, text, calls } = await run(['set', ...issue, '--resolve'], { issueLabels: ['needs-triage'] });
      expect(code).toBe(EXIT_OK);
      expect(callsTo(calls, 'removeLabelsFromLabelable')).toEqual([]);
      expect(mutations(calls)).toEqual([]);
      expect(text).toContain('gco-portfolio#3: `needs-human` was not on it — nothing to remove.');
    });

    it('refuses both flags at once, before any call', async () => {
      const { code, text, calls } = await run(['set', ...issue, '--escalate', '--resolve']);
      expect(code).toBe(EXIT_REFUSED);
      expect(text).toContain('issues set: --escalate and --resolve are opposites — pass one, not both.');
      expect(calls).toEqual([]);
    });
  });
});
