// The test pool's entry: the host's entry and the test-only classes the test config binds
// (`tests/helpers/test-objects.ts`). It never ships; `wrangler.toml` names `src/index.ts`.
export * from '../src/index.js';
export { default } from '../src/index.js';
export { PostStepObject } from './post-step-object.js';
export {
  FieldAlarmObject,
  FieldFunctionObject,
  ForGoodObject,
  GetAccessorObject,
  HookedObject,
  MethodBeforeAccessorObject,
  OwnAlarmObject,
  SchedulerObject,
  SetAccessorObject,
  UpgradeObject,
} from './shell-objects.js';
