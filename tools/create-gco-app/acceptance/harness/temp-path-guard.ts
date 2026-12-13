/**
 * The regression guard for one collision class: a **fixed name under the
 * shared system temp directory**.
 *
 * WHAT THE CLASS IS. `os.tmpdir()` is one directory for every user and every
 * checkout on a host. A path built by joining it to a STRING LITERAL is
 * therefore the same path in every worktree, every runner and every user
 * account on the box — so two runs share it without either one noticing.
 * The shared-scaffolds collision (`cga-acceptance-shared-scaffolds.json`, deleted on entry by a harness
 * that then measured whatever survived) and the capture-animation one (`capture-animation-test`) are
 * both instances. `mkdtemp` is the fix: it appends random characters, so the
 * path a process gets is one no other process can name.
 *
 * WHY A GUARD AND NOT A CODE REVIEW. Both instances entered the tree the same
 * way — a plausible-looking `path.join(tmpdir(), '<name>')` in a diff about
 * something else. Neither was caught by any gate, and the shared-scaffolds one
 * sat in the backlog while it went on destroying runs.
 *
 * WHAT IT FLAGS, AND WHAT IT DELIBERATELY DOES NOT:
 *
 * | Shape                                            | Verdict |
 * |--------------------------------------------------|---------|
 * | `path.join(tmpdir(), 'fixed')`                   | flagged |
 * | `` `${tmpdir()}/fixed` ``                        | flagged |
 * | `tmpdir() + '/fixed'`                            | flagged |
 * | `mkdtemp(path.join(tmpdir(), 'prefix-'))`        | allowed — `mkdtemp` is the fix |
 * | `path.join(tmpdir(), `x-${Date.now()}-${rand}`)` | allowed — carries entropy |
 * | `cwd: tmpdir()`                                  | allowed — names no child |
 *
 * The entropy exemption is deliberately shallow: it asks only whether the name
 * carries a `${…}` substitution, not whether that substitution is *unique*.
 * `${Date.now()}` collides between two processes started in the same
 * millisecond. That is a much smaller target than a fixed name, and tightening
 * it would mean deciding which expressions are "random enough" — a judgement a
 * regex has no business making. `mkdtemp` is the shape to prefer.
 *
 * SCANNING IS TEXTUAL, and the two ways textual scanning goes wrong are both
 * handled: comment bodies are masked before matching (so a docstring that
 * *describes* the bad shape is not a violation), and masking is offset-
 * preserving (so reported line numbers are the real ones). It is not a
 * type-aware analysis; a `tmpdir` shadowed by a local of another name would
 * slip past. The cost of that gap is bounded — this guard runs over a repo
 * whose every real call site it can see, and the no-op proof in the owning test
 * asserts it still *finds* those call sites rather than silently matching zero.
 */

import { createComparator, toLocaleTag } from '@galanov-and-co/i18n';
import { readdir } from 'node:fs/promises';
import path from 'node:path';

/** One flagged call site. */
export interface FixedTempPath {
  /** 1-based line of the `tmpdir()` call. */
  readonly line: number;
  /** The offending expression, whitespace-collapsed, for the failure message. */
  readonly excerpt: string;
  /** Which of the three shapes matched. */
  readonly shape: 'join' | 'template' | 'concat';
}

/** Callees that make the joined name unique, so the site is not a collision. */
const ENTROPY_CALLEES = /mkdtemp/i;

/** Callees that build a path from parts — the `join` shape's outer call. */
const PATH_BUILDER_CALLEE = /(?:^|\.)(?:join|resolve)$/;

const TMPDIR_CALL = /\btmpdir\s*\(\s*\)/g;

/** How far out to walk looking for an `mkdtemp` or a path builder. */
const MAX_ENCLOSING_DEPTH = 4;

/**
 * Replace the BODY of every comment with spaces, leaving string and template
 * literals intact and every other character at its original offset.
 *
 * Offset preservation is what lets the caller turn a match index into a line
 * number without a second pass over the original text — and a guard that
 * reports the wrong line is a guard people stop believing.
 */
