// The one routing table (D18): llm 0.3.1's nine rows, the four tiers renamed to their level, and the media row. A
// cell names its harness as data; each registry filters the table by the declarations' `builds`. No `default` row.
// A media cell's harness is the declared harness whose key the job is sent with, and its model is the provider's
// endpoint.
//
// Every text row tries Claude first: its claude cell is at priority 0 and its codex cell at 1 (owner, 2026-11-21).
// The max row runs both cells at xhigh (owner, 2026-11-21).
//
// Every cell names an exact model id, no alias. The Claude cells name claude-opus-5-5, the newest Opus, except the
// basic row's, claude-sonnet-5-5 at high (owner, 2026-11-21), and the retrieval row's, claude-haiku-5-5; each is
// edited by hand at the next generation.
//
// Each Codex cell names the newest generation of its model line in the model list of the Codex binary the Codex
// harness pins, since the harness refuses an id that list lacks: on 2026-11-21 that binary, 0.169.0, listed
// gpt-6.2-sol, gpt-6-luna and gpt-6.2-astra as the newest of the Sol, Luna and Astra lines, each taking its cells'
// efforts; no Luna after gpt-6-luna.
import type { RoutingTable } from '../contracts.js';

export const routingTable = {
  orchestration: {
    kind: 'text',
    cells: [
      { harness: 'claude', model: 'claude-opus-5-5', effort: 'high', priority: 0 },
      { harness: 'codex', model: 'gpt-6.2-astra', effort: 'high', priority: 1 },
    ],
  },
  planning: {
    kind: 'text',
    cells: [
      { harness: 'claude', model: 'claude-opus-5-5', effort: 'high', priority: 0 },
      { harness: 'codex', model: 'gpt-6.2-astra', effort: 'high', priority: 1 },
    ],
  },
  implementation: {
    kind: 'text',
    cells: [
      { harness: 'claude', model: 'claude-opus-5-5', effort: 'medium', priority: 0 },
      { harness: 'codex', model: 'gpt-6-luna', effort: 'max', priority: 1 },
    ],
  },
  review: {
    kind: 'text',
    cells: [
      { harness: 'claude', model: 'claude-opus-5-5', effort: 'high', priority: 0 },
      { harness: 'codex', model: 'gpt-6.2-sol', effort: 'high', priority: 1 },
    ],
  },
  max: {
    kind: 'text',
    cells: [
      { harness: 'claude', model: 'claude-opus-5-5', effort: 'xhigh', priority: 0 },
      { harness: 'codex', model: 'gpt-6.2-astra', effort: 'xhigh', priority: 1 },
    ],
  },
  high: {
    kind: 'text',
    cells: [
      { harness: 'claude', model: 'claude-opus-5-5', effort: 'high', priority: 0 },
      { harness: 'codex', model: 'gpt-6.2-sol', effort: 'high', priority: 1 },
    ],
  },
  medium: {
    kind: 'text',
    cells: [
      { harness: 'claude', model: 'claude-opus-5-5', effort: 'medium', priority: 0 },
      { harness: 'codex', model: 'gpt-6.2-sol', effort: 'medium', priority: 1 },
    ],
  },
  basic: {
    kind: 'text',
    cells: [
      { harness: 'claude', model: 'claude-sonnet-5-5', effort: 'high', priority: 0 },
      { harness: 'codex', model: 'gpt-6-luna', effort: 'max', priority: 1 },
    ],
  },
  retrieval: {
    kind: 'text',
    cells: [
      { harness: 'claude', model: 'claude-haiku-5-5', effort: 'high', priority: 0 },
      { harness: 'codex', model: 'gpt-6-luna', effort: 'medium', priority: 1 },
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
