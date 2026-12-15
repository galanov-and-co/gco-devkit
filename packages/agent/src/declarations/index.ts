// Every declaration and both package-wide tables, as pure data. The registries read them from here, and
// tests/unit/__snapshots__/declarations.unit.test.ts.snap is its readable overview. A new adapter adds its
// declaration and accepts the snapshot's diff.
import type { HarnessDeclaration, ProviderDeclaration } from '../contracts.js';
import { fal } from '../providers/fal/provider.js';
import { claude } from './claude.js';
import { codex } from './codex.js';
import { defaults } from './defaults.js';
import { pi } from './pi.js';
import { routingTable } from './routing.js';

export const harnesses = [claude, codex, pi] as const satisfies readonly HarnessDeclaration[];

export const providers = [fal] as const satisfies readonly ProviderDeclaration[];

export { defaults, routingTable };
