/**
 * The Node probe as its own process (`runNodeUnder`): reads `{ codes, inputs }` from stdin and prints the
 * `EngineRun`, under whatever `LC_ALL` it was started with.
 */
import { readFileSync } from 'node:fs';

import { runNode } from './engines.ts';
import type { ProbeInput } from './probe-intl.ts';

const { codes, inputs } = JSON.parse(readFileSync(0, 'utf8')) as { codes: string[]; inputs: Record<string, ProbeInput> };
process.stdout.write(JSON.stringify(runNode(codes, inputs)));
