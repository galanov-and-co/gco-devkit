# Changelog

## [2.1.0](https://github.com/galanov-and-co/gco-devkit/compare/gco-doctor-v2.0.1...gco-doctor-v2.1.0) (2026-08-09)


### Features

* **i18n:** scaffold the en-XA pseudo-locale with enforcement gates ([#162](https://github.com/galanov-and-co/gco-devkit/issues/162)) ([dd63166](https://github.com/galanov-and-co/gco-devkit/commit/dd63166593d0caa174efae8f86dd15c542915b8d))
* **scaffold:** declare project locales in the manifest ([#130](https://github.com/galanov-and-co/gco-devkit/issues/130)) ([c065418](https://github.com/galanov-and-co/gco-devkit/commit/c065418ef9afa1c783faa321747287b7444a0360))
* **scaffolder:** add frontend i18n runtime by default ([#150](https://github.com/galanov-and-co/gco-devkit/issues/150)) ([afaf43f](https://github.com/galanov-and-co/gco-devkit/commit/afaf43f244c1b19e101e2370adafbacf2411f44c))

## [2.0.1](https://github.com/galanov-and-co/gco-devkit/compare/gco-doctor-v1.0.0...gco-doctor-v2.0.1) (2026-07-18)


### ⚠ BREAKING CHANGES

* **devkit:** \`create-gco-app check\` is removed. Use \`gco-doctor\` instead.

### Features

* **ci:** read GitHub Packages via one organization secret ([#57](https://github.com/galanov-and-co/gco-devkit/issues/57)) ([0a30db3](https://github.com/galanov-and-co/gco-devkit/commit/0a30db3d18ab921ff2c40aff12c2ceb3c9d56f0b))
* **create-gco-app:** add mobile (Expo/React Native) component type ([fd596e1](https://github.com/galanov-and-co/gco-devkit/commit/fd596e1de398f8be76c9f1e4f0c7bbdafc95f639))
* **devkit:** consolidate compliance checks into gco-doctor; extract DB migrate packages ([49f0d42](https://github.com/galanov-and-co/gco-devkit/commit/49f0d428ed6244a8c9a00e6718e527f07b362970))
* **gco-docs,gco-doctor:** mobile docs corpus + doctor checks ([128b232](https://github.com/galanov-and-co/gco-devkit/commit/128b2328bdff9806cf5f440214afe3fd99334af8))
* **gco-doctor:** consolidate gco-docs-check and surface warnings ([2fb6695](https://github.com/galanov-and-co/gco-devkit/commit/2fb669524460ac1daf6131f4106de334222109b4))
* migrate corpus + MCP to gco-wiki; wiki-native scaffolder; slim devkit ([#53](https://github.com/galanov-and-co/gco-devkit/issues/53)) ([064cc03](https://github.com/galanov-and-co/gco-devkit/commit/064cc03a8cd024340731372283e3711a0654a22c))


### Bug Fixes

* **create-gco-app:** republish with resolvable dependency specifiers ([#69](https://github.com/galanov-and-co/gco-devkit/issues/69)) ([becd898](https://github.com/galanov-and-co/gco-devkit/commit/becd898102e0e9bb2257ac4b28acd2a57213c9bd))
