# Changelog

## [2.0.1](https://github.com/galanov-and-co/gco-devkit/compare/do-scheduler-v2.0.0...do-scheduler-v2.0.1) (2026-12-25)


### Bug Fixes

* **do-scheduler:** keep an unused cron parser out of bundles ([#2182](https://github.com/galanov-and-co/gco-devkit/issues/2182)) ([dfc9f89](https://github.com/galanov-and-co/gco-devkit/commit/dfc9f8962b91c728aeb546fc56e90a4006e61a0c))

## [2.0.0](https://github.com/galanov-and-co/gco-devkit/compare/do-scheduler-v1.2.1...do-scheduler-v2.0.0) (2026-12-24)


### ⚠ BREAKING CHANGES

* **do-scheduler:** name the calls scheduleTask, cancelTask and readTask
* **do-scheduler:** `schedule()`, `cancel()` and `task()` are now `scheduleTask()`, `cancelTask()` and `readTask()`, with no alias. To upgrade: rename the three calls, their arguments unchanged; add `attempts` where code compares the whole result of `task()`; and read `schedule_task`, `cancel_task` or `read_task` as the `operation` of a spend-limit error and its log line. The table is unchanged, so tasks stored under 1.x run on time.

### Features

* **do-scheduler:** list the tasks being retried as retryingTasks in status() ([340a343](https://github.com/galanov-and-co/gco-devkit/commit/340a343811c42fd7089527c7ed5358aae4e999d8))
* **do-scheduler:** name the calls scheduleTask, cancelTask and readTask ([340a343](https://github.com/galanov-and-co/gco-devkit/commit/340a343811c42fd7089527c7ed5358aae4e999d8))
* **do-scheduler:** name the calls scheduleTask, cancelTask, readTask ([#2150](https://github.com/galanov-and-co/gco-devkit/issues/2150)) ([340a343](https://github.com/galanov-and-co/gco-devkit/commit/340a343811c42fd7089527c7ed5358aae4e999d8))
* **do-scheduler:** return a task's attempts from readTask() ([340a343](https://github.com/galanov-and-co/gco-devkit/commit/340a343811c42fd7089527c7ed5358aae4e999d8))
* **do-scheduler:** take a product's own fields in logSweepSummary() ([340a343](https://github.com/galanov-and-co/gco-devkit/commit/340a343811c42fd7089527c7ed5358aae4e999d8))


### Bug Fixes

* **do-scheduler:** end a run without an error when a task's handler empties the object's storage ([340a343](https://github.com/galanov-and-co/gco-devkit/commit/340a343811c42fd7089527c7ed5358aae4e999d8))
* **do-scheduler:** keep the table and the alarm right after a transaction that is rolled back ([340a343](https://github.com/galanov-and-co/gco-devkit/commit/340a343811c42fd7089527c7ed5358aae4e999d8))
* **do-scheduler:** repair a late alarm at the next scheduleTask() or cancelTask() ([340a343](https://github.com/galanov-and-co/gco-devkit/commit/340a343811c42fd7089527c7ed5358aae4e999d8))

## [1.2.1](https://github.com/galanov-and-co/gco-devkit/compare/do-scheduler-v1.2.0...do-scheduler-v1.2.1) (2026-12-14)


### Dependencies

* npm and github-actions non-major updates, Node 26.14.0, Playwright 1.65.2 ([#1985](https://github.com/galanov-and-co/gco-devkit/issues/1985)) ([da1b885](https://github.com/galanov-and-co/gco-devkit/commit/da1b8856e23cf41c885e065e1e7878c604ba7428))

## [1.2.0](https://github.com/galanov-and-co/gco-devkit/compare/do-scheduler-v1.1.0...do-scheduler-v1.2.0) (2026-12-13)


### Features

* **do-scheduler:** read one task's cron and due time with task() ([ea7058d](https://github.com/galanov-and-co/gco-devkit/commit/ea7058d4d18fc1f9dc4438336aef2193a2130533))


### Bug Fixes

* **do-scheduler:** count an unknown task's row as run only when its write lands ([ea7058d](https://github.com/galanov-and-co/gco-devkit/commit/ea7058d4d18fc1f9dc4438336aef2193a2130533))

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