export function maskComments(source: string): string {
  return mask(source, false);
}

/**
 * The same masking, plus the BODY of every string, template chunk and regex —
 * leaving only structural punctuation and code.
 *
 * Used for the parenthesis walk, and only for that. Walking `maskComments`
 * output instead lets a `)` inside a string literal — `foo('a)b',
 * path.join(tmpdir(), 'x'))` — count as a real one, which mis-identifies the
 * enclosing call and silently drops the finding. Offsets are preserved, so an
 * index found here indexes the un-blanked text too, and the literals stay
 * readable where the guard actually needs them.
 */
function maskStructure(source: string): string {
  return mask(source, true);
}

function mask(source: string, blankLiterals: boolean): string {
  const out = source.split('');
  let i = 0;
  // Template-literal nesting: each entry is the depth of `{` seen inside the
  // current `${…}`, so a `}` closing an object literal does not end the hole.
  const templateStack: number[] = [];
  let state: 'code' | 'line' | 'block' | 'single' | 'double' | 'template' | 'regex' = 'code';
  // Regex literals are tracked for ONE reason: they routinely contain quotes and
  // backticks — `/^`([^`]*)`$/` is in this very file — and without a regex state
  // those characters flip the masker into a string it never leaves. Everything
  // downstream of the derailment is then mis-masked, silently, and the scan of
  // the rest of the file reports whatever falls out. Observed, not theorised:
  // this module's own docstring was flagged as a violation before the state
  // existed.
  let lastSignificant = '';
  // A `/` opens a regex only where a value may start. After an identifier, a
  // literal, `)` or `]` it is division. This is the standard heuristic and it is
  // exact for the shapes in these repos.
  const REGEX_MAY_FOLLOW = new Set([
    '',
    '(',
    ',',
    '=',
    ':',
    '[',
    '!',
    '&',
    '|',
    '?',
    '{',
    '}',
    ';',
    '+',
    '-',
    '*',
    '%',
    '^',
    '~',
    '<',
    '>',
  ]);
  /** `return /re/` and friends: a keyword also ends where a value may start. */
  const REGEX_MAY_FOLLOW_KEYWORD =
    /\b(?:return|typeof|instanceof|case|yield|await|new|delete|void|in|of|do|else)\s*$/;
  let inCharClass = false;

  const blank = (at: number): void => {
    if (source[at] !== '\n') out[at] = ' ';
  };

  while (i < source.length) {
    const ch = source[i]!;
    const next = source[i + 1];

    if (state === 'line') {
      if (ch === '\n') state = 'code';
      else blank(i);
      i++;
      continue;
    }
    if (state === 'block') {
      if (ch === '*' && next === '/') {
        blank(i);
        blank(i + 1);
        state = 'code';
        i += 2;
        continue;
      }
      blank(i);
      i++;
      continue;
    }
    if (state === 'single' || state === 'double') {
      if (ch === '\\') {
        if (blankLiterals) {
          blank(i);
          blank(i + 1);
        }
        i += 2;
        continue;
      }
      if ((state === 'single' && ch === "'") || (state === 'double' && ch === '"')) {
        state = 'code';
      } else if (blankLiterals) blank(i);
      i++;
      continue;
    }
    if (state === 'template') {
      if (ch === '\\') {
        if (blankLiterals) {
          blank(i);
          blank(i + 1);
        }
        i += 2;
        continue;
      }
      if (ch === '$' && next === '{') {
        templateStack.push(0);
        state = 'code';
        i += 2;
        continue;
      }
      if (ch === '`') state = 'code';
      else if (blankLiterals) blank(i);
      i++;
      continue;
    }
    if (state === 'regex') {
      if (ch === '\\') {
        if (blankLiterals) {
          blank(i);
          blank(i + 1);
        }
        i += 2;
        continue;
      }
      if (ch === '[') inCharClass = true;
      else if (ch === ']') inCharClass = false;
      else if (ch === '/' && !inCharClass) state = 'code';
      else if (blankLiterals) blank(i);
      i++;
      continue;
    }

    // state === 'code'
    if (ch === '/' && next === '/') {
      state = 'line';
      continue;
    }
    if (ch === '/' && next === '*') {
      state = 'block';
      continue;
    }
    if (
      ch === '/' &&
      (REGEX_MAY_FOLLOW.has(lastSignificant) ||
        REGEX_MAY_FOLLOW_KEYWORD.test(source.slice(Math.max(0, i - 12), i)))
    ) {
      state = 'regex';
      inCharClass = false;
      lastSignificant = '/';
      i++;
      continue;
    }
    if (!/\s/.test(ch)) lastSignificant = ch;
    if (ch === "'") state = 'single';
    else if (ch === '"') state = 'double';
    else if (ch === '`') state = 'template';
    else if (templateStack.length > 0 && ch === '{') {
      templateStack[templateStack.length - 1]! += 1;
    } else if (templateStack.length > 0 && ch === '}') {
      const depth = templateStack[templateStack.length - 1]!;
      if (depth === 0) {
        templateStack.pop();
        state = 'template';
      } else {
        templateStack[templateStack.length - 1] = depth - 1;
      }
    }
    i++;
  }
  return out.join('');
}

