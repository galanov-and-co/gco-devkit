import { DurableObject } from 'cloudflare:workers';

/**
 * A test-only SQLite object with no schema of its own: `post-step.integration.test.ts` applies each captured migration
 * to its storage inside `runInDurableObject`. `tests/entry.ts` exports it and the test config binds it as
 * `POST_STEP_OBJECT`; it never ships, since the host's `src/index.ts` does not export it.
 */
export class PostStepObject extends DurableObject {}
