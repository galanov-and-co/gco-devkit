// The one routing table (D18): llm 0.3.1's nine rows, the four tiers renamed to their level, and the media row. A
// cell names its harness as data; each registry filters the table by the declarations' `builds`. No `default` row.
// A media cell's harness is the declared harness whose key the job is sent with, and its model is the provider's
// endpoint.
//
// Each cell names the newest generation of its model line. A Claude cell names the CLI's alias, which the CLI
// resolves: on 2026-10-13, CLI 2.1.296 gave `fable` as claude-fable-5-1, `opus` as claude-opus-5-5 and `haiku` as
// claude-haiku-5-5. A Codex cell names an id from the Codex CLI's model list: on 2026-10-13, codex-cli 0.160.0
// listed gpt-6.1-sol, gpt-6-luna and gpt-6-astra as the newest of the Sol, Luna and Astra lines, each taking its
// cells' efforts.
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
      { harness: 'codex', model: 'gpt-6.1-sol', effort: 'high', priority: 0 },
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
      { harness: 'codex', model: 'gpt-6.1-sol', effort: 'high', priority: 0 },
    ],
  },
  medium: {
    kind: 'text',
    cells: [
      { harness: 'claude', model: 'opus', effort: 'medium', priority: 0 },
      { harness: 'codex', model: 'gpt-6.1-sol', effort: 'medium', priority: 0 },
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
      { harness: 'claude', model: 'haiku', effort: 'high', priority: 1 },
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
