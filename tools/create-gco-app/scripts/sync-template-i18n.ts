#!/usr/bin/env tsx
/**
 * Write the root template's pseudo-locale catalogs and lock from its English.
 *
 * `templates/root/i18n/` holds `en.json` and `brief.md`, which a person writes, and `en-XA.json`, `ar-XB.json` and
 * `translate.lock`, which `gco-i18n translate` writes from them: the pseudo-locales by the transform, with no model
 * call. Those three are copied into every scaffold verbatim, so they are generated here, by the tool's own
 * `translate`, in a scratch product, never typed. `sync:template-i18n:check` is in `quality:local` and
 * `sync-template-i18n.unit.test.ts` runs it on every pull request: an `en.json` edit without a re-run goes red.
 *
 * The pseudo-locales' part of the lock is rebuilt: their entries, and their catalogs' hashes, which are the only
 * catalog hashes the run keeps (every other hash it writes is `sync`'s, of a file a scaffold's own `sync` writes for
 * its own components). Everything else in the committed lock is carried over as it stands: the model languages'
 * entries, signals and catalog hashes `gco-i18n lock import` merged in (phase-12-drill.md step 10), and the ledger.
 *
 * `translate` is not in `@galanov-and-co/i18n-cli`'s exports, so it is imported from the tool's source in this
 * repository, by a path the type checker does not follow. The client it gets throws on any call: a pseudo-locale
 * needs none, and a call would mean a run that spends.
 *
 * Usage:
 *   tsx scripts/sync-template-i18n.ts            # write the files
 *   tsx scripts/sync-template-i18n.ts --check    # exit 1 when one is stale
 */

import { mkdtempSync, readFileSync, rmSync, writeFileSync, mkdirSync, existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

import { emptyLock, formatReport, parseLock, preflight, readProduct, serializeLock, sync } from '@galanov-and-co/i18n-cli';

/** `tools/create-gco-app`. */
export const PACKAGE_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

/** The template's catalog directory, relative to the package. */
export const TEMPLATE_I18N = 'templates/root/i18n';

/** What a person writes, and what this script writes from it. */
export const AUTHORED = ['en.json', 'brief.md'] as const;
export const GENERATED = ['en-XA.json', 'ar-XB.json', 'translate.lock'] as const;

const PSEUDO_LOCALES = ['en-XA', 'ar-XB'];

/** The scaffold default's spec block, as `create` writes it. */
const SPEC = { name: 'template', org: 'template', domain: 'example.com', i18n: { defaultLocale: 'en', maxTier: 1 }, components: [] };

type Translate = (
  root: string,
  options: { client: unknown; cells: unknown; only: readonly string[] },
) => Promise<{ problems: readonly unknown[]; calls: number }>;

/** The tool's `translate`, from its source beside this package. */
async function loadTranslate(): Promise<Translate> {
  const source = path.resolve(PACKAGE_ROOT, '../i18n-cli/src/translate/run.ts');
  const module = (await import(pathToFileURL(source).href)) as { translate: Translate };
  return module.translate;
}

/** The generated files' contents, by name, for the authored files in `i18nDir`. */
export async function generateTemplateI18n(i18nDir: string): Promise<Record<string, string>> {
  const scratch = mkdtempSync(path.join(tmpdir(), 'cga-template-i18n-'));
  try {
    mkdirSync(path.join(scratch, 'i18n'));
    for (const file of AUTHORED) writeFileSync(path.join(scratch, 'i18n', file), readFileSync(path.join(i18nDir, file)));
    writeFileSync(path.join(scratch, '.gco.spec.json'), `${JSON.stringify(SPEC, null, 2)}\n`);

    const product = readProduct(scratch);
    const { problems, ready } = preflight(product, 'sync');
    if (ready === undefined) throw new Error(formatReport(problems, 'nothing was generated'));
    sync(product, ready);

    const cell = { row: 'none', provider: 'claude', model: 'none', effort: 'high' };
    const refuse = (): never => {
      throw new Error('a pseudo-locale needs no model call, and this run asked for one');
    };
    const client = { loggedIn: refuse, translate: refuse, review: refuse };
    const translate = await loadTranslate();
    const result = await translate(scratch, { client, cells: { translator: cell, reviewer: cell }, only: PSEUDO_LOCALES });
    if (result.problems.length > 0 || result.calls !== 0) {
      throw new Error(`translate refused or called a model: ${JSON.stringify(result)}`);
    }

    const out: Record<string, string> = {};
    for (const file of GENERATED) out[file] = readFileSync(path.join(scratch, 'i18n', file), 'utf8');
    const lock = parseLock(out['translate.lock']!, 'translate.lock');
    const catalogs = PSEUDO_LOCALES.map((tag) => `i18n/${tag}.json`);
    for (const file of Object.keys(lock.files)) if (!catalogs.includes(file)) delete lock.files[file];
    // Carry over everything that is not the pseudo-locales': lock import's model languages and the ledger.
    const committedFile = path.join(i18nDir, 'translate.lock');
    const committed = existsSync(committedFile) ? parseLock(readFileSync(committedFile, 'utf8'), committedFile) : emptyLock();
    for (const [tag, entries] of Object.entries(committed.entries)) if (!PSEUDO_LOCALES.includes(tag)) lock.entries[tag] = entries;
    for (const [tag, record] of Object.entries(committed.languages)) if (!PSEUDO_LOCALES.includes(tag)) lock.languages[tag] = record;
    for (const [file, hash] of Object.entries(committed.files)) if (!catalogs.includes(file)) lock.files[file] = hash;
    Object.assign(lock.ledger, committed.ledger);
    out['translate.lock'] = serializeLock(lock);
    return out;
  } finally {
    rmSync(scratch, { recursive: true, force: true });
  }
}

/** The generated files that differ from what `i18nDir` holds. */
export async function staleTemplateI18n(i18nDir: string): Promise<string[]> {
  const expected = await generateTemplateI18n(i18nDir);
  return GENERATED.filter((file) => {
    const at = path.join(i18nDir, file);
    return !existsSync(at) || readFileSync(at, 'utf8') !== expected[file];
  });
}

async function main(): Promise<void> {
  const check = process.argv.includes('--check');
  const i18nDir = path.join(PACKAGE_ROOT, TEMPLATE_I18N);
  if (check) {
    const stale = await staleTemplateI18n(i18nDir);
    if (stale.length > 0) {
      console.error(`${TEMPLATE_I18N}: stale ${stale.join(', ')}; run pnpm sync:template-i18n`);
      process.exit(1);
    }
    console.log(`${TEMPLATE_I18N}: the pseudo-locale catalogs and the lock match en.json.`);
    return;
  }
  const files = await generateTemplateI18n(i18nDir);
  for (const [file, content] of Object.entries(files)) writeFileSync(path.join(i18nDir, file), content);
  console.log(`${TEMPLATE_I18N}: wrote ${Object.keys(files).join(', ')}.`);
}

if (process.argv[1] !== undefined && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  await main();
}
