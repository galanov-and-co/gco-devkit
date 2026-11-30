/**
 * The Node probe as its own process, so a test can run it under another default locale (`LC_ALL`), which ICU
 * reads once at startup. Judges that run against a second one under `SECOND_DEFAULT`, as the committed column was
 * (decisions.md PD-141), and prints the default locale the probe ran under, the build, the judged verdicts and the
 * sets that moved with the default.
 */
import { readFileSync } from 'node:fs';

import { SECOND_DEFAULT, runNode, runNodeUnder } from '../../scripts/probe/engines.ts';
import { buildInputs } from '../../scripts/probe/judge.ts';
import { CLDR_SNAPSHOT, REGISTRY_YAML, openCldr, pinnedFormatjs, registryCodes, toResult } from '../../scripts/registry-probe.ts';

const cldr = openCldr(CLDR_SNAPSHOT);
const { codes, scripts } = registryCodes(readFileSync(REGISTRY_YAML, 'utf8'));
const { inputs } = buildInputs(codes, scripts, cldr);
const run = runNode(codes, inputs);
const second = runNodeUnder(SECOND_DEFAULT.lcAll, codes, inputs);
const formatjs = await pinnedFormatjs(codes, inputs, { cldr });
const live = toResult('node', run, { codes, cldr, reference: run.raw, wallMs: 0, second: second.raw, formatjs });
process.stdout.write(
  JSON.stringify({
    defaultLocale: run.raw.defaultLocale,
    secondDefaultLocale: second.raw.defaultLocale,
    build: run.build,
    verdicts: live.verdicts,
    moved: live.moved,
  }),
);
