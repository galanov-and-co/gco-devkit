# Changelog

## [1.1.0](https://github.com/galanov-and-co/gco-devkit/compare/do-scheduler-v1.0.0...do-scheduler-v1.1.0) (2026-12-10)


### Features

* **create-gco-app:** run do-scheduler in every Durable Object host ([#1818](https://github.com/galanov-and-co/gco-devkit/issues/1818)) ([ce95317](https://github.com/galanov-and-co/gco-devkit/commit/ce953178eec15c1b8a626bc982fad64f80eb58c7))

## 1.0.0 (2026-11-24)


### Features

* **do-scheduler:** add the Durable Object scheduler package ([#1375](https://github.com/galanov-and-co/gco-devkit/issues/1375)) ([f8408d2](https://github.com/galanov-and-co/gco-devkit/commit/f8408d2963efade8a65cb36751c98f1c1b8fccee))
* **do-scheduler:** guard the alarm with a wake breaker, a pause and spend-limit errors ([#1541](https://github.com/galanov-and-co/gco-devkit/issues/1541)) ([81d16cb](https://github.com/galanov-and-co/gco-devkit/commit/81d16cbb84b54ec307054e365e825f3244c18618))
* **do-scheduler:** repeating tasks on a five-field UTC cron ([#1432](https://github.com/galanov-and-co/gco-devkit/issues/1432)) ([5b5cfd0](https://github.com/galanov-and-co/gco-devkit/commit/5b5cfd07cceaed960828e439d8741452d05e89af))


### Bug Fixes

* **do-scheduler:** bound its workerd tests at 40 s, not the 5 s default ([#1440](https://github.com/galanov-and-co/gco-devkit/issues/1440)) ([5662797](https://github.com/galanov-and-co/gco-devkit/commit/5662797c48f42c3b473b72923482638cf18fa187))
