/**
 * Tests for no-physical-direction-class.
 *
 * Imports the BUILT rule (dist/) — run `pnpm build` first (quality:local does).
 *
 * Two configurations are exercised, the two the shared config ships: the web
 * one (the default options: direction tokens on, case tokens off) and the
 * mobile one (`{ direction: false, textCase: true }`).
 */

import * as tsParser from '@typescript-eslint/parser';
import * as astroParser from 'astro-eslint-parser';
import { RuleTester } from 'eslint';
import * as svelteParser from 'svelte-eslint-parser';

import rule from '../../dist/plugin/rules/no-physical-direction-class.js';

const tsRuleTester = new RuleTester({
  languageOptions: {
    parser: tsParser,
    ecmaVersion: 2022,
    sourceType: 'module',
    parserOptions: { ecmaFeatures: { jsx: true } },
  },
});

const svelteRuleTester = new RuleTester({
  languageOptions: { parser: svelteParser, ecmaVersion: 2022, sourceType: 'module' },
});

const astroRuleTester = new RuleTester({
  languageOptions: { parser: astroParser, ecmaVersion: 2022, sourceType: 'module' },
});

const MOBILE = [{ direction: false, textCase: true }] as const;

function direction(token: string): { messageId: string; data: { token: string } } {
  return { messageId: 'physicalDirection', data: { token } };
}

function textCase(token: string): { messageId: string; data: { token: string } } {
  return { messageId: 'textCase', data: { token } };
}

// ---------------------------------------------------------------------------
// Web: the direction tokens, in every string literal and template quasi.
// ---------------------------------------------------------------------------

tsRuleTester.run('no-physical-direction-class (web, .ts/.tsx)', rule, {
  valid: [
    // Q2: logical, block-axis, and an `rtl:`-scoped physical token all pass.
    { code: "const CARD = 'ms-4 text-start mt-4 top-0 rtl:-translate-x-4';", filename: 'card.ts' },
    { code: 'const CARD = `ms-4 text-start mt-4 top-0 rtl:-translate-x-4 ${tone}`;', filename: 'card.ts' },
    // Symmetric and block-axis utilities.
    { code: "const a = 'mx-4 px-2 inset-x-0 border-x w-4 mt-2 top-1/2 bottom-0 rounded-lg';", filename: 'a.ts' },
    // `ltr:` is the other half of a deliberate pair.
    { code: "const a = 'ltr:ml-4 rtl:mr-4 md:rtl:left-0';", filename: 'a.ts' },
    // Look-alikes that are not utilities: `rounded-lg`, `border-red-500`, a
    // package name, prose about directions.
    { code: "const a = 'rounded-lg border-red-500 border-lime-200';", filename: 'a.ts' },
    { code: "import pad from 'left-pad';", filename: 'a.ts' },
    { code: "const a = 'Turn left at the right-hand fork';", filename: 'a.ts' },
    { code: "type Side = 'left' | 'right';", filename: 'a.ts' },
    // A template quasi whose value is an expression cannot be judged.
    { code: 'const a = `ml-${size}`;', filename: 'a.ts' },
    // Q2: case tokens are mobile-only, so a class-shaped `uppercase` passes on web.
    { code: "const LABEL = 'font-semibold tracking-wide uppercase';", filename: 'label.ts' },
    { code: 'const a = <span className="uppercase">x</span>;', filename: 'a.tsx' },
  ],

  invalid: [
    // Q2: `ml-4 text-left` in a TS constant — a template literal, so only the
    // quasi visitor sees it.
    {
      code: 'export const CARD = `ml-4 text-left ${tone}`;',
      filename: 'card.ts',
      errors: [direction('ml-4'), direction('text-left')],
    },
    {
      code: "export const CARD = 'ml-4 text-left';",
      filename: 'card.ts',
      errors: [direction('ml-4'), direction('text-left')],
    },
    {
      code: 'const a = <div className="pl-2 pr-[3px] -mr-1 !right-0 md:hover:left-1/2" />;',
      filename: 'a.tsx',
      errors: [
        direction('pl-2'),
        direction('pr-[3px]'),
        direction('-mr-1'),
        direction('!right-0'),
        direction('md:hover:left-1/2'),
      ],
    },
    {
      code: "const a = cn('rounded-l-lg', 'rounded-tr', 'border-r', 'border-l-2', 'float-right', 'text-right');",
      filename: 'a.ts',
      errors: [
        direction('rounded-l-lg'),
        direction('rounded-tr'),
        direction('border-r'),
        direction('border-l-2'),
        direction('float-right'),
        direction('text-right'),
      ],
    },
    {
      code: "const a = 'translate-x-4 -translate-x-1/2 origin-left bg-right-top scroll-ml-4 left-(--gutter)';",
      filename: 'a.ts',
      errors: [
        direction('translate-x-4'),
        direction('-translate-x-1/2'),
        direction('origin-left'),
        direction('bg-right-top'),
        direction('scroll-ml-4'),
        direction('left-(--gutter)'),
      ],
    },
    // A clsx object key is a class too.
    {
      code: "const a = clsx({ 'ml-auto': isEnd });",
      filename: 'a.ts',
      errors: [direction('ml-auto')],
    },
    // The variant exemption is `rtl`/`ltr` only, not any variant.
    {
      code: "const a = 'dark:ml-4';",
      filename: 'a.ts',
      errors: [direction('dark:ml-4')],
    },
  ],
});