/** 1-based line number of an offset. */
function lineAt(source: string, index: number): number {
  let line = 1;
  for (let i = 0; i < index && i < source.length; i++) {
    if (source[i] === '\n') line++;
  }
  return line;
}

/** Collapse whitespace so an excerpt spanning several lines reads as one. */
function collapse(text: string): string {
  return text.replace(/\s+/g, ' ').trim();
}

interface EnclosingCall {
  readonly callee: string;
  readonly argsStart: number;
  readonly argsEnd: number;
}

/**
 * The call expression whose argument list contains `index`, or `undefined` at
 * the outermost level. Walks back to the unmatched `(`, then reads the callee
 * (an identifier, optionally dotted) immediately before it.
 */
function enclosingCall(code: string, structure: string, index: number): EnclosingCall | undefined {
  let depth = 0;
  let open = -1;
  for (let i = index - 1; i >= 0; i--) {
    const ch = structure[i];
    if (ch === ')') depth++;
    else if (ch === '(') {
      if (depth === 0) {
        open = i;
        break;
      }
      depth--;
    }
  }
  if (open === -1) return undefined;

  const calleeMatch = /([A-Za-z_$][\w$]*(?:\s*\.\s*[A-Za-z_$][\w$]*)*)\s*$/.exec(
    code.slice(0, open),
  );
  if (!calleeMatch) return undefined;

  // Forward to the matching `)`.
  let close = -1;
  depth = 0;
  for (let i = open + 1; i < structure.length; i++) {
    const ch = structure[i];
    if (ch === '(') depth++;
    else if (ch === ')') {
      if (depth === 0) {
        close = i;
        break;
      }
      depth--;
    }
  }
  if (close === -1) return undefined;

  return {
    callee: calleeMatch[1]!.replace(/\s+/g, ''),
    argsStart: open + 1,
    argsEnd: close,
  };
}

/** Split an argument list at top-level commas. */
function splitArgs(args: string): string[] {
  const parts: string[] = [];
  let depth = 0;
  let start = 0;
  let quote: string | undefined;
  for (let i = 0; i < args.length; i++) {
    const ch = args[i]!;
    if (quote) {
      if (ch === '\\') i++;
      else if (ch === quote) quote = undefined;
      continue;
    }
    if (ch === "'" || ch === '"' || ch === '`') quote = ch;
    else if (ch === '(' || ch === '[' || ch === '{') depth++;
    else if (ch === ')' || ch === ']' || ch === '}') depth--;
    else if (ch === ',' && depth === 0) {
      parts.push(args.slice(start, i));
      start = i + 1;
    }
  }
  parts.push(args.slice(start));
  return parts;
}

