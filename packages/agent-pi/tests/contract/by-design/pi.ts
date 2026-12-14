// Pi's cases refused by design (D3). A spent key's 429 and a content-policy body cannot be provoked on purpose:
// live, each is refused by name, and replay runs its docs frame, built from fal's and OpenRouter's documented error
// bodies as the pinned pi-ai formats them. A failing structured answer cannot be provoked either, and replays a live
// capture. Two cases do not arise on Pi at all.
import type { ByDesign } from '../../../../agent/tests/contract/cases/case.js';

export const byDesign: ByDesign = [
  // The vendor constrains the answer to the schema (a strict `response_format`), so a failing answer arrives only
  // when the constrained decoder degenerates, which no prompt can time. Four live record runs on openai/gpt-5-nano,
  // 2026-10-05, under `multipleOf: 7`: the first two ended `invalid_output` (the second's answer a runaway number
  // that parses to a non-integer); the last two ended `done`, the answer passing the schema. The frame is the
  // second run's capture, a live capture and not a docs frame: whole but for the vendor's encrypted reasoning, which
  // the recorder's scrubber replaced after the capture.
  {
    case: 'output-invalid',
    reason: 'cannot be provoked',
    frame: 'tests/contract/recordings/pi/output-invalid.json',
  },
  {
    case: 'error-limit',
    reason: 'cannot be provoked',
    frame: 'tests/contract/recordings/pi/error-limit.json',
  },
  {
    case: 'error-refusal',
    reason: 'cannot be provoked',
    frame: 'tests/contract/recordings/pi/error-refusal.json',
  },
  {
    case: 'error-limit-reset',
    reason: 'does not arise',
    why: 'a Pi limit carries no reset time: a failed request reaches the adapter as one string, its status and its body, and no response header does (`pi-ai` `dist/api/openai-completions.js` l.436-452 sets `errorMessage` from `dist/utils/error-body.js` l.17-32 and l.139-146)',
  },
  {
    case: 'release',
    reason: 'does not arise',
    why: 'Pi runs in the host process and has no vendor process to leave behind: the one place it starts a process is a tool’s command (`pi-durable` `dist/env/node.js` l.115 and l.787, with l.262 on Windows); tests/unit/pi-close.unit.test.ts proves its Harness is released',
  },
];
