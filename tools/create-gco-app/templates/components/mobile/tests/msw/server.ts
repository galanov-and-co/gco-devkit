import { setupServer } from 'msw/native';

import { handlers } from './handlers';

/**
 * The MSW request-mocking server for integration tests. `msw/native` uses the
 * same interception model the frontend template proves with jsdom, adapted to
 * React Native's fetch (`portfolio/rules/mobile/testing.md` §1). It is seeded with the DEFAULT
 * handlers in `./handlers`; per-test handlers are registered with
 * `server.use(...)` and dropped again by `afterEach(server.resetHandlers)`. The
 * lifecycle is wired in `tests/setup/msw.setup.ts`.
 */
export const server = setupServer(...handlers);
