# Changelog

## [1.2.1](https://github.com/galanov-and-co/gco-devkit/compare/do-scheduler-v1.2.0...do-scheduler-v1.2.1) (2026-12-14)


### Dependencies

* npm and github-actions non-major updates, Node 26.14.0, Playwright 1.65.2 ([#1985](https://github.com/galanov-and-co/gco-devkit/issues/1985)) ([da1b885](https://github.com/galanov-and-co/gco-devkit/commit/da1b8856e23cf41c885e065e1e7878c604ba7428))

## [1.2.0](https://github.com/galanov-and-co/gco-devkit/compare/do-scheduler-v1.1.0...do-scheduler-v1.2.0) (2026-12-13)


### Features

* **do-scheduler:** read one task's cron and due time with task() ([ea7058d](https://github.com/galanov-and-co/gco-devkit/commit/ea7058d4d18fc1f9dc4438336aef2193a2130533))


### Bug Fixes

* **create-gco-app:** bind no D1 to a host implicitly, and match add to create ([ea7058d](https://github.com/galanov-and-co/gco-devkit/commit/ea7058d4d18fc1f9dc4438336aef2193a2130533))
* **do-scheduler:** count an unknown task's row as run only when its write lands ([ea7058d](https://github.com/galanov-and-co/gco-devkit/commit/ea7058d4d18fc1f9dc4438336aef2193a2130533))
* **gco-doctor:** derive binding env names as create-gco-app does, and create D1s in enam ([ea7058d](https://github.com/galanov-and-co/gco-devkit/commit/ea7058d4d18fc1f9dc4438336aef2193a2130533))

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
