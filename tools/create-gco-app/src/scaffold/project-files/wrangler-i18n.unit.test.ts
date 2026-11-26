/**
 * `setI18nWranglerKeys`: `add i18n` sets the i18n part's keys in a worker's `wrangler.toml` by key (decisions.md 19),
 * keeping every other key and comment, and never touching the generated bindings region.
 */
import { parse } from 'smol-toml';
import { describe, expect, it } from 'vitest';

import { renderTemplate } from '../../engine/template.js';
import { fixtureContext } from '../../engine/template-fixture.js';
import { BINDINGS_BEGIN_MARK, BINDINGS_END_MARK } from '../../generated/marks.js';
import { componentTemplateFiles } from '../layers.js';

import { setI18nWranglerKeys } from './wrangler.js';

const FILE = 'edge/workers/api/wrangler.toml';

async function rendered(i18n: boolean): Promise<string> {
  const template = (await componentTemplateFiles('worker')).get('wrangler.toml.eta')!;
  return renderTemplate(template, { ...fixtureContext, bindings: [], i18n });
}

/** A product's wrangler.toml shaped like gco-iam's: its own vars, inline and in a section, with comments. */
const PRODUCT = `name = "iam-api"
main = "src/index.ts"

# The product's domains, read by the session code.
[vars]
PRODUCT_DOMAINS = "example.com" # one per line in production

[observability]
enabled = true

[env.staging]
name = "iam-api-staging"
# Staging serves one domain.
vars = { PRODUCT_DOMAINS = "staging.example.com" } # kept

[env.production]
name = "iam-api-production"

[env.production.vars]
PRODUCT_DOMAINS = "example.com"

${BINDINGS_BEGIN_MARK}
[[env.production.d1_databases]]
binding = "DB_MAIN"
${BINDINGS_END_MARK}
`;

/** A worker's wrangler.toml whose `[env.staging]` table holds `line`. */
const withStaging = (line: string): string =>
  `name = "p-api"\n\n[env.staging]\nname = "p-api-staging"\n${line}\n\n[env.production]\nname = "p-api-production"\n\n${BINDINGS_BEGIN_MARK}\n${BINDINGS_END_MARK}\n`;

/** The `vars` of `[env.staging]` after `add i18n` edits `text`, as TOML reads them. */
function stagingVars(text: string): unknown {
  const config = parse(setI18nWranglerKeys(text, FILE)) as unknown as { env: Record<string, { vars: unknown }> };
  return config.env['staging']!.vars;
}

