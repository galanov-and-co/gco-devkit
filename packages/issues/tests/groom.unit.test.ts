import { describe, expect, it } from 'vitest';

import { EXIT_CANNOT_RUN, EXIT_OK, EXIT_REFUSED } from '../src/gh.js';
import { callsTo, fieldWrites, issueId, makeNode, mutations, run } from './helpers.js';

describe('issues park and issues reject', () => {
  it('parks to Watch, stamps Groomed and posts the rationale', async () => {
    const { code, calls } = await run([
      'park',
      '--issue',
      'gco-portfolio#3',
      '--rationale',
      'revisit after the i18n retrofit lands',
    ]);
    expect(code).toBe(EXIT_OK);
    const writes = fieldWrites(calls);
    expect(writes.some((write) => write.optionId === 'opt_watch')).toBe(true);
    expect(writes.find((write) => write.fieldId === 'PVTF_groomed')?.date).toBe('2026-08-14');
    expect(callsTo(calls, 'addComment')[0]?.variables['body']).toContain('revisit after the i18n retrofit lands');
  });

  it('park stamps Groomed BEFORE it writes Status=Watch', async () => {
    // Separate requests, no transaction: a failure must leave the item groomed-but-not-parked,
    // never parked-with-an-empty-Groomed — the state `start` would later refuse.
    const { calls } = await run(['park', '--issue', 'gco-portfolio#3', '--rationale', 'revisit later']);
    const order = fieldWrites(calls);
    expect(order.findIndex((write) => write.fieldId === 'PVTF_groomed')).toBeLessThan(
      order.findIndex((write) => write.optionId === 'opt_watch'),
    );
  });

  it('park leaves the item groomed, not parked, when the Watch write fails', async () => {
    const { code, text, calls } = await run(['park', '--issue', 'gco-portfolio#3', '--rationale', 'revisit later'], {
      refuseWrite: (write) => write.optionId === 'opt_watch',
    });
    expect(code).toBe(EXIT_CANNOT_RUN);
    expect(fieldWrites(calls).length).toBeGreaterThan(1);
    expect(text).toContain('Groomed = 2026-08-14');
  });

  it('rejects — closes as not planned and stamps Groomed', async () => {
    const { code, calls } = await run([
      'reject',
      '--issue',
      'gco-portfolio#3',
      '--rationale',
      'superseded by the new gate',
    ]);
    expect(code).toBe(EXIT_OK);
    const [close] = callsTo(calls, 'closeIssue');
    expect(close?.query).toContain(`issueId: "${issueId('gco-portfolio', 3)}"`);
    expect(close?.query).toContain('stateReason: NOT_PLANNED');
    expect(fieldWrites(calls).some((write) => write.fieldId === 'PVTF_groomed')).toBe(true);
    // Closed last: the stamp and the rationale are recorded first.
    expect(mutations(calls).at(-1)?.query).toContain('closeIssue(');
  });

  it('reject fails loud, saying it was groomed, when the close fails', async () => {
    const { code, text } = await run(['reject', '--issue', 'gco-portfolio#3', '--rationale', 'dead'], {
      fail: (call) => (call.query.includes('closeIssue(') ? { code: 1, stderr: 'HTTP 403' } : undefined),
    });
    expect(code).toBe(EXIT_CANNOT_RUN);
    expect(text).toContain('groomed but not closed');
  });

  it.each(['park', 'reject'])('%s refuses without --rationale', async (verb) => {
    const { code, text, calls } = await run([verb, '--issue', 'gco-portfolio#3']);
    expect(code).toBe(EXIT_REFUSED);
    expect(text).toContain('--rationale');
    expect(calls).toEqual([]);
  });

  it.each(['park', 'reject'])('%s refuses an archived item and writes nothing', async (verb) => {
    const { code, text, calls } = await run([verb, '--issue', 'gco-portfolio#3', '--rationale', 'x'], {
      item: [makeNode({ isArchived: true })],
    });
    expect(code).toBe(EXIT_REFUSED);
    expect(text).toMatch(/ARCHIVED/);
    expect(mutations(calls)).toEqual([]);
  });
});
