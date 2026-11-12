// The contract suite on fal's media provider (D3), with the owner's fal key and the decoys set: every media case runs
// on the provider's own calls, or is refused by design from tests/contract/by-design/fal.ts. Each job is one image at
// the endpoint's lowest quality and smallest named size, its reference uploaded and signed (D16 (b)). `AGENT_RECORD=1`
// (`pnpm test:record`) writes each case's exchanges, with no `Authorization` value, no bytes and no link fal handed
// out (tests/live/fal-recorder.ts).
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

import { routingTable } from '../../src/declarations/routing.js';
import { falError } from '../../src/providers/fal/errors.js';
import { createFalMedia } from '../../src/providers/fal/media.js';
import { fal } from '../../src/providers/fal/provider.js';
import { byDesign } from '../contract/by-design/fal.js';
import { FAL_VENDOR, FAL_VERSION } from '../contract/replay/fal.js';
import { contractSuite, live, type MediaContractAdapter } from '../contract/suite.js';
import { falKey } from './credentials.js';
import { falRecorderOn } from './fal-recorder.js';
import { liveFetch } from './setup.js';

const REFERENCE = new Uint8Array(
  readFileSync(join(import.meta.dirname, '../fixtures/reference.png')),
);
const PROMPT = 'Redraw this scene as a flat paper cut-out, keeping the moon and the hill.';

const recorder = falRecorderOn(liveFetch);

const adapter: MediaContractAdapter = {
  declaration: fal,
  endpoint: routingTable['image-high'].cells[0].model,
  effort: 'low',
  auth: { provider: 'fal', apiKey: live ? falKey() : 'no-live-key' },
  input: { prompt: PROMPT, images: [REFERENCE], size: 'square' },
  // A size the endpoint's schema refuses once the job runs (`probes/fal-live-report.md` A4, `greater_than`).
  refusedInput: { prompt: PROMPT, images: [REFERENCE], size: { width: -1, height: 0 } },
  media: () => {
    recorder.reset();
    return {
      provider: createFalMedia({ fetch: recorder.fetch }),
      sent: () =>
        recorder.frames().map(({ request }) => ({ method: request.method, url: request.url })),
    };
  },
  recorded: () => ({
    vendor: FAL_VENDOR,
    version: FAL_VERSION,
    recorded: { frames: recorder.frames() },
  }),
  // The last reply that carried fal's error body, with the kind the adapter gives it.
  errorFrame: () => {
    for (const frame of recorder.frames().reverse()) {
      if (!('response' in frame)) continue;
      const error = falError(frame.response.status, frame.response.body);
      if (error !== undefined)
        return {
          kind: error.kind,
          frame: { vendor: FAL_VENDOR, version: FAL_VERSION, frames: [frame] },
        };
    }
    return undefined;
  },
};

contractSuite(adapter, 'live', { byDesign });
