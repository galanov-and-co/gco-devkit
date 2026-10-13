// The one routing table (D18): llm 0.3.1's nine rows, the four tiers renamed to their level, and the media row. A
// cell names its harness as data; each registry filters the table by the declarations' `builds`. No `default` row.
// A media cell's harness is the declared harness whose key the job is sent with, and its model is the provider's
// endpoint.
//
// Each Codex cell names the newest generation of its model line in the model list of the Codex binary the Codex
// harness pins, since the harness refuses an id that list lacks: on 2026-10-13 that binary, 0.157.1, listed
// gpt-6-sol, gpt-6-luna and gpt-6-astra as the newest of the Sol, Luna and Astra lines, each taking its cells'
// efforts. A later Codex lists gpt-6.1-sol too.
//
// A Claude cell names an alias, which the CLI inside the Claude SDK the Claude harness pins resolves: on
// 2026-10-13 that SDK, 0.3.283, gave `fable` as claude-fable-5-1, `opus` as claude-opus-5-5 and `haiku` as
// claude-haiku-4-5-20251001. So the retrieval cell names claude-haiku-5-5 itself: it is the one Claude cell that
// does not follow its alias, and it is edited by hand at the next Haiku generation.
import type { RoutingTable } from '../contracts.js';

export const routingTable = {
  orchestration: {
    kind: 'text',
    cells: [
      { harness: 'claude', model: 'fable', effort: 'high', priority: 0 },
      { harness: 'codex', model: 'gpt-6-astra', effort: 'high', priority: 0 },
    ],
  },
  planning: {
    kind: 'text',
    cells: [
      { harness: 'claude', model: 'fable', effort: 'high', priority: 0 },
      { harness: 'codex', model: 'gpt-6-astra', effort: 'high', priority: 0 },
    ],
  },
  implementation: {
    kind: 'text',
    cells: [
      { harness: 'claude', model: 'opus', effort: 'medium', priority: 1 },
      { harness: 'codex', model: 'gpt-6-luna', effort: 'max', priority: 0 },
    ],
  },
  review: {
    kind: 'text',
    cells: [
      { harness: 'claude', model: 'opus', effort: 'high', priority: 0 },
      { harness: 'codex', model: 'gpt-6-sol', effort: 'high', priority: 0 },
    ],
  },
  max: {
    kind: 'text',
    cells: [
      { harness: 'claude', model: 'fable', effort: 'high', priority: 0 },
      { harness: 'codex', model: 'gpt-6-astra', effort: 'high', priority: 0 },
    ],
  },
  high: {
    kind: 'text',
    cells: [
      { harness: 'claude', model: 'opus', effort: 'high', priority: 0 },
      { harness: 'codex', model: 'gpt-6-sol', effort: 'high', priority: 0 },
    ],
  },
  medium: {
    kind: 'text',
    cells: [
      { harness: 'claude', model: 'opus', effort: 'medium', priority: 0 },
      { harness: 'codex', model: 'gpt-6-sol', effort: 'medium', priority: 0 },
    ],
  },
  basic: {
    kind: 'text',
    cells: [
      { harness: 'claude', model: 'opus', effort: 'low', priority: 1 },
      { harness: 'codex', model: 'gpt-6-luna', effort: 'max', priority: 0 },
    ],
  },
  retrieval: {
    kind: 'text',
    cells: [
      { harness: 'claude', model: 'claude-haiku-5-5', effort: 'high', priority: 1 },
      { harness: 'codex', model: 'gpt-6-luna', effort: 'medium', priority: 0 },
    ],
  },
  'image-high': {
    kind: 'media',
    cells: [
      { harness: 'pi', model: 'openai/gpt-image-2.5/sunburst/edit', effort: 'high', priority: 0 },
    ],
  },
} as const satisfies RoutingTable;

/** A category of the table: the same names in every build, whichever cells a build carries. */
export type Category = keyof typeof routingTable;
