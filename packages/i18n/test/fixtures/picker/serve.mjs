// The page the picker's practical check walks (packages/i18n README, "Language picker"): an English page with a
// row per tier 0–1 language, the module bundled from the built dist/ and that set's match table. Run `pnpm build`
// first, then `node test/fixtures/picker/serve.mjs <out-dir> [port]`; it writes the site to <out-dir> and serves it.
import { build } from 'esbuild';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
const dist = path.resolve(here, '../../../dist');
const [out, port = '4179'] = process.argv.slice(2);
if (out === undefined) throw new Error('usage: serve.mjs <out-dir> [port]');

const { LANGUAGES } = await import(path.join(dist, 'registry/index.js'));
const { languageNames, writeMatchTable } = await import(path.join(dist, 'build/index.js'));

const shipped = LANGUAGES.filter((language) => language.tier <= 1).map((language) => language.code);
const { names } = languageNames('en', shipped);
const escape = (text) => text.replace(/&/g, '&amp;').replace(/</g, '&lt;');
const rows = LANGUAGES.filter((language) => language.tier <= 1)
  .sort((a, b) => a.nativeName.localeCompare(b.nativeName, 'und'))
  .map(
    ({ code, nativeName, direction }) =>
      `<li><a href="/${code}/docs/" hreflang="${code}"${code === 'en' ? ' aria-current="true"' : ''}>` +
      `<span lang="${code}" dir="${direction}">${escape(nativeName)}</span> <span>${escape(names[code])}</span></a></li>`,
  )
  .join('\n        ');

await mkdir(path.join(out, 'offer'), { recursive: true });
const page = (await readFile(path.join(here, 'page.html'), 'utf8')).replace('<!-- rows -->', rows);
await writeFile(path.join(out, 'index.html'), page);
await writeFile(path.join(out, 'table.js'), `export const table = ${JSON.stringify(writeMatchTable(shipped))};\n`);
await build({
  entryPoints: [path.join(dist, 'picker/index.js')],
  bundle: true,
  minify: true,
  format: 'esm',
  target: 'es2020',
  platform: 'browser',
  outfile: path.join(out, 'picker.js'),
  logLevel: 'silent',
});
// The offer strings sync writes from the catalog, for the languages the walk offers.
const offers = {
  de: { line: 'Diese Seite gibt es auf Deutsch.', link: 'Auf Deutsch lesen', close: 'Schließen' },
  ar: { line: 'هذه الصفحة متاحة بالعربية.', link: 'اقرأ بالعربية', close: 'إغلاق' },
  fr: { line: 'Cette page existe en français.', link: 'Lire en français', close: 'Fermer' },
};
for (const [tag, strings] of Object.entries(offers)) {
  await writeFile(path.join(out, 'offer', `${tag}.json`), JSON.stringify(strings));
}

const TYPES = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript', '.json': 'application/json' };
createServer(async (request, response) => {
  const url = new URL(request.url ?? '/', 'http://localhost');
  const file = path.join(out, url.pathname === '/' ? 'index.html' : path.normalize(url.pathname));
  try {
    const body = await readFile(file);
    response.writeHead(200, { 'content-type': TYPES[path.extname(file)] ?? 'application/octet-stream' });
    response.end(body);
  } catch {
    response.writeHead(404, { 'content-type': 'text/html' }).end('<!doctype html><title>Not found</title>');
  }
}).listen(Number(port), '127.0.0.1', () => console.log(`serving ${out} on http://127.0.0.1:${port}/`));
