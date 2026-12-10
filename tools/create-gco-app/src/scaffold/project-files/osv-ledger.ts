import { existsSync } from 'node:fs';
import { readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { parse as parseToml } from 'smol-toml';

/** The scope whose packages publish to the private registry deps.dev does not index. */
const FIRST_PARTY_SCOPE = '@galanov-and-co/';

/**
 * The `reason` of a first-party licence entry, as `templates/root/osv-scanner.toml.eta` renders it: create and add
 * write one entry, byte for byte.
 */
export const FIRST_PARTY_LICENCE_REASON =
  'First-party package published to a private GitHub Packages registry, which deps.dev does not index; the licence ' +
  'resolves as UNKNOWN and cannot be published there.';

/** A first-party entry's lines, as the template renders each one. */
function entryLines(name: string): string[] {
  return ['[[PackageOverrides]]', `name = "${name}"`, 'license.ignore = true', `reason = "${FIRST_PARTY_LICENCE_REASON}"`];
}

const BEGIN_MARKER = '# --- BEGIN template-managed overrides';
const END_MARKER = '# --- END template-managed overrides.';

/** A first-party `[[PackageOverrides]]` entry: its name, its header's line and the line after its last one. */
interface Entry {
  name: string;
  start: number;
  end: number;
}

/**
 * The first-party entries between `from` and `to`: each `[[PackageOverrides]]` header whose `name` names one, ending
 * at the next blank line, table header or comment line.
 */
function firstPartyEntries(lines: readonly string[], from: number, to: number): Entry[] {
  const entries: Entry[] = [];
  for (let start = from; start < to; start++) {
    if (lines[start]!.trim() !== '[[PackageOverrides]]') continue;
    let end = start + 1;
    while (end < to && !/^\s*($|\[|#)/.test(lines[end]!)) end++;
    const name = lines
      .slice(start + 1, end)
      .map((line) => /^\s*name\s*=\s*(["'])(@galanov-and-co\/[^"']+)\1/.exec(line)?.[2])
      .find((found) => found !== undefined);
    if (name !== undefined) entries.push({ name, start, end });
  }
  return entries;
}

/** A parsed ledger with the entries `names` hold taken out, to compare with the ledger before the write. */
function without(parsed: Record<string, unknown>, names: ReadonlySet<string>): string {
  const overrides = (parsed['PackageOverrides'] ?? []) as { name?: unknown }[];
  return JSON.stringify({
    ...parsed,
    PackageOverrides: overrides.filter((entry) => !names.has(String(entry.name))),
  });
}

/**
 * Write the licence entry of each first-party name in `names` that the project's `osv-scanner.toml` lacks, and return
 * the names written.
 *
 * `create` renders an entry for every first-party name in the scaffold catalog, and `add` never re-renders the file, so
 * a project created before a first-party package joined the catalog lacks its entry, and the licence half of
 * `scan:osv` reports the package as UNKNOWN once installed. The entry goes where `create` renders it: among the
 * first-party entries of the template-managed region (of the whole file when it has no markers), in name order. A
 * region with none takes it above its closing marker, and a ledger with no marker at its end. The file's line endings
 * are kept.
 *
 * The result is read back before it is written: unless it holds each entry written, and everything it held before,
 * unchanged, nothing is written and a warning names the entries to add by hand. Nothing is written either when the
 * project has no `osv-scanner.toml` (no ledger to complete) or one that does not parse: `scan:osv` fails on an
 * unreadable config by itself.
 */
export async function ensureFirstPartyLicenceEntries(projectRoot: string, names: Iterable<string>): Promise<string[]> {
  const ledgerPath = path.join(projectRoot, 'osv-scanner.toml');
  if (!existsSync(ledgerPath)) return [];
  const text = await readFile(ledgerPath, 'utf-8');
  let before: Record<string, unknown>;
  try {
    before = parseToml(text);
  } catch {
    return [];
  }
  const held = new Set(((before['PackageOverrides'] ?? []) as { name?: unknown }[]).map((entry) => String(entry.name)));
  const missing = [...new Set(names)].filter((name) => name.startsWith(FIRST_PARTY_SCOPE) && !held.has(name)).sort();
  if (missing.length === 0) return [];

  const eol = text.includes('\r\n') ? '\r\n' : '\n';
  const lines = text.split(/\r?\n/);
  for (const name of missing) {
    const begin = lines.findIndex((line) => line.startsWith(BEGIN_MARKER));
    const close = lines.findIndex((line) => line.startsWith(END_MARKER));
    const bounded = begin !== -1 && close > begin;
    const entries = firstPartyEntries(lines, bounded ? begin + 1 : 0, bounded ? close : lines.length);
    const after = entries.find((entry) => entry.name > name);
    const last = entries.at(-1);
    if (after !== undefined) lines.splice(after.start, 0, ...entryLines(name), '');
    else if (last !== undefined) lines.splice(last.end, 0, '', ...entryLines(name));
    else if (close !== -1) lines.splice(close, 0, ...entryLines(name), '');
    else if (lines.at(-1) === '') lines.splice(lines.length - 1, 0, ...(lines.length > 1 ? [''] : []), ...entryLines(name));
    else lines.push('', ...entryLines(name), '');
  }
  const written = lines.join(eol);

  let readBack: Record<string, unknown> | undefined;
  try {
    readBack = parseToml(written);
  } catch {
    readBack = undefined;
  }
  const added = new Set(missing);
  const entriesBack = ((readBack?.['PackageOverrides'] ?? []) as Record<string, unknown>[]).filter((entry) =>
    added.has(String(entry['name'])),
  );
  const intact =
    readBack !== undefined &&
    without(readBack, added) === without(before, added) &&
    entriesBack.length === missing.length &&
    entriesBack.every(
      (entry) =>
        JSON.stringify(entry) ===
        JSON.stringify({ name: entry['name'], license: { ignore: true }, reason: FIRST_PARTY_LICENCE_REASON }),
    );
  if (!intact) {
    console.warn(
      `${ledgerPath}: could not add the licence entries of ${missing.join(', ')} without changing what the file ` +
        'already holds, so it was left as it is. Add each as a [[PackageOverrides]] entry with ' +
        `license.ignore = true and reason = "${FIRST_PARTY_LICENCE_REASON}", or scan:osv reports its licence as UNKNOWN.`,
    );
    return [];
  }
  await writeFile(ledgerPath, written, 'utf-8');
  return missing;
}
