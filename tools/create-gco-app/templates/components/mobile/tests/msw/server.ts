import { setupServer } from 'msw/native';

/**
 * The MSW request-mocking server for integration tests. `msw/native` uses the
 * same interception model the frontend template proves with jsdom, adapted to
 * React Native's fetch (design §5.3/§5.8). Per-test handlers are registered
 * with `server.use(...)`; the lifecycle is wired in `tests/setup/msw.setup.ts`.
 */
export const server = setupServer();
