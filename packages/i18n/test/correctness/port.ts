/**
 * The languages a port of `engine` does not claim for `Intl.PluralRules` though the engine's committed record does
 * and the registry names no plural locale for them: each fails its `plural claim` case in the correctness suite.
 * WebKit's record is macOS's (decisions.md PD-70), and Playwright's Linux WebKit 26.6, which CI runs, does not claim
 * these three: it selects their plurals with its default locale, and no check says what it prints for them. Held both
 * ways by the engines test, so a Linux WebKit that claims one of them, or stops claiming another language, fails.
 * Linux only: none on macOS, none on Windows, whose WebKit is unmeasured, and none for an engine whose record
 * `registry.engines.test.ts` re-probes on the build at hand. No import, so any runner can use it.
 */
export function portUnclaimed(engine: string, platform: string): readonly string[] {
  return engine === 'webkit' && platform === 'linux' ? ['nso', 'st', 'tn'] : [];
}
