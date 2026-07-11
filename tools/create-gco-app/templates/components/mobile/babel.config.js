module.exports = function (api) {
  api.cache(true);
  return {
    presets: ['babel-preset-expo'],
    // react-native-worklets/plugin powers react-native-reanimated 4 (which backs
    // gluestack-ui's Overlay/Toast animations via @legendapp/motion). Reanimated
    // 4 moved its Babel plugin into react-native-worklets; it MUST be listed last.
    plugins: ['react-native-worklets/plugin'],
  };
};
