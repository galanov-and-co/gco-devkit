/**
 * Toolchain pins for the images the scaffolder emits.
 *
 * These are NOT project dependencies — nothing here is installed into a
 * generated project's `node_modules`, and none of it appears in a manifest or a
 * pnpm catalog. They are versions the *image builder* needs: the same category
 * as the `FROM node:<major>-slim`, `golang:<major>.<minor>-alpine` and
 * `alpine:<major>.<minor>` tags the Dockerfile templates carry. Those tags are
 * the intended future residents of this module — when the next one is
 * single-sourced, extend this file rather than inventing a third mechanism.
 *
 * Filing these under `TemplateDependencies` (`./sources.ts`) is a deliberate
 * taxonomic stretch. It buys the property that matters: `renderTemplate()`
 * injects `dependencies` into EVERY render, so no template call site can forget
 * to supply the value and silently emit `undefined`.
 *
 * Each pin is Renovate-tracked via a `customManager` in
 * `configs/renovate/default.json`; `src/toolchain-alignment.test.ts` asserts
 * that manager can still see it. The `// renovate:` comments below are
 * documentation for a human reader — they mirror the precedent at
 * `packages/vrt-runner/Dockerfile` and are deliberately not load-bearing for
 * the regex.
 */

/**
 * The corepack version every Node base image installs explicitly.
 *
 * Node >= 25 no longer bundles corepack, so a bare `RUN corepack enable` fails
 * with `corepack: not found`. corepack rather than `npm i -g pnpm@<version>` is
 * deliberate: it resolves pnpm from the generated project's `packageManager`
 * field and verifies its sha512, so the image and `pnpm/action-setup` in CI
 * install the identical pnpm from one source of truth. Pinned rather than
 * `latest`, so a third-party release cannot break every image build at once.
 *
 * The four Node `Dockerfile.eta` templates render this via
 * `it.dependencies.corepackVersion`. The one other copy is `packages/vrt-runner`'s
 * `ARG COREPACK_VERSION`, an image devkit publishes rather than renders.
 */
// renovate: datasource=npm depName=corepack
export const COREPACK_VERSION = '0.37.0';
