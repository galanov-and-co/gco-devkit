/**
 * The shared messages a website's files use (the language picker, the language offer, the pages' texts), added
 * to a product that lacks them: a project scaffolded without a website, or before the template had them. The root
 * template ships each with its translations and their lock entries, so nothing here calls a model.
 */
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';

import { catalogPath, EN_FILE, LOCK_FILE, readLock, recordCatalog, updateLock } from '@galanov-and-co/i18n-cli';
import type { Lock } from '@galanov-and-co/i18n-cli';

import { TEMPLATES_DIR } from '../scaffold/templates-dir.js';
import type { I18nTool } from './product.js';

type Catalog = Record<string, Parameters<typeof recordCatalog>[2][string]>;

/** What `addWebsiteMessages` wrote into the product's `i18n/`. */
export interface AddedMessages {
  /** The keys `i18n/en.json` gained, in the template's order. */
  keys: string[];
  /**
   * The product's languages some added key is not in yet, sorted: the template has no translation for it, or the
   * lock does not record the values the catalog holds.
   */
  untranslated: string[];
}

/** A key of the template's English catalog that a website's files use, the 404 page's among them. */
export const isWebsiteKey = (key: string): boolean => /^(?:web|seo)\.|^error\.not_found$/.test(key);

const readJson = <T>(file: string): T => JSON.parse(readFileSync(file, 'utf8')) as T;

/** `text`, a catalog's JSON, with `added` after its last key; every line it holds stays as it is. */
function withAdded(text: string, added: Record<string, unknown>): string {
  const held = text.trimEnd().slice(0, -1).trimEnd();
  return `${held}${held.endsWith('{') ? '' : ','}${JSON.stringify(added, null, 2).slice(1)}\n`;
}

/**
 * Add to the product at `root` each message a website's files use that its English lacks, and in each language it
 * ships the template's translation with its lock entry. A text, a translation or a language record the product holds
 * is kept. Run it before `gco-i18n sync`, which writes the picker's and the offer's files from these messages.
 */
export function addWebsiteMessages(root: string, tool: Pick<I18nTool, 'formatReport' | 'preflight' | 'readProduct'>): AddedMessages {
  const { problems, ready } = tool.preflight(tool.readProduct(root), 'sync');
  if (ready === undefined) throw new Error(tool.formatReport(problems, 'nothing was changed'));

  const template = path.join(TEMPLATES_DIR, 'root');
  const shipped = readJson<Record<string, unknown>>(path.join(template, EN_FILE));
  const englishFile = path.join(root, EN_FILE);
  const english = readFileSync(englishFile, 'utf8');
  const held = JSON.parse(english) as Record<string, { translate?: boolean }>;
  const keys = Object.keys(shipped).filter((key) => isWebsiteKey(key) && !Object.hasOwn(held, key));
  if (keys.length === 0) return { keys, untranslated: [] };

  writeFileSync(englishFile, withAdded(english, Object.fromEntries(keys.map((key) => [key, shipped[key]]))));
  const order = [...Object.keys(held), ...keys];
  const copied = new Set(Object.keys(held).filter((key) => held[key]?.translate === false));
  const templateLock = readLock(path.join(template, LOCK_FILE));
  const untranslated: string[] = [];
  updateLock(path.join(root, LOCK_FILE), (lock) => {
    for (const tag of ready.languages) {
      if (tag === 'en') continue;
      if (!translate(root, { tag, keys, order, copied, template, templateLock, lock })) untranslated.push(tag);
    }
  });
  return { keys, untranslated: untranslated.sort() };
}

interface Translation {
  tag: string;
  keys: readonly string[];
  /** The product's English keys, the new ones last. */
  order: readonly string[];
  /** The product's keys marked `"translate": false`, which the sync copies and records. */
  copied: ReadonlySet<string>;
  template: string;
  templateLock: Lock;
  lock: Lock;
}

/**
 * Give `tag`'s catalog and `lock` the template's translations of `keys`; false when the template lacks one, or when
 * the lock lacks an entry for a value the catalog holds. `gco-i18n lock import` leaves the pseudo-locales so: a new
 * entry beside such values would make the sync refuse them as edited by hand.
 */
function translate(root: string, input: Translation): boolean {
  const { tag, keys, order, copied, template, templateLock, lock } = input;
  const source = path.join(template, catalogPath(tag));
  if (!existsSync(source)) return false;
  const translations = readJson<Catalog>(source);
  const recorded = templateLock.entries[tag] ?? {};
  const file = path.join(root, catalogPath(tag));
  const catalog = existsSync(file) ? readJson<Catalog>(file) : {};
  const held = lock.entries[tag] ?? {};
  const isManual = (value: Catalog[string]): boolean => typeof value === 'object' && value['manual'] === true;
  if (Object.entries(catalog).some(([key, value]) => !Object.hasOwn(held, key) && !isManual(value) && !copied.has(key))) return false;
  const given = keys.filter((key) => Object.hasOwn(translations, key) && Object.hasOwn(recorded, key));
  const missing = given.filter((key) => !Object.hasOwn(catalog, key));
  if (missing.length > 0) {
    const entries = (lock.entries[tag] ??= {});
    const all: Catalog = { ...catalog };
    for (const key of missing) {
      all[key] = translations[key]!;
      entries[key] = recorded[key]!;
    }
    // In English key order, as `gco-i18n translate` writes a catalog; a key English lacks stays, last.
    const ordered = [...new Set([...order.filter((key) => Object.hasOwn(all, key)), ...Object.keys(all)])];
    const written = Object.fromEntries(ordered.map((key) => [key, all[key]!]));
    writeFileSync(file, `${JSON.stringify(written, null, 2)}\n`);
    // The sync recounts a record whose keys are not its entries'; a language without one takes the template's.
    const record = templateLock.languages[tag];
    if (record !== undefined) lock.languages[tag] ??= record;
    recordCatalog(lock, tag, written);
  }
  return given.length === keys.length;
}
