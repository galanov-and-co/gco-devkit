import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { existsSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ensureFirstPartyLicenceEntries, FIRST_PARTY_LICENCE_REASON } from './osv-ledger.js';

const TEMPLATE = path.join(import.meta.dirname, '../../../templates/root/osv-scanner.toml.eta');
const BEGIN = '# --- BEGIN template-managed overrides (generated first-party + baseline; do not hand-edit) ---\n';
const END = '# --- END template-managed overrides. Hand-authored entries below. ---\n';
const entry = (name: string): string =>
  `[[PackageOverrides]]\nname = "${name}"\nlicense.ignore = true\nreason = "${FIRST_PARTY_LICENCE_REASON}"\n`;
const BASELINE = '# Baseline.\n\n[[PackageOverrides]]\nname = "caniuse-lite"\nlicense.ignore = true\nreason = "Data."\n\n';
/** A generated ledger's shape: the first-party entries, each after a blank line, then the baseline entries. */
const ledger = (names: string[]): string =>
  `ScanGoModVersion = true\n\n${BEGIN}# First-party packages.\n${names.map((n) => `\n${entry(n)}`).join('')}\n${BASELINE}${END}`;

let dir: string;
const file = (): string => path.join(dir, 'osv-scanner.toml');
const read = (): Promise<string> => readFile(file(), 'utf-8');

beforeEach(async () => {
  dir = await mkdtemp(path.join(tmpdir(), 'osv-ledger-'));
});
afterEach(async () => {
  vi.restoreAllMocks();
  await rm(dir, { recursive: true, force: true });
});

