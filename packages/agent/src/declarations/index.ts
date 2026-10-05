// Every declaration and both package-wide tables, as pure data (D28). The registries read them from here, and
// tests/unit/__snapshots__/declarations.unit.test.ts.snap is its readable overview. Each adapter phase adds its
// declaration and accepts the snapshot's diff.
import type { HarnessDeclaration, ProviderDeclaration } from '../contracts.js';
import { defaults } from './defaults.js';
import { routingTable } from './routing.js';
import { claude } from '../harnesses/claude/harness.js';
import { codex } from '../harnesses/codex/harness.js';
import { pi } from '../harnesses/pi/harness.js';
import { fal } from '../providers/fal/provider.js';

export const harnesses = [claude, codex, pi] as const satisfies readonly HarnessDeclaration[];

export const providers = [fal] as const satisfies readonly ProviderDeclaration[];

export { defaults, routingTable };
