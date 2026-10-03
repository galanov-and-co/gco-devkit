import { mkdirSync, mkdtempSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';

import { afterAll, describe, expect, it } from 'vitest';

import { pseudoLocalize } from './pseudo.js';
import { SENTINEL_FORMS, listFiles, pseudoPathSegment, scanContent, scanFiles, uploadListFromWranglerLog } from './pseudo-scan.js';

const scratch = realpathSync(mkdtempSync(path.join(tmpdir(), 'i18n-pseudo-scan-')));
afterAll(() => rmSync(scratch, { recursive: true, force: true }));

const EN_XA = pseudoLocalize('Welcome to {name}', 'en-XA');
const AR_XB = pseudoLocalize('Welcome to {name}', 'ar-XB');
/** What a bundler with an ASCII charset writes: every non-ASCII code unit as `\uXXXX`. */
const asciiEscaped = (text: string): string =>
  text.replace(/[^\x20-\x7e]/g, (ch) => `\\u${(ch.codePointAt(0) as number).toString(16).padStart(4, '0')}`);

describe('scanContent: the sentinel', () => {
  const encodings: ReadonlyArray<readonly [string, Buffer]> = [
    ['UTF-8', Buffer.from(JSON.stringify({ home: EN_XA }))],
    ['UTF-16LE', Buffer.from(`str:${AR_XB}`, 'utf16le')],
    ['UTF-16LE', Buffer.from(`str:${EN_XA}`, 'utf16le')],
    ['\\u2063', Buffer.from(`const m = "${asciiEscaped(EN_XA)}";`)],
    ['\\u2063', Buffer.from(`const m = "${asciiEscaped(AR_XB)}";`)],
    ['\\u{2063}', Buffer.from('const m = `\\u{2063}\\u{2063}x`;')],
    ['&#x2063;', Buffer.from('<p>&#x2063;&#x2063;[Ŵéļçöɱé]</p>')],
    ['&#8291;', Buffer.from('<p>&#8291;&#8291;[Ŵéļçöɱé]</p>')],
  ];
  for (const [form, content] of encodings) {
    it(`finds it as ${form}`, () => {
      expect(scanContent('f', content).map((f) => f.found)).toContain(form);
    });
  }

  it('does not take ASCII for UTF-16: U+2063 U+2063 is the bytes of "c c "', () => {
    expect(scanContent('index.js', Buffer.from('function c c (){} // abc c [x] c c \u200f'))).toEqual([]);
    expect(scanContent('one', Buffer.from(`str:${EN_XA}`, 'utf16le'))).toEqual([{ file: 'one', kind: 'sentinel', found: 'UTF-16LE' }]);
  });

  it('looks for every form it names', () => {
    expect(SENTINEL_FORMS.map(([form]) => form)).toEqual([
      'UTF-8',
      'UTF-16LE',
      'UTF-16LE',
      '\\u2063',
      '\\u{2063}',
      '&#x2063;',
      '&#8291;',
    ]);
  });

  // The real-paragraph control runs on the E2E scaffold (results.md, Phase 10); these are the marks it stands for.
  const realText: ReadonlyArray<readonly [string, string]> = [
    ['fr', 'Déjà, l’élève prête « ça » à l’hôtel (voir [note]) — à bientôt.'],
    ['vi', 'Tiếng Việt viết bằng chữ Quốc ngữ, có dấu: ă â đ ê ô ơ ư, ạ ả ã ấ ầ ẩ ẫ ậ.'],
    ['ar', '‏مرحبا ‫بالعالم (العربي)‬‏ ١٢٣'],
    ['he', '‏שלום ‫עולם [עברית]‬‏'],
  ];
  for (const [language, text] of realText) {
    it(`finds nothing in real ${language} text, in every encoding`, () => {
      for (const content of [Buffer.from(text), Buffer.from(text, 'utf16le'), Buffer.from(asciiEscaped(text))]) {
        expect(scanContent('f', content)).toEqual([]);
      }
    });
  }
});

describe('pseudo paths', () => {
  it('names a segment for a pseudo-locale, never a tag inside another word', () => {
    expect(pseudoPathSegment('en-XA/index.html')).toBe('en-XA');
    expect(pseudoPathSegment('_i18n/ar-XB.json')).toBe('ar-XB.json');
    expect(pseudoPathSegment('_i18n/intl/en-XA.js')).toBe('en-XA.js');
    expect(pseudoPathSegment('fr/en-XAmple.html')).toBeUndefined();
    expect(pseudoPathSegment('en-XAB/index.html')).toBeUndefined();
    expect(pseudoPathSegment('_i18n/en.json')).toBeUndefined();
  });

  it('names a pseudo segment in any case, as the template leak sweep does', () => {
    expect(pseudoPathSegment('EN-xa/index.html')).toBe('EN-xa');
    expect(pseudoPathSegment('_i18n/ar-xb.json')).toBe('ar-xb.json');
  });

  it('finds a pseudo path written in a file, and not a pseudo tag alone', () => {
    expect(scanContent('a.js', Buffer.from('fetch(`/_i18n/en-XA.json`)'))).toEqual([{ file: 'a.js', kind: 'path-in-text', found: 'en-XA.json' }]);
    expect(scanContent('s.xml', Buffer.from('<loc>https://x.test/ar-XB/</loc>'))).toEqual([{ file: 's.xml', kind: 'path-in-text', found: '/ar-XB/' }]);
    expect(scanContent('l.js', Buffer.from("export const LOCALES=['en','fr','en-XA','ar-XB']"))).toEqual([]);
  });

  it('finds a pseudo path written in a file in any case, each spelling once', () => {
    expect(scanContent('a.js', Buffer.from('go("/EN-xa/"); go("/EN-xa/"); fetch("/_i18n/ar-xb.json")'))).toEqual([
      { file: 'a.js', kind: 'path-in-text', found: '/EN-xa/' },
      { file: 'a.js', kind: 'path-in-text', found: 'ar-xb.json' },
    ]);
  });
});

describe('scanContent: a path naming a file the same dry run ignored (PD-115)', () => {
  const scan = (text: string, ignored: readonly string[]): string[] =>
    scanContent('chunks/entrypoints.mjs', Buffer.from(text), new Set(ignored)).map((f) => `${f.kind} ${f.found}`);
  const CATALOGS = ['_i18n/en-XA.json', '_i18n/ar-XB.json'];

  it("drops a whole quoted string naming an ignored file, from the assets root or under a base", () => {
    const manifest = '{"assets":["/favicon.ico","/_i18n/ar-XB.json","/_i18n/en-XA.json","/_i18n/en.json"]}';
    expect(scan(manifest, [])).toEqual(['path-in-text ar-XB.json', 'path-in-text en-XA.json']);
    expect(scan(manifest, CATALOGS)).toEqual([]);
    // A base is part of the path on both sides: Astro writes it into the manifest, wrangler into the ignored path.
    const based = `{"assets":["/main/_i18n/en-XA.json"]}`;
    expect(scan(based, ['main/_i18n/en-XA.json'])).toEqual([]);
    expect(scan(based, CATALOGS)).toEqual(['path-in-text en-XA.json']);
    // Without the leading slash, and in any quote a bundler writes.
    expect(scan(`['_i18n/en-XA.json', \`/_i18n/ar-XB.json\`]`, CATALOGS)).toEqual([]);
    // Phase 10's second web control: a pseudo page kept back by .assetsignore, named in the manifest.
    expect(scan('"/en-XA/index.html"', ['en-XA/index.html'])).toEqual([]);
  });

  it('keeps a pseudo route or file named any other way', () => {
    // A link to the pseudo route: not a file the dry run ignored.
    expect(scan('<a href="/en-XA/">x</a>', ['en-XA/index.html'])).toEqual(['path-in-text /en-XA/']);
    // A link without its trailing slash names the pseudo page's folder, not a file, at the root or under a base.
    const pages = ['en-XA/about/index.html', 'main/en-XA/about/index.html'];
    expect(scan('go("/en-XA/about")', pages)).toEqual(['path-in-text /en-XA/']);
    expect(scan('go("/main/en-XA/about")', pages)).toEqual(['path-in-text /en-XA/']);
    // A string closes on the quote that opened it.
    expect(scan('"/_i18n/en-XA.json\'', CATALOGS)).toEqual(['path-in-text en-XA.json']);
    // One leading slash is the assets root; two are not.
    expect(scan('"//_i18n/en-XA.json"', CATALOGS)).toEqual(['path-in-text en-XA.json']);
    // A path in a longer string, or no string at all.
    expect(scan('fetch("/_i18n/en-XA.json?v=2")', CATALOGS)).toEqual(['path-in-text en-XA.json']);
    expect(scan('fetch("https://x.test/_i18n/en-XA.json")', CATALOGS)).toEqual(['path-in-text en-XA.json']);
    expect(scan('// see /_i18n/en-XA.json', CATALOGS)).toEqual(['path-in-text en-XA.json']);
    // One ignored mention does not cover another of the same text.
    expect(scan('["/_i18n/en-XA.json", "/x/en-XA.json"]', CATALOGS)).toEqual(['path-in-text en-XA.json']);
    // Another case is another file.
    expect(scan('"/_i18n/EN-xa.json"', CATALOGS)).toEqual(['path-in-text EN-xa.json']);
  });

  it('never drops a sentinel', () => {
    expect(scan(`"${EN_XA}" "/_i18n/en-XA.json"`, CATALOGS)).toEqual(['sentinel UTF-8']);
  });
});

describe('scanFiles and listFiles', () => {
  it('reports each path and content finding, with what it read', () => {
    const dir = path.join(scratch, 'export');
    mkdirSync(path.join(dir, 'en-XA'), { recursive: true });
    mkdirSync(path.join(dir, '_expo'), { recursive: true });
    writeFileSync(path.join(dir, 'en-XA/index.html'), '<p>x</p>');
    writeFileSync(path.join(dir, '_expo/bundle.hbc'), Buffer.concat([Buffer.from([0xc6, 0x1f]), Buffer.from(EN_XA, 'utf16le')]));
    writeFileSync(path.join(dir, 'clean.js'), 'export {}');
    const files = listFiles(dir);
    expect(files).toEqual(['_expo/bundle.hbc', 'clean.js', 'en-XA/index.html']);
    const result = scanFiles(dir, files);
    expect(result.files).toBe(3);
    expect(result.bytes).toBeGreaterThan(0);
    expect(result.findings).toEqual([
      { file: '_expo/bundle.hbc', kind: 'sentinel', found: 'UTF-16LE' },
      { file: 'en-XA/index.html', kind: 'path', found: 'en-XA' },
    ]);
  });

  it('passes the ignored files to each content scan; a path finding stands', () => {
    const dir = path.join(scratch, 'ignored');
    mkdirSync(path.join(dir, '_i18n'), { recursive: true });
    writeFileSync(path.join(dir, 'manifest.mjs'), '["/_i18n/en-XA.json"]');
    writeFileSync(path.join(dir, '_i18n/en-XA.json'), '{}');
    expect(scanFiles(dir, ['manifest.mjs', '_i18n/en-XA.json'], new Set(['_i18n/en-XA.json'])).findings).toEqual([
      { file: '_i18n/en-XA.json', kind: 'path', found: 'en-XA.json' },
    ]);
  });

  it('refuses an unreadable file or directory', () => {
    expect(() => scanFiles(scratch, ['absent.js'])).toThrow('cannot read');
    expect(() => listFiles(path.join(scratch, 'absent'))).toThrow('cannot read');
  });
});

describe('uploadListFromWranglerLog', () => {
  const assets = path.join(scratch, 'client');
  mkdirSync(path.join(assets, '_i18n'), { recursive: true });
  mkdirSync(path.join(assets, '_astro'), { recursive: true });
  mkdirSync(path.join(assets, 'en-XA/about'), { recursive: true });
  for (const file of ['.assetsignore', '_headers', '_i18n/en.json', '_i18n/en-XA.json', '_astro/a.js', 'robots.txt', 'en-XA/about/index.html']) {
    writeFileSync(path.join(assets, file), 'x');
  }
  const listing = ['/.assetsignore', '/_astro', '/_headers', '/_i18n', '/robots.txt', '/_i18n/en-XA.json', '/_i18n/en.json', '/_astro/a.js'];
  const pseudoPage = ['/en-XA', '/en-XA/about', '/en-XA/about/index.html'];
  // The shape wrangler 4.137.0 prints at WRANGLER_LOG=debug (phase 10 step 4).
  const log = (count: number, entries: readonly string[]): string =>
    [
      'Writing additional module to output /tmp/out/entry.mjs',
      `✨ Read ${count} files from the assets directory ${assets}`,
      ...entries,
      'Ignoring asset: .assetsignore',
      'Ignoring asset: _headers',
      'Ignoring asset: _i18n/en-XA.json',
      'Total Upload: 3281.06 KiB / gzip: 998.73 KiB',
    ].join('\n');

  it('lists the uploaded files: entries that are files, minus the ignored ones', () => {
    expect(uploadListFromWranglerLog(log(8, listing))).toEqual({
      assetsDir: assets,
      files: ['_astro/a.js', '_i18n/en.json', 'robots.txt'],
      ignored: ['.assetsignore', '_headers', '_i18n/en-XA.json'],
    });
  });

  it('lists a symlink to a file among the files: its entry is read through the link', () => {
    symlinkSync('robots.txt', path.join(assets, 'linked.txt'));
    expect(uploadListFromWranglerLog(log(9, [...listing, '/linked.txt'])).files).toEqual(['_astro/a.js', '_i18n/en.json', 'linked.txt', 'robots.txt']);
  });

  it("lists the ignored files only: wrangler logs a pseudo page's folder as ignored too", () => {
    const withPage = log(11, [...listing, ...pseudoPage]).replace(
      'Ignoring asset: _i18n/en-XA.json',
      'Ignoring asset: en-XA/about\nIgnoring asset: en-XA/about/index.html\nIgnoring asset: _i18n/en-XA.json',
    );
    expect(uploadListFromWranglerLog(withPage).ignored).toEqual(['.assetsignore', '_headers', 'en-XA/about/index.html', '_i18n/en-XA.json']);
  });

  it('refuses a log without the listing, a short listing, or an entry that is not there', () => {
    expect(() => uploadListFromWranglerLog('Total Upload: 1 KiB / gzip: 1 KiB')).toThrow('WRANGLER_LOG=debug');
    expect(() => uploadListFromWranglerLog(log(9, listing))).toThrow('read 9 asset entries but the log lists 8');
    expect(() => uploadListFromWranglerLog(log(9, [...listing, '/gone.txt']))).toThrow('the listed asset gone.txt is not in');
  });
});
