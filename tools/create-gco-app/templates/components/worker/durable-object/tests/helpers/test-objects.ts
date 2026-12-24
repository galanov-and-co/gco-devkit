/**
 * The test-only Durable Object classes `tests/entry.ts` adds to the host's entry, each by the env name the test config
 * binds it under (`tests/helpers/vitest-runtime-helpers.ts`, each on SQLite) and `tests/worker-env.d.ts` types. None
 * ships: the host's `src/index.ts` exports none of them.
 */
export const TEST_OBJECTS = {
  POST_STEP_OBJECT: 'PostStepObject',
  HOOKED_OBJECT: 'HookedObject',
  FOR_GOOD_OBJECT: 'ForGoodObject',
  UPGRADE_OBJECT: 'UpgradeObject',
  FIELD_FUNCTION_OBJECT: 'FieldFunctionObject',
  GET_ACCESSOR_OBJECT: 'GetAccessorObject',
  SET_ACCESSOR_OBJECT: 'SetAccessorObject',
  METHOD_BEFORE_ACCESSOR_OBJECT: 'MethodBeforeAccessorObject',
  OWN_ALARM_OBJECT: 'OwnAlarmObject',
  FIELD_ALARM_OBJECT: 'FieldAlarmObject',
  SCHEDULER_OBJECT: 'SchedulerObject',
} as const;