/**
 * True when an argument is a fixed name — a quoted string, or a template with
 * no substitution — carrying at least one character that is not a path
 * separator. `path.join(tmpdir(), '/')` names no child and is not a collision.
 */
function isFixedName(arg: string): boolean {
  const text = arg.trim();
  const quoted = /^'([^']*)'$/.exec(text) ?? /^"([^"]*)"$/.exec(text);
  if (quoted) return quoted[1]!.replace(/[/\\.]/g, '') !== '';
  const template = /^`([^`]*)`$/.exec(text);
  if (template && !template[1]!.includes('${')) {
    return template[1]!.replace(/[/\\.]/g, '') !== '';
  }
  return false;
}

/**
 * Flag every `tmpdir()` joined to a fixed name in one file's source.
 *
 * Pure — the caller supplies the text and owns the file walking, so the guard
 * is exercisable against inlined pre-fix fixtures with no I/O at all.
 */
export function findFixedTempPaths(source: string): FixedTempPath[] {
  const code = maskComments(source);
  const structure = maskStructure(source);
  const findings: FixedTempPath[] = [];

  TMPDIR_CALL.lastIndex = 0;
  for (const match of code.matchAll(TMPDIR_CALL)) {
    const at = match.index;

    // Walk out through the enclosing calls once, collecting what we need from
    // the same pass: whether anything on the way out makes the name unique,
    // and the nearest call that builds a path.
    let hasEntropyCallee = false;
    let builder: EnclosingCall | undefined;
    let cursor = at;
    for (let depth = 0; depth < MAX_ENCLOSING_DEPTH; depth++) {
      const call = enclosingCall(code, structure, cursor);
      if (!call) break;
      if (ENTROPY_CALLEES.test(call.callee)) {
        hasEntropyCallee = true;
        break;
      }
      if (!builder && PATH_BUILDER_CALLEE.test(call.callee)) builder = call;
      cursor = call.argsStart - 1;
    }
    if (hasEntropyCallee) continue;

    if (builder) {
      const args = splitArgs(code.slice(builder.argsStart, builder.argsEnd));
      if (args.some((arg) => isFixedName(arg))) {
        findings.push({
          line: lineAt(source, at),
          excerpt: collapse(source.slice(builder.argsStart - 1, builder.argsEnd + 1)),
          shape: 'join',
        });
        continue;
      }
    }

    // `` `${tmpdir()}/fixed` `` — the hole is inside a template literal, and the
    // literal text around it names a child.
    const template = enclosingTemplate(code, at, at + match[0].length);
    if (template && isFixedName(`\`${template.literalText}\``)) {
      findings.push({
        line: lineAt(source, at),
        excerpt: collapse(source.slice(template.start, template.end + 1)),
        shape: 'template',
      });
      continue;
    }

    // `tmpdir() + '/fixed'` / `'/fixed' + tmpdir()`.
    const after = code.slice(match.index + match[0].length);
    const before = code.slice(0, match.index);
    const concatAfter = /^\s*\+\s*('[^']*'|"[^"]*"|`[^`$]*`)/.exec(after);
    const concatBefore = /('[^']*'|"[^"]*"|`[^`$]*`)\s*\+\s*$/.exec(before);
    const concatArg = concatAfter?.[1] ?? concatBefore?.[1];
    if (concatArg && isFixedName(concatArg)) {
      findings.push({
        line: lineAt(source, at),
        excerpt: collapse(`${match[0]} + ${concatArg}`),
        shape: 'concat',
      });
    }
  }
  return findings;
}

interface EnclosingTemplate {
  readonly start: number;
  readonly end: number;
  /** The template's literal text with every `${…}` hole removed. */
  readonly literalText: string;
}

/**
 * Extensions worth scanning: everything that can hold a JS/TS expression,
 * `.eta` included — a template that emits `path.join(tmpdir(), 'x')` ships the
 * collision into every scaffolded project, which is worse than carrying it
 * here.
 */
