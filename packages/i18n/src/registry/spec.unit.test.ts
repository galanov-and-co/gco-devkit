import { describe, expect, it } from 'vitest';

import { I18nSpecError } from '../shared/errors.js';
import { EXCLUDED, LANGUAGES, PSEUDO_LOCALES } from './languages.js';
import { resolveSets } from './spec.js';
import type { SpecInput } from './spec.js';

const tier = (max: number): string[] => LANGUAGES.filter((l) => l.tier <= max).map((l) => l.code);
const PSEUDO = PSEUDO_LOCALES.map((pseudo) => pseudo.code);

const spec = (i18n: Record<string, unknown>, components: SpecInput['components'] = []): SpecInput => ({
  i18n: { defaultLocale: 'en', ...i18n },
  components,
});

/** The problems a spec is refused with; fails the test when it resolves. */
function problems(input: SpecInput): readonly string[] {
  try {
    resolveSets(input, { mode: 'production' });
  } catch (error) {
    expect(error).toBeInstanceOf(I18nSpecError);
    return (error as I18nSpecError).problems;
  }
  throw new Error('the spec resolved; expected a refusal');
}

describe('resolveSets', () => {
  it('gives every component the product set up to maxTier', () => {
    const sets = resolveSets(spec({ maxTier: 1 }, [{ name: 'web', type: 'frontend' }]), { mode: 'production' });
    expect(sets.product).toEqual(tier(1));
    expect(sets.components['web']).toEqual({ shipped: tier(1), indexed: tier(1), product: tier(1) });
  });

  it('narrows a component by maxTier and adds named languages from inside the product set', () => {
    const sets = resolveSets(
      spec({ maxTier: 3 }, [{ name: 'app', type: 'mobile', i18n: { maxTier: 1, add: ['gn'] } }]),
      { mode: 'production' },
    );
    const shipped = sets.components['app']?.shipped ?? [];
    expect(shipped).toEqual(tier(3).filter((code) => tier(1).includes(code) || code === 'gn'));
    expect(sets.components['app']?.product).toEqual(tier(3));
  });

  it('gives a worker the product set, whatever the product narrows elsewhere', () => {
    const sets = resolveSets(
      spec({ maxTier: 1, omit: ['th'] }, [
        { name: 'web', type: 'frontend', i18n: { maxTier: 0 } },
        { name: 'api', type: 'worker' },
      ]),
      { mode: 'production' },
    );
    const product = tier(1).filter((code) => code !== 'th');
    expect(sets.components['api']?.shipped).toEqual(product);
    expect(sets.components['web']?.shipped).toEqual(tier(0).filter((code) => code !== 'th'));
  });

  it('gives a worker that opts in with "i18n": true the product set, as one without the flag', () => {
    const sets = resolveSets(
      spec({ maxTier: 1, omit: ['th'] }, [
        { name: 'api', type: 'worker', i18n: true },
        { name: 'edge', type: 'worker' },
      ]),
      { mode: 'production' },
    );
    const product = tier(1).filter((code) => code !== 'th');
    expect(sets.components['api']).toEqual({ shipped: product, indexed: product, product });
    expect(sets.components['edge']).toEqual(sets.components['api']);
  });

  it('omits a language inside the tier set from the product and every component (the control)', () => {
    const sets = resolveSets(spec({ maxTier: 0, omit: ['vi'] }, [{ name: 'web', type: 'frontend' }]), {
      mode: 'production',
    });
    expect(sets.product).not.toContain('vi');
    expect(sets.product).toHaveLength(tier(0).length - 1);
    expect(sets.components['web']?.shipped).not.toContain('vi');
  });

  it('narrows the indexed set by index.maxTier, within the shipped set', () => {
    const sets = resolveSets(spec({ maxTier: 2, index: { maxTier: 0 } }, [{ name: 'web', type: 'frontend' }]), {
      mode: 'production',
    });
    expect(sets.components['web']?.indexed).toEqual(tier(0));
    expect(sets.components['web']?.shipped).toEqual(tier(2));
  });

  it('adds the pseudo-locales to every shipped set outside production, never to the indexed or product set', () => {
    const input = spec({ maxTier: 0 }, [
      { name: 'web', type: 'frontend' },
      { name: 'api', type: 'worker' },
    ]);
    for (const mode of ['staging', 'development'] as const) {
      const sets = resolveSets(input, { mode });
      for (const name of ['web', 'api']) {
        expect(sets.components[name]?.shipped).toEqual([...tier(0), ...PSEUDO]);
        expect(sets.components[name]?.indexed).toEqual(tier(0));
      }
      expect(sets.product).toEqual(tier(0));
    }
  });

  it('never returns a pseudo-locale from a list a production page, sitemap, hreflang or negotiation reads', () => {
    const sets = resolveSets(
      spec({ maxTier: 3 }, [
        { name: 'web', type: 'frontend', i18n: { maxTier: 2 } },
        { name: 'api', type: 'worker' },
      ]),
      { mode: 'production' },
    );
    const lists = [sets.product, ...Object.values(sets.components).flatMap((c) => [c.shipped, c.indexed, c.product])];
    for (const list of lists) for (const pseudo of PSEUDO) expect(list).not.toContain(pseudo);
  });

  it.each<[string, SpecInput, string]>([
    ['an omit outside the tier set', spec({ maxTier: 0, omit: ['sw'] }), 'i18n.omit: "sw" is Tier 1, outside'],
    ['omit: ["en"]', spec({ maxTier: 0, omit: ['en'] }), 'i18n.omit: "en" is the default locale'],
    ['an omit of an unknown code', spec({ maxTier: 3, omit: ['xx'] }), 'i18n.omit: "xx" is not a registry language'],
    [
      'an excluded code in add',
      spec({ maxTier: 3 }, [{ name: 'app', type: 'mobile', i18n: { add: [EXCLUDED[0]?.code] } }]),
      `components.app.i18n.add: "${EXCLUDED[0]?.code}" is excluded`,
    ],
    [
      'an add outside the product set',
      spec({ maxTier: 1 }, [{ name: 'app', type: 'mobile', i18n: { add: ['gn'] } }]),
      'components.app.i18n.add: "gn" is not in the product set',
    ],
    [
      'a component maxTier above the product',
      spec({ maxTier: 1 }, [{ name: 'app', type: 'mobile', i18n: { maxTier: 2 } }]),
      'components.app.i18n.maxTier: 2 is above',
    ],
    [
      'i18n settings on a worker',
      spec({ maxTier: 1 }, [{ name: 'api', type: 'worker', i18n: { maxTier: 0 } }]),
      'components.api.i18n: a worker takes only "i18n": true',
    ],
    ...([false, 'yes', 1, null, []] as const).map(
      (value) =>
        [
          `"i18n": ${JSON.stringify(value)} on a worker`,
          spec({ maxTier: 1 }, [{ name: 'api', type: 'worker', i18n: value }]),
          'components.api.i18n: a worker takes only "i18n": true',
        ] satisfies [string, SpecInput, string],
    ),
    [
      '"i18n": true on a component other than a worker',
      spec({ maxTier: 1 }, [{ name: 'app', type: 'mobile', i18n: true }]),
      'components.app.i18n: must be an object',
    ],
    ['a defaultLocale other than en', spec({ defaultLocale: 'de', maxTier: 0 }), 'i18n.defaultLocale: must be "en"'],
    ['a missing maxTier', spec({}), 'i18n.maxTier: must be 0, 1, 2 or 3'],
    ['an unknown product field (content)', spec({ maxTier: 0, content: { maxTier: 0 } }), 'i18n.content: unknown field'],
    ['an unknown index field', spec({ maxTier: 0, index: { maxTier: 0, noindex: true } }), 'i18n.index.noindex: unknown field'],
    [
      'an unknown component field',
      spec({ maxTier: 0 }, [{ name: 'web', type: 'frontend', i18n: { locales: ['en'] } }]),
      'components.web.i18n.locales: unknown field',
    ],
    ['an empty keep term', spec({ maxTier: 0, keep: ['GCO', ' '] }), 'i18n.keep: must be a list of non-empty terms'],
    ['a code listed twice in omit', spec({ maxTier: 0, omit: ['vi', 'vi'] }), 'i18n.omit: "vi" is listed twice'],
    [
      'a code listed twice in add',
      spec({ maxTier: 3 }, [{ name: 'app', type: 'mobile', i18n: { maxTier: 1, add: ['gn', 'gn'] } }]),
      'components.app.i18n.add: "gn" is listed twice',
    ],
    [
      'a component name used twice',
      spec({ maxTier: 0 }, [
        { name: 'web', type: 'frontend' },
        { name: 'web', type: 'frontend' },
      ]),
      'components.web: duplicate component name',
    ],
    ['components that are not a list', { i18n: { defaultLocale: 'en', maxTier: 0 }, components: {} as never }, 'components: must be a list'],
    ['a component that is not an object', { i18n: { defaultLocale: 'en', maxTier: 0 }, components: [null as never] }, 'components.#0: must be an object'],
  ])('refuses %s', (_label, input, expected) => {
    expect(problems(input).some((problem) => problem.startsWith(expected))).toBe(true);
  });

  it('reports every problem at once', () => {
    expect(problems(spec({ defaultLocale: 'fr', maxTier: 0, omit: ['en'], content: {} }))).toHaveLength(3);
  });

  it('refuses a spec without i18n settings', () => {
    expect(problems({ components: [] })).toEqual(['i18n: must be an object']);
  });

  it("accepts a component maxTier equal to the product's", () => {
    const sets = resolveSets(spec({ maxTier: 1 }, [{ name: 'web', type: 'frontend', i18n: { maxTier: 1 } }]), {
      mode: 'production',
    });
    expect(sets.components['web']?.shipped).toEqual(tier(1));
  });

  it("leaves budget to the i18n tool: the key is accepted and changes no set", () => {
    expect(resolveSets(spec({ maxTier: 0, budget: { files: 40000, reason: 'long-form' } }), { mode: 'production' }).product).toEqual(tier(0));
  });

  it('accepts keep terms and resolves', () => {
    expect(resolveSets(spec({ maxTier: 0, keep: ['GCO', 'Nightale'] }), { mode: 'production' }).product).toEqual(tier(0));
  });
});
