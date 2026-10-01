import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';

import { models, TABLE } from '../src/routing.js';
import type { Category } from '../src/types.js';

const CATEGORIES: Category[] = [
  'orchestration',
  'planning',
  'implementation',
  'review',
  'max-intelligence',
  'high-intelligence',
  'medium-intelligence',
  'basic-intelligence',
  'retrieval',
];

describe('routing', () => {
  it('is total: every RFC §16 category has a row with both vendors', () => {
    for (const category of CATEGORIES) {
      const row = TABLE[category];
      expect(row.claude).toBeDefined();
      expect(row.codex).toBeDefined();
    }
  });

  it('models() returns exactly two cells, one per provider', () => {
    const cells = models('retrieval');
    expect(cells).toHaveLength(2);
    expect(cells.map((c) => c.provider).sort()).toEqual(['claude', 'codex']);
  });

  it('sorts by priority ascending when priorities differ', () => {
    // implementation: claude priority 1, codex priority 0 — codex must come first
    const cells = models('implementation');
    expect(cells[0]).toMatchObject({ provider: 'codex', priority: 0 });
    expect(cells[1]).toMatchObject({ provider: 'claude', priority: 1 });
  });

  it('preserves table order (claude, codex) on a priority tie', () => {
    // review: both priority 0 — claude declared first in TABLE, must stay first
    const [first, second] = models('review');
    expect(first?.provider).toBe('claude');
    expect(second?.provider).toBe('codex');
    expect(first?.priority).toBe(second?.priority);
  });

  it('every row reproduces the RFC §16 table, retrieval repointed (gco-wiki#350) and astra written gpt-6-astra (#658)', () => {
    expect(TABLE).toMatchObject({
      orchestration: {
        claude: { model: 'fable', effort: 'high', priority: 0 },
        codex: { model: 'gpt-6-astra', effort: 'high', priority: 0 },
      },
      planning: {
        claude: { model: 'fable', effort: 'high', priority: 0 },
        codex: { model: 'gpt-6-astra', effort: 'high', priority: 0 },
      },
      implementation: {
        claude: { model: 'opus', effort: 'medium', priority: 1 },
        codex: { model: 'gpt-5.6-luna', effort: 'max', priority: 0 },
      },
      review: {
        claude: { model: 'opus', effort: 'high', priority: 0 },
        codex: { model: 'gpt-5.6-sol', effort: 'high', priority: 0 },
      },
      'max-intelligence': {
        claude: { model: 'fable', effort: 'high', priority: 0 },
        codex: { model: 'gpt-6-astra', effort: 'high', priority: 0 },
      },
      'high-intelligence': {
        claude: { model: 'opus', effort: 'high', priority: 0 },
        codex: { model: 'gpt-5.6-sol', effort: 'high', priority: 0 },
      },
      'medium-intelligence': {
        claude: { model: 'opus', effort: 'medium', priority: 0 },
        codex: { model: 'gpt-5.6-sol', effort: 'medium', priority: 0 },
      },
      'basic-intelligence': {
        claude: { model: 'opus', effort: 'low', priority: 1 },
        codex: { model: 'gpt-5.6-luna', effort: 'max', priority: 0 },
      },
      retrieval: {
        claude: { model: 'haiku', effort: 'high', priority: 1 },
        codex: { model: 'gpt-5.6-luna', effort: 'medium', priority: 0 },
      },
    });
  });

  it('every codex model id is in the recorded codex model listing (#658)', () => {
    // The slugs codex itself lists, recorded with their fetch date and client
    // version: an id outside it (`astra`) is refused by codex with HTTP 400.
    const listing = JSON.parse(
      readFileSync(new URL('./fixtures/codex-models.json', import.meta.url), 'utf8'),
    ) as { slugs: string[] };
    const codexIds = Object.entries(TABLE).map(([category, row]) => [category, row.codex.model]);
    expect(codexIds).toHaveLength(CATEGORIES.length);
    for (const [category, model] of codexIds) {
      expect(listing.slugs, `${category}: codex model "${model}"`).toContain(model);
    }
  });

  it('models("nope") is both a type error and a runtime refusal', () => {
    expect(() => {
      // @ts-expect-error — not a Category; proves the call site itself does
      // not compile, not just that a cast-bypassed call throws at runtime.
      models('nope');
    }).toThrow(/is not a row of the routing table/);
  });

  it('refuses "toString" and other Object.prototype keys — they are not real rows', () => {
    expect(() => models('toString' as unknown as Category)).toThrow(
      /is not a row of the routing table/,
    );
    expect(() => models('constructor' as unknown as Category)).toThrow(
      /is not a row of the routing table/,
    );
    expect(() => models('hasOwnProperty' as unknown as Category)).toThrow(
      /is not a row of the routing table/,
    );
  });
});
