// The React Native jest environment sets `window` to the global object and
// gives it no `screen`. From react-aria 3.53.0, importing it under
// `NODE_ENV=test` runs `Reflect.has(window.screen, 'orientation')`, which
// throws on `undefined`, so every test that imports gluestack-ui fails before
// it runs. A device never takes that path: it is gated on `NODE_ENV=test`.
// Retire this file once a react-aria release checks `window.screen` before
// reading it.
if (typeof window !== 'undefined' && window.screen === undefined) {
  Reflect.defineProperty(window, 'screen', {
    value: {},
    configurable: true,
    writable: true,
  });
}

export {};
