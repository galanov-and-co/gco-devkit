import { server } from '../msw/server';

// MSW lifecycle for integration tests (registered via
// `jest.integration.config.js` setupFilesAfterEnv). `onUnhandledRequest: 'error'`
// makes an un-mocked network call fail the test loudly.
beforeAll(() => server.listen({ onUnhandledRequest: 'error' }));
afterEach(() => server.resetHandlers());
afterAll(() => server.close());