describe('ensureFirstPartyLicenceEntries', () => {
  it("renders the template's first-party reason", () => {
    expect(readFileSync(TEMPLATE, 'utf-8')).toContain(`reason = "${FIRST_PARTY_LICENCE_REASON}"\n`);
  });

  it.each([
    ['between two entries', ['@galanov-and-co/a', '@galanov-and-co/c'], '@galanov-and-co/b'],
    ['before the first entry', ['@galanov-and-co/b', '@galanov-and-co/c'], '@galanov-and-co/a'],
    ['after the last entry', ['@galanov-and-co/a', '@galanov-and-co/b'], '@galanov-and-co/c'],
  ])('writes a missing entry %s, in name order, as create renders it', async (_label, held, name) => {
    await writeFile(file(), ledger(held), 'utf-8');

    expect(await ensureFirstPartyLicenceEntries(dir, [name])).toEqual([name]);
    expect(await read()).toBe(ledger([...held, name].sort()));
  });

  it('writes several missing names in one call, and a second call writes nothing', async () => {
    await writeFile(file(), ledger(['@galanov-and-co/b']), 'utf-8');
    const names = ['@galanov-and-co/d', '@galanov-and-co/a', '@galanov-and-co/c'];

    expect(await ensureFirstPartyLicenceEntries(dir, names)).toEqual(['@galanov-and-co/a', '@galanov-and-co/c', '@galanov-and-co/d']);
    const after = await read();
    expect(after).toBe(ledger(['@galanov-and-co/a', '@galanov-and-co/b', '@galanov-and-co/c', '@galanov-and-co/d']));
    expect(await ensureFirstPartyLicenceEntries(dir, names)).toEqual([]);
    expect(await read()).toBe(after);
  });

  it('leaves a held entry as the project has it, wherever it sits and however it is written', async () => {
    const before = `${ledger([])}\n[[PackageOverrides]]\nname = '@galanov-and-co/a'\nlicense.ignore = true\nreason = "Mine."\n`;
    await writeFile(file(), before, 'utf-8');

    expect(await ensureFirstPartyLicenceEntries(dir, ['@galanov-and-co/a'])).toEqual([]);
    expect(await read()).toBe(before);
  });

  it('writes nothing for a third-party name', async () => {
    const before = ledger(['@galanov-and-co/a']);
    await writeFile(file(), before, 'utf-8');

    expect(await ensureFirstPartyLicenceEntries(dir, ['astro', '@cloudflare/vitest-plugin'])).toEqual([]);
    expect(await read()).toBe(before);
  });

  it('writes above the closing marker when the region holds no first-party entry', async () => {
    const before = `${BEGIN}${BASELINE}${END}\n# Mine.\n`;
    await writeFile(file(), before, 'utf-8');

    expect(await ensureFirstPartyLicenceEntries(dir, ['@galanov-and-co/a'])).toEqual(['@galanov-and-co/a']);
    expect(await read()).toBe(`${BEGIN}${BASELINE}${entry('@galanov-and-co/a')}\n${END}\n# Mine.\n`);
  });

  it.each([
    ['a final newline', 'ScanGoModVersion = true\n'],
    ['no final newline', 'ScanGoModVersion = true'],
  ])('appends to a ledger with no marker and %s', async (_label, before) => {
    await writeFile(file(), before, 'utf-8');

    expect(await ensureFirstPartyLicenceEntries(dir, ['@galanov-and-co/a'])).toEqual(['@galanov-and-co/a']);
    expect(await read()).toBe(`ScanGoModVersion = true\n\n${entry('@galanov-and-co/a')}`);
  });

  it('writes after a last entry whose keys are in another order', async () => {
    const b = '[[PackageOverrides]]\nname = "@galanov-and-co/b"\nreason = "Mine."\nlicense.ignore = true\n';
    const before = `${BEGIN}# First-party.\n\n${entry('@galanov-and-co/a')}\n${b}\n${BASELINE}${END}`;
    await writeFile(file(), before, 'utf-8');

    expect(await ensureFirstPartyLicenceEntries(dir, ['@galanov-and-co/c'])).toEqual(['@galanov-and-co/c']);
    expect(await read()).toBe(before.replace(`${b}\n`, `${b}\n${entry('@galanov-and-co/c')}\n`));
  });

  it('writes after a last entry with no reason line, at the end of a ledger with no marker', async () => {
    const before = 'ScanGoModVersion = true\n\n[[PackageOverrides]]\nname = "@galanov-and-co/a"\nlicense.ignore = true\n';
    await writeFile(file(), before, 'utf-8');

    expect(await ensureFirstPartyLicenceEntries(dir, ['@galanov-and-co/c'])).toEqual(['@galanov-and-co/c']);
    expect(await read()).toBe(`${before}\n${entry('@galanov-and-co/c')}`);
  });

  it('places the entry among the template region\'s entries, not after a hand-authored one below the marker', async () => {
    const mine = `\n${entry('@galanov-and-co/zz-private')}`;
    await writeFile(file(), `${ledger(['@galanov-and-co/a', '@galanov-and-co/b'])}${mine}`, 'utf-8');

    expect(await ensureFirstPartyLicenceEntries(dir, ['@galanov-and-co/c'])).toEqual(['@galanov-and-co/c']);
    expect(await read()).toBe(`${ledger(['@galanov-and-co/a', '@galanov-and-co/b', '@galanov-and-co/c'])}${mine}`);
  });

  it('keeps CRLF line endings, and reads a name line with a trailing comment', async () => {
    const crlf = (text: string): string => text.replace(/\n/g, '\r\n');
    const commented = (text: string): string => text.replace('name = "@galanov-and-co/z"', 'name = "@galanov-and-co/z" # mine');
    await writeFile(file(), crlf(commented(ledger(['@galanov-and-co/a', '@galanov-and-co/z']))), 'utf-8');

    expect(await ensureFirstPartyLicenceEntries(dir, ['@galanov-and-co/c'])).toEqual(['@galanov-and-co/c']);
    expect(await read()).toBe(crlf(commented(ledger(['@galanov-and-co/a', '@galanov-and-co/c', '@galanov-and-co/z']))));
  });

  it('writes nothing, and warns, when the entry would not read back as written', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    const before = `${BEGIN}\n[[PackageOverrides]]\nname = "@galanov-and-co/a"\nlicense.ignore = true\nreason = """\nOne.\n\nTwo.\n"""\n\n${END}`;
    await writeFile(file(), before, 'utf-8');

    expect(await ensureFirstPartyLicenceEntries(dir, ['@galanov-and-co/c'])).toEqual([]);
    expect(await read()).toBe(before);
    expect(warn).toHaveBeenCalledWith(expect.stringContaining('@galanov-and-co/c'));
  });

  it('writes nothing, and creates no file, when the project has no osv-scanner.toml', async () => {
    expect(await ensureFirstPartyLicenceEntries(dir, ['@galanov-and-co/a'])).toEqual([]);
    expect(existsSync(file())).toBe(false);
  });

  it('writes nothing into a ledger that does not parse', async () => {
    const before = `${ledger(['@galanov-and-co/b'])}[[PackageOverrides]\n`;
    await writeFile(file(), before, 'utf-8');

    expect(await ensureFirstPartyLicenceEntries(dir, ['@galanov-and-co/a'])).toEqual([]);
    expect(await read()).toBe(before);
  });
});
