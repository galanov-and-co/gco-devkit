import { server } from '../msw/server';

// MSW lifecycle for integration tests (registered via
// `jest.integration.config.js` setupFilesAfterEnv).
beforeAll(() => server.enable());
afterEach(() => server.resetHandlers());
afterAll(() => server.disable());
