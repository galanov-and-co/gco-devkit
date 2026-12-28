import type { Reporter, TestCase, TestError, TestResult } from '@playwright/test/reporter';
import { existsSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { stringify } from 'yaml';

import type { Change } from './changes.ts';
import { escape, Gallery, listOf, writePage, type Section } from './report-page.ts';
import { OUTPUT } from './settings.ts';

/** Both reports go here. */
export const REPORTS = join(OUTPUT, 'report');
export const PAGE_REPORT = 'page-check.md';

/** Annotations carry everything the report needs, so it also works on the joined results of several machines. */
export const COMPARED = 'ui-checks: compared';
export const RESULT = 'ui-checks: result';
export const DECLARATIONS = 'ui-checks: declarations';
export const MAIN_SIDE = 'ui-checks: main';
/** The name of each attachment for the report page: one of a new screen, or three per changed place as in `PARTS`. */
export const ON_PAGE = 'ui-checks: on the page';
const PARTS = ['main', 'This branch', 'Changed pixels, in red'];

export interface View {
  screen: string;
  /** Device and language or theme, such as `phone en-XA`. */
  view: string;
}

export interface Compared extends View {
  /** Its place in the list of screens, devices and languages. */
  order: number;
  /** The language of the picture. What was removed has none. */
  language?: string;
}

export interface MainSide {
  commit: string;
  /** Without them there is nothing to compare with, and every screen is new. */
  hasChecks: boolean;
}

export interface Result {
  kind: 'same' | 'new' | 'removed' | 'declared' | 'undeclared';
  /** How many pixels changed. */
  pixels?: number;
  /** One key per picture of a changed place. The same key means the same change. */
  places?: string[];
  /** The change that was declared, and the file that declares it. */
  change?: string;
  file?: string;
}

interface File {
  image: Buffer;
  contentType: string;
}

interface Picture {
  image: Buffer;
  key: string;
  onPage: File[];
}

interface Row extends Compared, Result {
  pictures: Picture[];
}

/** A screen, and which of its views show something that no screen before it shows. */
interface Group {
  screen: string;
  pixels: number | undefined;
  change: string | undefined;
  views: { view: string; pictures: Picture[] }[];
  repeated: string[];
}

type Annotations = TestResult['annotations'];
export const note = (type: string, value: unknown) => ({
  type,
  description: JSON.stringify(value),
});
export const read = <T>(annotations: Annotations, type: string): T | undefined => {
  const description = annotations.find((annotation) => annotation.type === type)?.description;
  return description ? (JSON.parse(description) as T) : undefined;
};

/**
 * Writes `.visual/report/summary.md` with its pictures, and its part of the report page: biggest difference first, each
 * different picture once.
 */
export default class ComparisonReport implements Reporter {
  private rows: Row[] = [];
  private compared: Compared[] = [];
  private failures: { order: number; text: string }[] = [];
  private declarations: Change[] = [];
  private main: MainSide | undefined;
  private folder = REPORTS;

  onTestEnd(test: TestCase, { annotations, attachments, error }: TestResult): void {
    this.declarations.push(...(read<Change[]>(annotations, DECLARATIONS) ?? []));
    this.main ??= read<MainSide>(annotations, MAIN_SIDE);
    const compared = read<Compared>(annotations, COMPARED);
    if (!compared) return;
    this.compared.push(compared);
    const result = read<Result>(annotations, RESULT);
    if (!result) {
      const text = `${test.title}: ${firstLine(error?.message)}`;
      this.failures.push({ order: compared.order, text });
      return;
    }
    const files = attachments.map(({ name, contentType, body, path }) => ({
      name,
      contentType,
      image: body ?? readFileSync(path!),
    }));
    const onPage = files.filter(({ name }) => name === ON_PAGE);
    const each = result.places ? PARTS.length : 1;
    const pictures = files
      // Playwright adds a text of its own to a test that fails.
      .filter(({ name, contentType }) => name !== ON_PAGE && contentType === 'image/png')
      .map(({ image }, i) => ({
        image,
        key: result.places?.[i] ?? test.title,
        onPage: onPage.slice(i * each, (i + 1) * each),
      }));
    this.rows.push({ ...compared, ...result, pictures });
  }

  /** What belongs to no test, such as a server that doesn't start. Without it, a part that compared nothing would go unnoticed. */
  onError({ message, value }: TestError): void {
    this.failures.push({ order: -1, text: firstLine(message ?? value) });
  }

  onEnd(): void {
    // The page check has no part in this report.
    if (!this.rows.length && !this.failures.length) return;
    for (const file of existsSync(this.folder) ? readdirSync(this.folder) : [])
      if (file !== PAGE_REPORT) rmSync(join(this.folder, file), { recursive: true });
    mkdirSync(this.folder, { recursive: true });
    // They come in the order they finished in.
    this.rows.sort((a, b) => a.order - b.order);
    this.failures.sort((a, b) => a.order - b.order);
    const failures = this.failures.map(({ text }) => text);
    const of = (kind: Result['kind']) => this.rows.filter((row) => row.kind === kind);
    const used = new Set(of('declared').map(({ file, change }) => `${file}: ${change}`));
    const unused = this.declarations
      .map(({ file, change }) => `${file}: ${change}`)
      .filter((entry) => !used.has(entry));
    const [undeclared, declared, added] = [
      group(of('undeclared')),
      group(of('declared')),
      group(of('new')),
    ];
    const removed = of('removed').map(({ screen, view }) => `${screen} ${view}`.trim());
    const pictures = [undeclared, declared, added]
      .flat()
      .flatMap(({ views }) => views.flatMap((view) => view.pictures));
    const gallery = new Gallery(pictures.flatMap(({ onPage }) => onPage).length);
    const sections: (Section & { text: string })[] = [
      { title: 'Not compared', ...lines(failures) },
      {
        title: 'Changed, not declared',
        count: of('undeclared').length,
        text: this.list(undeclared),
        hint: 'The check fails until each is repaired, or declared in visual/changes/.',
        html: changesOnPage(undeclared, gallery),
      },
      {
        title: 'Changed as declared: look at each',
        count: of('declared').length,
        text: this.list(declared),
        hint: 'A declaration also covers what nobody meant to change.',
        html: changesOnPage(declared, gallery),
      },
      {
        title: 'New: look at each',
        count: of('new').length,
        text: this.list(added),
        hint: 'main has no picture of these, so only your eyes check them. A tall page is cut off here: select it to see all of it.',
        html: newOnPage(added, gallery),
      },
      { title: 'Removed', ...lines(removed) },
      { title: 'Declared, but nothing changed', ...lines(unused) },
    ];
    const found = sections.filter(({ count }) => count > 0);
    const same = of('same').length;
    const text = found
      .map(({ title, count, text }) => `\n## ${title} (${count})\n\n${text}`)
      .join('');
    writeFileSync(
      join(this.folder, 'summary.md'),
      `# Visual changes\n\nThe same: ${same}\n${text}`,
    );
    console.log(
      [`The same: ${same}`, ...found.map(({ title, count }) => `${title}: ${count}`)].join(', '),
    );
    console.log(`Report: ${join(this.folder, 'summary.md')}`);
    writePage('comparison', {
      summary: this.summary(),
      sections: found.map(({ title, count, hint, html }) => ({ title, count, hint, html })),
    });
    const wrong = found.filter(({ title }) => /^(Not compared|Changed, not declared)$/.test(title));
    const next = undeclared.length
      ? `. Declare what you meant to change in visual/changes/, in a new .yaml file whose name main doesn't have:\n\n${changeFile(of('undeclared'), this.compared)}`
      : '';
    if (wrong.length)
      githubError(
        'Visual changes',
        wrong.map(({ title, count }) => `${title}: ${count}`).join(', ') + next,
      );
  }

  /** In plain words, what was compared with what. */
  private summary(): string {
    const count = (...kinds: Result['kind'][]) =>
      this.rows.filter(({ kind }) => kinds.includes(kind)).length;
    const all = count('same', 'new', 'declared', 'undeclared');
    const commit = this.main ? ` (commit ${this.main.commit.slice(0, 7)})` : '';
    if (this.main && !this.main.hasChecks)
      return `main${commit} doesn't have these checks yet, so there is nothing to compare with: all ${all} pictures of this branch are new. Once it is merged, only what changes shows up here.`;
    return `Compared ${all} pictures of this branch with main${commit}: ${count('declared', 'undeclared')} changed, ${count('new')} new, ${count('same')} the same.`;
  }

  /** Each screen with its pictures. What an earlier one already shows, such as in the header, isn't repeated. */
  private list(groups: Group[]): string {
    const again = groups.filter(({ views }) => !views.length).map(({ screen }) => screen);
    const text = groups
      .filter(({ views }) => views.length)
      .map(({ screen, pixels, change, views, repeated }) =>
        [
          `- ${screen}${pixels ? `, up to ${pixels} pixels` : ''}${change ? `, "${change}"` : ''}\n`,
          ...views.map(({ view, pictures }) => {
            const files = pictures.map(({ image }, i) =>
              this.save(`${screen} ${view}${i ? ` ${i + 1}` : ''}`, image),
            );
            return `  - ${view}: ${files.join(', ')}\n`;
          }),
          repeated.length ? `  - only changes already listed: ${repeated.join(', ')}\n` : '',
        ].join(''),
      );
    return (
      text.join('') + (again.length ? `- only changes already listed: ${again.join(', ')}\n` : '')
    );
  }

  private save(name: string, image: Buffer): string {
    const file = `${name.replaceAll(/[^\w-]+/g, '-')}.png`;
    writeFileSync(join(this.folder, file), image);
    return file;
  }
}

/** By screen, the one with the biggest difference first. A place an earlier one already shows is left out. */
function group(rows: Row[]): Group[] {
  const seen = new Set<string>();
  const biggestFirst = rows.toSorted((a, b) => (b.pixels ?? 0) - (a.pixels ?? 0));
  return [...Map.groupBy(biggestFirst, (row) => row.screen)].map(([screen, views]) => {
    const { pixels, change } = views[0]!;
    const found = views.map(({ view, pictures }) => ({
      view,
      pictures: pictures.filter(({ key }) => !seen.has(key) && seen.add(key)),
    }));
    return {
      screen,
      pixels,
      change,
      views: found.filter(({ pictures }) => pictures.length),
      repeated: found.filter(({ pictures }) => !pictures.length).map(({ view }) => view),
    };
  });
}

/**
 * A file for `visual/changes/`, with the languages of a screen that changed only in some. The check refuses it until
 * somebody fills in `change` and `why`. The screens come last: GitHub cuts a message after 4096 characters, and the next
 * run names those that got lost.
 */
function changeFile(undeclared: Row[], compared: Compared[]): string {
  const screens = group(undeclared).map(({ screen }) => screen);
  const languagesOf = (screen: string, pictures: Compared[]) => [
    ...new Set(pictures.filter((each) => each.screen === screen).map(({ language }) => language)),
  ];
  // Empty for a screen that changed in all its languages.
  const only = (screen: string) => {
    const changed = languagesOf(screen, undeclared);
    return changed.length < languagesOf(screen, compared).length ? changed.join(' ') : '';
  };
  const entries = [...Map.groupBy(screens, only)].map(([languages, names]) => ({
    change: null,
    why: null,
    ...(languages && { languages: languages.split(' ') }),
    screens: names,
  }));
  return stringify(entries, { nullStr: '' });
}

function changesOnPage(groups: Group[], gallery: Gallery): string {
  const again = groups.filter(({ views }) => !views.length).map(({ screen }) => screen);
  const shown = groups
    .filter(({ views }) => views.length)
    .map(({ screen, pixels, change, views, repeated }) => {
      const places = views.flatMap(({ view, pictures }) =>
        pictures.map(({ onPage }) => {
          const parts = onPage.map((file, i) => ({
            ...file,
            label: PARTS[i]!,
            alt: `${screen}, ${view}: ${PARTS[i]}`,
          }));
          return `<p>${escape(view)}</p>${gallery.row('change', parts)}`;
        }),
      );
      const more = repeated.length
        ? `<p>Only changes already shown: ${escape(repeated.join(', '))}</p>`
        : '';
      const about = `${screen}, up to ${pixels} pixels${change ? `: ${change}` : ''}`;
      return `<h3>${escape(about)}</h3>${places.join('')}${more}`;
    });
  return (
    shown.join('') +
    (again.length ? `<h3>Only changes already shown</h3>${listOf(again.map(escape))}` : '')
  );
}

/** One row of pictures per screen and device, in the order of the project's list. */
function newOnPage(groups: Group[], gallery: Gallery): string {
  return groups
    .map(({ screen, views }) => {
      const devices = Map.groupBy(views, ({ view }) => view.split(' ')[0]!);
      const rows = [...devices].map(([device, shots]) =>
        gallery.row(
          device,
          shots.flatMap(({ view, pictures }) =>
            pictures.flatMap(({ onPage }) =>
              onPage.map((file) => ({ ...file, label: view, alt: `${screen}, ${view}` })),
            ),
          ),
        ),
      );
      return `<h3>${escape(screen)}</h3>${rows.join('')}`;
    })
    .join('');
}

const bullets = (lines: string[]) => lines.map((line) => `- ${line}\n`).join('');

/** A section with nothing but text. */
const lines = (entries: string[]) => ({
  count: entries.length,
  text: bullets(entries),
  html: listOf(entries.map(escape)),
});

/** Names to give before "and 3 more". */
const MOST_NAMES = 5;

export const shorten = (names: string[]) =>
  names.length > MOST_NAMES
    ? [...names.slice(0, MOST_NAMES), `and ${names.length - MOST_NAMES} more`]
    : names;

/** The first line of an error, without its colours. */
export const firstLine = (message = 'stopped') =>
  message
    .replaceAll(/\u001b\[\d+m/g, '')
    .replace(/^Error: /, '')
    .split('\n')[0]!;

/** Shows an error on the page of a GitHub run. */
export function githubError(title: string, text: string): void {
  if (!process.env['GITHUB_ACTIONS']) return;
  const escaped = (value: string) =>
    value.replaceAll('%', '%25').replaceAll('\r', '%0D').replaceAll('\n', '%0A');
  const property = escaped(title).replaceAll(':', '%3A').replaceAll(',', '%2C');
  console.log(`::error title=${property}::${escaped(text)}`);
}