const SCANNED_EXTENSIONS = new Set([
  '.ts',
  '.tsx',
  '.mts',
  '.cts',
  '.js',
  '.jsx',
  '.mjs',
  '.cjs',
  '.eta',
]);

/**
 * Directories holding no authored source. Build output is the one that matters:
 * `dist/` carries a COMPILED copy of every `src/` call site, so scanning it
 * would double-report a violation and — worse — report one that a clean
 * checkout does not contain.
 *
 * Every entry is gitignored, which is the property that matters: CI scans a
 * fresh checkout, so anything gitignored is present locally and absent there. A
 * gitignored directory left out of this set gives the developer who generated it
 * a different scan set from CI's — a local-only red, or a local-only green, and
 * either way a divergence between two runs of the same gate.
 */
const SKIPPED_DIRS = new Set([
  '.astro',
  '.cache',
  '.git',
  '.next',
  '.pnpm-store',
  '.scaffolded-dev-app',
  '.turbo',
  '.visual-validation',
  '.wrangler',
  'build',
  'coverage',
  'dist',
  'node_modules',
  'out',
  'playwright-report',
  'test-results',
]);

/**
 * Orders directory entries, and therefore the order violations are reported in.
 *
 * `portfolio/rules/i18n.md` §4 prohibits a bare `localeCompare`: it resolves against the runtime's locale, so two
 * hosts walk the tree in two orders and a failure message is not reproducible between them. Nothing here is
 * user-facing; what matters is that the locale is stated, as gco-iam's mirror (`utils/temp-path-guard.ts`) does.
 */
const compareEntryNames = createComparator(toLocaleTag('en'));

/** Every scannable source file under `root`, absolute, in a stable order. */
export async function collectSourceFiles(root: string): Promise<string[]> {
  const found: string[] = [];
  const walk = async (dir: string): Promise<void> => {
    const entries = await readdir(dir, { withFileTypes: true });
    for (const entry of entries.sort((a, b) => compareEntryNames(a.name, b.name))) {
      const abs = path.join(dir, entry.name);
      if (entry.isDirectory()) {
        if (SKIPPED_DIRS.has(entry.name)) continue;
        await walk(abs);
      } else if (entry.isFile() && SCANNED_EXTENSIONS.has(path.extname(entry.name))) {
        found.push(abs);
      }
    }
  };
  await walk(root);
  return found;
}

/**
 * The template literal whose `${…}` hole is exactly this `tmpdir()` call.
 *
 * Deliberately narrow: the hole must contain the call and NOTHING else (`os.`
 * qualification aside). The permissive version — "find the nearest preceding
 * `${`" — reports a template for a `tmpdir()` that merely happens to sit
 * somewhere after one in the file, and a guard whose false positives redden CI
 * on innocent code gets switched off. Recall costs nothing here: this shape has
 * no instance in either repo, and the owning test proves the branch fires
 * against an inlined fixture rather than against production code.
 */
function enclosingTemplate(
  code: string,
  callStart: number,
  callEnd: number,
): EnclosingTemplate | undefined {
  const openHole = /\$\{\s*(?:os\s*\.\s*)?$/.exec(
    code.slice(Math.max(0, callStart - 16), callStart),
  );
  if (!openHole) return undefined;
  if (!/^\s*\}/.test(code.slice(callEnd))) return undefined;

  const start = code.lastIndexOf('`', callStart);
  if (start === -1) return undefined;
  const end = code.indexOf('`', callEnd);
  if (end === -1) return undefined;
  const body = code.slice(start + 1, end);
  return { start, end, literalText: body.replace(/\$\{[^}]*\}/g, '') };
}

/**
 * How many `tmpdir()` call sites the scanner SEES in this source, comments
 * excluded. The no-op proof: a masking bug, a renamed import or a scan that
 * walked the wrong directory all show up as this count collapsing, which a
 * findings-are-empty assertion alone reads as success.
 */
export function countTempdirCalls(source: string): number {
  return [...maskComments(source).matchAll(TMPDIR_CALL)].length;
}
