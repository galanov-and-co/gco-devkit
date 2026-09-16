# Changelog

## [3.1.0](https://github.com/galanov-and-co/gco-devkit/compare/issues-v3.0.0...issues-v3.1.0) (2026-09-16)


### Features

* **issues:** consolidate the label set to seven and drop expo-sdk ([#429](https://github.com/galanov-and-co/gco-devkit/issues/429)) ([853de03](https://github.com/galanov-and-co/gco-devkit/commit/853de03d954a41afae606c258cae87b0cb620c23))

## [3.0.0](https://github.com/galanov-and-co/gco-devkit/compare/issues-v2.0.0...issues-v3.0.0) (2026-09-16)


### ⚠ BREAKING CHANGES

* **issues:** drop the Start date and Target date declarations ([#411](https://github.com/galanov-and-co/gco-devkit/issues/411))

### Features

* **issues:** add set --escalate and set --resolve ([#414](https://github.com/galanov-and-co/gco-devkit/issues/414)) ([577c897](https://github.com/galanov-and-co/gco-devkit/commit/577c897a9500bc09f4d44d29d397e2d6e37877e1))
* **issues:** drop the Start date and Target date declarations ([#411](https://github.com/galanov-and-co/gco-devkit/issues/411)) ([362e926](https://github.com/galanov-and-co/gco-devkit/commit/362e926ce5c1dc4a733efd1077917a70a3155a0f))

## [2.0.0](https://github.com/galanov-and-co/gco-devkit/compare/issues-v1.1.0...issues-v2.0.0) (2026-09-15)


### ⚠ BREAKING CHANGES

* **issues:** `Priority`, `Effort` and `Groomed` are read and written as organization issue fields. A consumer on the published package must not upgrade until the three fields exist on the organization and their values have been copied across (plan steps 4.8-4.10).

### Features

* **issues:** Priority, Effort and Groomed move to organization issue fields ([#398](https://github.com/galanov-and-co/gco-devkit/issues/398)) ([4bd5a39](https://github.com/galanov-and-co/gco-devkit/commit/4bd5a397969e3819f1c5b02f1fe4991e55e54e45))


### Bug Fixes

* **issues:** the read-back gate reads a blank dump cell as unset ([#402](https://github.com/galanov-and-co/gco-devkit/issues/402)) ([aa61d37](https://github.com/galanov-and-co/gco-devkit/commit/aa61d37a5b42a561696f85a223e05e0e7bc1c69e))

## [1.1.0](https://github.com/galanov-and-co/gco-devkit/compare/issues-v1.0.0...issues-v1.1.0) (2026-09-15)


### Features

* **issues:** declare the work-tracking schema, verify the live store against it, and add query() ([#387](https://github.com/galanov-and-co/gco-devkit/issues/387)) ([9a9691d](https://github.com/galanov-and-co/gco-devkit/commit/9a9691d2a2f6c626ac378a73a37624354f3a0ece))


### Bug Fixes

* **issues:** stop pinning the release-please manifest test to 1.0.0 ([#389](https://github.com/galanov-and-co/gco-devkit/issues/389)) ([702a52a](https://github.com/galanov-and-co/gco-devkit/commit/702a52a82c79868ea14affeede0ac32e50375de8))

## [1.0.0](https://github.com/galanov-and-co/gco-devkit/compare/issues-v1.0.0...issues-v1.0.0) (2026-09-15)


### Features

* **issues:** add the @galanov-and-co/issues package ([#380](https://github.com/galanov-and-co/gco-devkit/issues/380)) ([2ac8a2c](https://github.com/galanov-and-co/gco-devkit/commit/2ac8a2c800e429f611baa7f30f3057cd5ff99399))


### Bug Fixes

* **create-gco-app:** republish with resolvable dependency specifiers ([#69](https://github.com/galanov-and-co/gco-devkit/issues/69)) ([becd898](https://github.com/galanov-and-co/gco-devkit/commit/becd898102e0e9bb2257ac4b28acd2a57213c9bd))
