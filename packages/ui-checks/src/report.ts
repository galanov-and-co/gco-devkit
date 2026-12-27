import type { Reporter, TestCase, TestError, TestResult } from '@playwright/test/reporter';
import { mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

import type { Change } from './changes.ts';
import { OUTPUT } from './settings.ts';

/** Annotations carry everything the report needs, so it also works on the joined results of several machines. */
export const COMPARED = 'ui-checks: compared';
export const RESULT = 'ui-checks: result';
export const DECLARATIONS = 'ui-checks: declarations';

export interface Compared {
  screen: string;
  /** Device and language or theme, such as `phone en-XA`. */
  view: string;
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

interface Row extends Compared, Result {
  pictures: { image: Buffer; key: string }[];
}

type Annotations = TestResult['annotations'];
const read = <T>(annotations: Annotations, type: string): T | undefined => {
  const description = annotations.find((annotation) => annotation.type === type)?.description;
  return description ? (JSON.parse(description) as T) : undefined;
};

/** Writes `.visual/report/summary.md` with its pictures: biggest difference first, each different picture once. */
export default class ComparisonReport implements Reporter {
  private rows: Row[] = [];
  private failures: string[] = [];
  private declarations: Change[] = [];
  private folder = join(OUTPUT, 'report');

  onTestEnd(test: TestCase, { annotations, attachments, error }: TestResult): void {
    this.declarations.push(...(read<Change[]>(annotations, DECLARATIONS) ?? []));
    const compared = read<Compared>(annotations, COMPARED);
    if (!compared) return;
    const result = read<Result>(annotations, RESULT);
    if (!result) return void this.failures.push(`- ${test.title}: ${plain(error?.message)}\n`);
    const pictures = attachments
      .filter(({ contentType }) => contentType === 'image/png')
      .map(({ body, path }, i) => ({
        image: body ?? readFileSync(path!),
        key: result.places?.[i] ?? test.title,
      }));
    this.rows.push({ ...compared, ...result, pictures });
  }

  /** What belongs to no test, such as a server that doesn't start. Without it, a part that compared nothing would go unnoticed. */
  onError({ message, value }: TestError): void {
    // The page check has no part in this report. Without a server, only the command tells which check it is.
    const names = (file: string) =>
      process.argv.slice(2).some((argument) => argument.includes(file));
    if (names('page-check') && !names('compare')) return;
    this.failures.push(`- ${plain(message ?? value)}\n`);
  }

  onEnd(): void {
    // The page check has no part in this report.
    if (!this.rows.length && !this.failures.length) return;
    rmSync(this.folder, { recursive: true, force: true });
    mkdirSync(this.folder, { recursive: true });
    const of = (kind: Result['kind']) => this.rows.filter((row) => row.kind === kind);
    const used = new Set(of('declared').map(({ file, change }) => `${file}: ${change}`));
    const unused = this.declarations
      .map(({ file, change }) => `${file}: ${change}`)
      .filter((entry) => !used.has(entry));
    const sections: [title: string, count: number, text: string][] = [
      ['Not compared', this.failures.length, this.failures.join('')],
      ['Changed, not declared', of('undeclared').length, this.list(of('undeclared'))],
      ['Changed as declared: look at each', of('declared').length, this.list(of('declared'))],
      ['New: look at each', of('new').length, this.list(of('new'))],
      [
        'Removed',
        of('removed').length,
        bullets(of('removed').map(({ screen, view }) => `${screen} ${view}`.trim())),
      ],
      ['Declared, but nothing changed', unused.length, bullets(unused)],
    ];
    const found = sections.filter(([, count]) => count > 0);
    const same = of('same').length;
    const text = found
      .map(([title, count, list]) => `\n## ${title} (${count})\n\n${list}`)
      .join('');
    writeFileSync(
      join(this.folder, 'summary.md'),
      `# Visual changes\n\nThe same: ${same}\n${text}`,
    );
    console.log(
      [`The same: ${same}`, ...found.map(([title, count]) => `${title}: ${count}`)].join(', '),
    );
    console.log(`Report: ${join(this.folder, 'summary.md')}`);
  }

  /** Each screen with the changed places of each view. A place an earlier one already shows, such as in the header, isn't repeated. */
  private list(rows: Row[]): string {
    const seen = new Set<string>();
    const again: string[] = [];
    let text = '';
    const biggestFirst = rows.toSorted((a, b) => (b.pixels ?? 0) - (a.pixels ?? 0));
    for (const [screen, views] of Map.groupBy(biggestFirst, (row) => row.screen)) {
      const lines = views.flatMap(({ view, pictures }) => {
        const files = pictures
          .filter(({ key }) => !seen.has(key) && seen.add(key))
          .map(({ image }, i) => this.save(`${screen} ${view}${i ? ` ${i + 1}` : ''}`, image));
        return files.length ? `  - ${view}: ${files.join(', ')}\n` : [];
      });
      const { pixels, change } = views[0]!;
      if (lines.length)
        text += `- ${screen}${pixels ? `, up to ${pixels} pixels` : ''}${change ? `, "${change}"` : ''}\n${lines.join('')}`;
      else again.push(screen);
    }
    return text + (again.length ? `- only changes already listed: ${again.join(', ')}\n` : '');
  }

  private save(name: string, image: Buffer): string {
    const file = `${name.replaceAll(/[^\w-]+/g, '-')}.png`;
    writeFileSync(join(this.folder, file), image);
    return file;
  }
}

const bullets = (lines: string[]) => lines.map((line) => `- ${line}\n`).join('');

/** The first line of an error, without its colours. */
const plain = (message = 'stopped') =>
  message
    .replaceAll(/\u001b\[\d+m/g, '')
    .replace(/^Error: /, '')
    .split('\n')[0]!;
