import type { TemplateContext } from './template.js';

/**
 * The shared render context for template tests.
 *
 * Lives in its own module rather than in `snapshot.test.ts` because importing a
 * *test* file registers its `describe`/`it` blocks into the importer's suite:
 * when `toolchain-alignment.test.ts` imported the fixture from
 * `snapshot.test.js`, all 37 snapshot tests ran a second time under it. Same
 * definition, one registration.
 *
 * DO NOT add a `dependencies` key here. Omitting it is load-bearing: it makes
 * `renderTemplate()` fall through to the real `getDependencySources()` loader,
 * which is the path a scaffold actually takes. That is what lets the
 * render-level guard catch a regression in `loadDependencySources()` itself —
 * a future refactor dropping `corepackVersion` from the returned object would
 * render `corepack@undefined` and be caught here. (A typo in a *template* would
 * surface either way; the loader regression is the case only the real loader
 * covers, and the one a well-meaning "make the fixture self-contained" edit
 * would quietly destroy.)
 */
export const fixtureContext: TemplateContext = {
  projectName: 'test-project',
  org: 'test-org',
  orgRepo: 'test-org/test-project',
  domain: 'test.dev',
  // Deliberately MULTI-locale. A single-locale fixture renders a one-element
  // list, where a missing join, a wrong index, or a forgotten loop all look
  // correct; two locales make those visible.
  i18n: { defaultLocale: 'en', locales: ['en', 'de'] },
  componentName: 'api',
  componentPath: 'edge/workers/api',
  workflowFileName: 'worker-api-ci.yml',
  components: [
    { name: 'frontend', type: 'frontend', path: 'frontend' },
    { name: 'api', type: 'worker', path: 'edge/workers/api' },
    { name: 'api', type: 'go', path: 'server/api' },
  ],
  databases: [],
  hasComponentType: {
    frontend: true,
    worker: true,
    go: true,
  },
};
