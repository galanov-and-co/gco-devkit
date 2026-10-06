// Every contract case, text and media (D3). The suite selects them by the adapter's kind; an adapter that cannot
// run one says so in its own `by-design/<adapter>.ts`, never here. Step 2.10 adds nine text cases, step 4.0d
// `retry-transient`, step 8.2 the media cases.
import { ackBeforeBuiltinCase } from './ack-before-builtin.js';
import type { ContractCase } from './case.js';
import { continueUndeliveredCase } from './continue-undelivered.js';
import { continueCase } from './continue.js';
import { errorCases } from './errors.js';
import { inputCases } from './input.js';
import { killCase } from './kill.js';
import { mediaCancelCase } from './media-cancel.js';
import { mediaErrorCases } from './media-errors.js';
import { mediaRefusalCase } from './media-refusal.js';
import { mediaResultCase } from './media-result.js';
import { mediaStatusCase } from './media-status.js';
import { mediaSubmitCase } from './media-submit.js';
import { messageAfterEndCase } from './message-after-end.js';
import { messageCase } from './message.js';
import { outputCases } from './output.js';
import { releaseCase } from './release.js';
import { steerRefusedCase } from './steer-refused.js';
import { stopBeforeOutputCase } from './stop-before-output.js';
import { stopCase } from './stop.js';
import { toolArgsCase } from './tool-args.js';
import { toolingCases } from './tooling.js';
import { wakeCase } from './wake.js';

export const cases: readonly ContractCase[] = [
  ...toolingCases,
  toolArgsCase,
  ...outputCases,
  ...inputCases,
  ackBeforeBuiltinCase,
  ...errorCases,
  releaseCase,
  messageCase,
  steerRefusedCase,
  messageAfterEndCase,
  wakeCase,
  continueCase,
  continueUndeliveredCase,
  stopCase,
  killCase,
  stopBeforeOutputCase,
  mediaSubmitCase,
  mediaStatusCase,
  mediaResultCase,
  mediaCancelCase,
  mediaRefusalCase,
  ...mediaErrorCases,
];
