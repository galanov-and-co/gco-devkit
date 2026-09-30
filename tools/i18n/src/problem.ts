/**
 * One problem the tool reports, and the report that lists them all at once (design §4.4): each with its file, key
 * or language, what is wrong and the fix.
 */
export interface Problem {
  /** Product-relative path. */
  readonly file: string;
  readonly key?: string;
  readonly language?: string;
  readonly problem: string;
  readonly fix: string;
}

const plural = (n: number): string => `${n} problem${n === 1 ? '' : 's'}`;

/**
 * The report: a header, then one block per problem. `header` says what happened, e.g. "nothing was changed".
 */
export function formatReport(problems: readonly Problem[], header: string): string {
  const blocks = problems.map((p) => {
    const where = [p.file, p.key].filter((part) => part !== undefined).join('  ');
    return `  ${where}\n    ${p.problem}\n    fix: ${p.fix}`;
  });
  return [`i18n: ${plural(problems.length)}, ${header}`, ...blocks].join('\n\n') + '\n';
}