svelteRuleTester.run('no-physical-direction-class (web, .svelte)', rule, {
  valid: [{ code: '<div class="ms-2 pe-4 text-start"></div>', filename: 'x.svelte' }],
  invalid: [
    {
      code: '<div class="ml-2 text-right"></div>',
      filename: 'x.svelte',
      errors: [direction('ml-2'), direction('text-right')],
    },
    {
      code: "<script>\n  const cls = 'pr-4';\n</script>\n<div class={cls}></div>",
      filename: 'x.svelte',
      errors: [direction('pr-4')],
    },
  ],
});

astroRuleTester.run('no-physical-direction-class (web, .astro)', rule, {
  valid: [{ code: '<div class="ms-2 text-start"></div>', filename: 'x.astro' }],
  invalid: [
    {
      code: '<div class="mr-2"></div>',
      filename: 'x.astro',
      errors: [direction('mr-2')],
    },
  ],
});

// ---------------------------------------------------------------------------
// Mobile: the case tokens, only where they are a class or a style.
// ---------------------------------------------------------------------------

tsRuleTester.run('no-physical-direction-class (mobile)', rule, {
  valid: [
    // Q2 false-positive controls: prose and a one-word event name.
    { code: "const HINT = 'Type your name in uppercase.';", filename: 'hint.ts', options: MOBILE },
    { code: "track('uppercase');", filename: 'events.ts', options: MOBILE },
    { code: "const EVENT = 'uppercase';", filename: 'events.ts', options: MOBILE },
    // Q2: the direction tokens are web-only, so `ml-4` passes on mobile.
    { code: 'const a = <View className="ml-4 text-left" />;', filename: 'a.tsx', options: MOBILE },
    { code: "const a = 'ml-4 text-left';", filename: 'a.ts', options: MOBILE },
    // Neutral case utilities and an unrelated textTransform.
    { code: "const a = 'font-label normal-case';", filename: 'a.ts', options: MOBILE },
    { code: "const style = { textTransform: 'none' };", filename: 'a.ts', options: MOBILE },
    // A case word in a conditional's test, not its value, is not a textTransform value.
    { code: "const style = { textTransform: mode === 'uppercase' ? t : 'none' };", filename: 'a.ts', options: MOBILE },
    // A word that only contains a case token.
    { code: "const a = 'font-label uppercased-label';", filename: 'a.ts', options: MOBILE },
  ],

  invalid: [
    // Q2: a class-shaped literal with an arbitrary value.
    {
      code: "const TIER = 'bg-[#1A1A2E] uppercase';",
      filename: 'type-tiers.ts',
      options: MOBILE,
      errors: [textCase('uppercase')],
    },
    // nightale's shape: a class string in a TS constant (type-tiers.ts:160).
    {
      code: "export const UTIL_TIER = {\n  metrics:\n    'font-label font-semibold tracking-util uppercase text-muted-foreground text-shadow-contact',\n};",
      filename: 'type-tiers.ts',
      options: MOBILE,
      errors: [textCase('uppercase')],
    },
    // Q2: any literal inside a `className` expression, a `cn(…)` argument included.
    {
      code: "const a = <Text className={cn('uppercase', x)} />;",
      filename: 'a.tsx',
      options: MOBILE,
      errors: [textCase('uppercase')],
    },
    // Q2: a single-token `className` value.
    {
      code: 'const a = <Text className="uppercase" />;',
      filename: 'a.tsx',
      options: MOBILE,
      errors: [textCase('uppercase')],
    },
    {
      code: 'const a = <Text className={`md:lowercase ${tone}`} />;',
      filename: 'a.tsx',
      options: MOBILE,
      errors: [textCase('md:lowercase')],
    },
    // Q2: a `textTransform` value.
    {
      code: "const style = { textTransform: 'uppercase' };",
      filename: 'a.ts',
      options: MOBILE,
      errors: [textCase('uppercase')],
    },
    {
      code: "const a = <Text style={{ textTransform: 'capitalize' }} />;",
      filename: 'a.tsx',
      options: MOBILE,
      errors: [textCase('capitalize')],
    },
    // A `textTransform` value written through `as`, `satisfies` or either branch of a conditional.
    {
      code: "const style = { textTransform: 'uppercase' as const };",
      filename: 'a.ts',
      options: MOBILE,
      errors: [textCase('uppercase')],
    },
    {
      code: "const style = { textTransform: 'lowercase' satisfies string };",
      filename: 'a.ts',
      options: MOBILE,
      errors: [textCase('lowercase')],
    },
    {
      code: "const style = { textTransform: up ? 'uppercase' : 'none' };",
      filename: 'a.ts',
      options: MOBILE,
      errors: [textCase('uppercase')],
    },
    {
      code: "const style = { textTransform: up ? 'none' : ('capitalize' as const) };",
      filename: 'a.ts',
      options: MOBILE,
      errors: [textCase('capitalize')],
    },
    // The accepted false positive: a lowercase class-shaped phrase.
    {
      code: "const HINT = 'type it in uppercase';",
      filename: 'hint.ts',
      options: MOBILE,
      errors: [textCase('uppercase')],
    },
  ],
});
