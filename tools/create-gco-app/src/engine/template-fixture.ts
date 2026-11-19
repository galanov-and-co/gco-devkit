import { RELEASE_BEGIN_MARK, RELEASE_END_MARK } from '../generated/marks.js';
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
  componentName: 'api',
  componentPath: 'edge/workers/api',
  workflowFileName: 'worker-api-ci.yml',
  releaseMarks: { begin: RELEASE_BEGIN_MARK, end: RELEASE_END_MARK },
  components: [
    { name: 'website', type: 'website', path: 'website' },
    { name: 'api', type: 'worker', path: 'edge/workers/api' },
    { name: 'api', type: 'go', path: 'server/api' },
  ],
  databases: [],
  hasComponentType: {
    website: true,
    worker: true,
    go: true,
  },
};
