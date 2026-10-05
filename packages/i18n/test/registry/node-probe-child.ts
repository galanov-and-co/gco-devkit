/**
 * The Node probe as its own process, so a test can run it under another default locale (`LC_ALL`), which ICU
 * reads once at startup. Prints the default locale the probe ran under, the build and the judged verdicts.
 */
import { readFileSync } from 'node:fs';

import { runNode } from '../../scripts/probe/engines.ts';
import { buildInputs } from '../../scripts/probe/judge.ts';
import { CLDR_SNAPSHOT, REGISTRY_YAML, openCldr, registryCodes, toResult } from '../../scripts/registry-probe.ts';

const cldr = openCldr(CLDR_SNAPSHOT);
const { codes, scripts } = registryCodes(readFileSync(REGISTRY_YAML, 'utf8'));
const { inputs } = buildInputs(codes, scripts, cldr);
const run = runNode(codes, inputs);
const live = toResult('node', run, codes, cldr, run.raw, 0);
process.stdout.write(JSON.stringify({ defaultLocale: run.raw.defaultLocale, build: run.build, verdicts: live.verdicts }));