describe('setI18nWranglerKeys', () => {
  it("turns the template's file without i18n into the one it renders with i18n", async () => {
    expect(setI18nWranglerKeys(await rendered(false), FILE)).toBe(await rendered(true));
  });

  it('changes nothing on a second run', async () => {
    const once = setI18nWranglerKeys(await rendered(false), FILE);
    expect(setI18nWranglerKeys(once, FILE)).toBe(once);
    expect(setI18nWranglerKeys(await rendered(true), FILE)).toBe(await rendered(true));
  });

  it("keeps the product's own vars and comments, in the form each table has, and every env's assets", () => {
    const edited = setI18nWranglerKeys(PRODUCT, FILE);
    for (const kept of [
      '# The product\'s domains, read by the session code.',
      'PRODUCT_DOMAINS = "example.com" # one per line in production',
      '# Staging serves one domain.',
      'vars = { PRODUCT_DOMAINS = "staging.example.com", I18N_MODE = "staging" } # kept',
      '[env.production.vars]\nPRODUCT_DOMAINS = "example.com"\nI18N_MODE = "production"\n',
    ]) {
      expect(edited).toContain(kept);
    }
    const config = parse(edited) as unknown as {
      vars: unknown;
      assets: unknown;
      env: Record<string, { vars: unknown; assets: unknown }>;
    };
    expect(config.vars).toEqual({ PRODUCT_DOMAINS: 'example.com', I18N_MODE: 'development' });
    expect(config.assets).toEqual({ directory: './public', binding: 'ASSETS' });
    expect(config.env['staging']!.vars).toEqual({ PRODUCT_DOMAINS: 'staging.example.com', I18N_MODE: 'staging' });
    expect(config.env['production']!.vars).toEqual({ PRODUCT_DOMAINS: 'example.com', I18N_MODE: 'production' });
    for (const env of ['staging', 'production']) {
      expect(config.env[env]!.assets).toEqual({ directory: './dist/assets', binding: 'ASSETS' });
    }
    expect(edited.slice(edited.indexOf(BINDINGS_BEGIN_MARK))).toBe(PRODUCT.slice(PRODUCT.indexOf(BINDINGS_BEGIN_MARK)));
    expect(setI18nWranglerKeys(edited, FILE)).toBe(edited);
  });

  it('sets a value the product changed back by key, leaving the line around it', () => {
    const changed = PRODUCT.replace('[vars]\n', '[vars]\nI18N_MODE = "production" # mine\n').replace(
      'vars = { PRODUCT_DOMAINS = "staging.example.com" }',
      'vars = { PRODUCT_DOMAINS = "staging.example.com", I18N_MODE = "production" }',
    );
    const edited = setI18nWranglerKeys(changed, FILE);
    expect(edited).toContain('I18N_MODE = "development" # mine\n');
    expect(edited).toContain('vars = { PRODUCT_DOMAINS = "staging.example.com", I18N_MODE = "staging" } # kept\n');
  });

  it('refuses a file without the generated bindings region, naming it', () => {
    expect(() => setI18nWranglerKeys('name = "x"\n', FILE)).toThrow(FILE);
  });

  it('refuses an edit that does not parse as TOML, naming the file', () => {
    // A dotted `vars.PRODUCT` key defines `vars` without a `[vars]` header, so the `[vars]` table the edit writes
    // defines it twice.
    const text = `vars.PRODUCT = "a"\n\n${BINDINGS_BEGIN_MARK}\n${BINDINGS_END_MARK}\n`;
    expect(() => setI18nWranglerKeys(text, FILE)).toThrow(`${FILE} does not parse as TOML after the edit`);
  });

  it('refuses an environment held only in its sub-tables, naming it', () => {
    const text = `[env.staging.observability]\nenabled = true\n\n${BINDINGS_BEGIN_MARK}\n${BINDINGS_END_MARK}\n`;
    expect(() => setI18nWranglerKeys(text, FILE)).toThrow(/env\.staging/);
  });

  it("keeps an inline var's string as TOML reads it: a basic string's escapes, a literal string's backslashes", () => {
    const escaped = withStaging(String.raw`vars = { SIZE = "5\" panel,matte" }`);
    expect(setI18nWranglerKeys(escaped, FILE)).toContain(
      String.raw`vars = { SIZE = "5\" panel,matte", I18N_MODE = "staging" }`,
    );
    expect(stagingVars(escaped)).toEqual({ SIZE: '5" panel,matte', I18N_MODE: 'staging' });
    expect(stagingVars(withStaging(String.raw`vars = { DIR = 'C:\tmp\', NOTE = "a\\", LIST = "x,y" }`))).toEqual({
      DIR: 'C:\\tmp\\',
      NOTE: 'a\\',
      LIST: 'x,y',
      I18N_MODE: 'staging',
    });
    expect(stagingVars(withStaging(`vars = { QUOTE = """say "hi", then}""", RAW = '''it's, {''' }`))).toEqual({
      QUOTE: 'say "hi", then}',
      RAW: "it's, {",
      I18N_MODE: 'staging',
    });
    // A multi-line string's content may end in its own quote: `"""say "hi""""` holds `say "hi"`.
    expect(stagingVars(withStaging('vars = { Q = """say "hi"""", B = "x" }'))).toEqual({
      Q: 'say "hi"',
      B: 'x',
      I18N_MODE: 'staging',
    });
  });

  it('sets an inline table followed by a comment holding a brace, keeping the comment', () => {
    expect(setI18nWranglerKeys(withStaging('vars = { API = "a" } # one per {env}'), FILE)).toContain(
      'vars = { API = "a", I18N_MODE = "staging" } # one per {env}',
    );
  });

  it('refuses an inline table that does not close on its line, naming it', () => {
    const refusal = (path: string): string =>
      `${FILE} holds ${path} as an inline table that does not close on its line: \`create-gco-app add i18n\` sets ` +
      'its i18n keys only where it can find them.';
    // (a) a TOML 1.1 multi-line inline table; (b) a multi-line string inside an inline table.
    for (const line of ['vars = {\n  API = "a",\n}', 'vars = { NOTE = """one\ntwo""" }']) {
      expect(() => setI18nWranglerKeys(withStaging(line), FILE)).toThrow(refusal('env.staging.vars'));
    }
    const top = `name = "p-api"\nvars = {\n  API = "a",\n}\n\n${BINDINGS_BEGIN_MARK}\n${BINDINGS_END_MARK}\n`;
    expect(() => setI18nWranglerKeys(top, FILE)).toThrow(refusal('vars'));
  });

  it('leaves an inline table that does not close on its line where its place already holds every key', () => {
    const region = `${BINDINGS_BEGIN_MARK}\n${BINDINGS_END_MARK}\n`;
    const text =
      'name = "p"\n\n[vars]\nI18N_MODE = "development"\n\n[assets]\ndirectory = "./public"\nbinding = "ASSETS"\n\n' +
      '[env.staging]\nname = "p-staging"\nvars = {\n  API = "a",\n  I18N_MODE = "staging",\n}\n' +
      `assets = { directory = "./dist/assets", binding = "ASSETS" }\n\n${region}`;
    expect(setI18nWranglerKeys(text, FILE)).toBe(text);
  });

  it('refuses a file that does not parse as TOML before the edit, naming the file', () => {
    // The escaped quote leaves the string open; the line the edit writes in its place would parse.
    const text = `[vars]\nI18N_MODE = "a\\"\n\n${BINDINGS_BEGIN_MARK}\n${BINDINGS_END_MARK}\n`;
    expect(() => setI18nWranglerKeys(text, FILE)).toThrow(`${FILE} does not parse as TOML (`);
  });

  it("refuses an edit that would change a product's own value, naming it", () => {
    // A line inside a multi-line string reads as a key line, so the edit would rewrite the string.
    const text = `[vars]\nNOTE = """\nI18N_MODE = "x"\n"""\nI18N_MODE = "development"\n\n${BINDINGS_BEGIN_MARK}\n${BINDINGS_END_MARK}\n`;
    expect(() => setI18nWranglerKeys(text, FILE)).toThrow(
      `${FILE} holds the product's vars.NOTE, which the edit would change: \`create-gco-app add i18n\` sets its i18n ` +
        'keys only where it can find them.',
    );
  });

  it("refuses an edit that would change an environment's own value, naming it", () => {
    const region = `${BINDINGS_BEGIN_MARK}\n${BINDINGS_END_MARK}\n`;
    const text = `name = "p"\n\n[env.staging]\nname = "p-staging"\n\n[env.staging.vars]\nNOTE = """\nI18N_MODE = "x"\n"""\nI18N_MODE = "staging"\n\n${region}`;
    const refusal = `${FILE} holds the product's env.staging.vars.NOTE, which the edit would change`;
    expect(() => setI18nWranglerKeys(text, FILE)).toThrow(refusal);
    // (c) the same misread with no I18N_MODE of its own: the value it would change is named, not the key it lacks.
    const lacking = withStaging('\n[env.staging.vars]\nAPI = "a"\nNOTE = """\nI18N_MODE = "x"\n"""');
    expect(() => setI18nWranglerKeys(lacking, FILE)).toThrow(refusal);
  });
});
