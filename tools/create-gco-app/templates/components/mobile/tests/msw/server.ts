// `@msw/react-native` adds the globals `msw` needs under React Native, so it loads before the handlers import `msw`.
import { network } from '@msw/react-native';

import { handlers } from './handlers';

/**
 * The MSW request-mocking server for integration tests. `@msw/react-native`
 * uses the same interception model the website template proves with jsdom,
 * adapted to React Native's fetch (`portfolio/rules/mobile/testing.md` §1). It is seeded with the DEFAULT
 * handlers in `./handlers`; per-test handlers are registered with
 * `server.use(...)` and dropped again by `afterEach(server.resetHandlers)`. The
 * lifecycle is wired in `tests/setup/msw.setup.ts`. `onUnhandledFrame: 'error'`
 * makes an un-mocked network call fail the test loudly.
 */
network.configure({ handlers, onUnhandledFrame: 'error' });

export { network as server };
