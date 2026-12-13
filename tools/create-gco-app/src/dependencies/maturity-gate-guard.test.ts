/**
 * The emitted maturity-gate guard's three-way exit contract.
 *
 * `templates/root/scripts/check-maturity-gate.mjs` is the gate a scaffolded
 * project runs as `deps:maturity-gate:check`: it grades `pnpm-workspace.yaml`'s
 * `minimumReleaseAge` and the first-party entry permitted in
 * `minimumReleaseAgeExclude` (`mobile/security.md` §5), plus any dated security
 * exemption its `TEMPORARY` list admits until the instant it clears the window
 * (`tech-stack.md` §4).
 *
 * WHY THIS TEST DOES NOT SHIP WITH THE GUARD IT GRADES, WHICH IS THE ONE
 * NON-OBVIOUS THING HERE. The mobile template's gate tests DO ship — a generated
 * project installs jest-expo and runs them as `test:unit`, so
 * `tests/expo-singletons.unit.test.ts` grades that project's own tree, which is
 * the whole point of emitting it. The generated ROOT has no such runner: it
 * carries `vitest` as a devDependency (the e2e and openapi workspaces use it)
 * but declares no root `test` script and no root vitest config, and
 * `templates/root/**` is copied into a project wholesale apart from the handful
 * of files `create.ts` assembles dynamically. A test placed beside the guard
 * would therefore be emitted into every project and executed by none of them.
 * So it lives here, in devkit's own `scaffolder` project — the same placement,
 * and for a sibling reason, as `catalog-expo-reader.test.ts`.
 *
 * WHY A SUBPROCESS AND NOT AN IMPORT. The guard is a script: its whole body runs
 * at module load and it reports through `process.exit`, which is the point —
 * `security-scanning.md` §1 requires "ran and found nothing" and "could not run"
 * to be distinguishable, and only an exit code carries that distinction out of
 * the process. Importing it to unit-test `stripInlineComment` would grade a copy
 * of the function rather than the gate. Spawning it against a fixture workspace
 * grades the shipped artefact whole, and needs nothing the guard does not
 * already have: it is dependency-free by design.
 *
 * The guard resolves its workspace as `<script dir>/../pnpm-workspace.yaml`, so
 * each case gets a temp directory laid out the way a scaffolded project is.
 *
 * WHAT THE STRAY-QUOTE ROW IS FOR. The bare branch of `stripInlineComment` used
 * to accept a value that ENDS on a quote, and the exclude-list caller then
 * stripped that quote and matched the permitted entry — so
 * `- @galanov-and-co/*'` exited 0 printing `✓ maturity gate armed`, having read
 * a line no workspace ever held. That is precisely the shape the emitted catalog
 * reader refuses (`catalog-expo-reader.test.ts`, "stray trailing quote on a bare
 * value"), whose comment claims this guard takes the same fail-closed reading.
 * That row is what makes the claim true rather than aspirational.
 */
import { execFile } from 'node:child_process';
import { mkdtemp, mkdir, readFile, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { promisify } from 'node:util';
import { describe, expect, it } from 'vitest';
import { parse as parseYaml } from 'yaml';
import { renderTemplate } from '../engine/template.js';
import { fixtureContext } from '../engine/template-fixture.js';

const execFileAsync = promisify(execFile);

const PACKAGE_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const GUARD = path.join(PACKAGE_ROOT, 'templates', 'root', 'scripts', 'check-maturity-gate.mjs');
const WORKSPACE_TEMPLATE = path.join(PACKAGE_ROOT, 'templates', 'root', 'pnpm-workspace.yaml.eta');
/** gco-devkit's own guard, whose dated list CI fails on once an entry matures. */
const DEVKIT_GUARD = path.resolve(PACKAGE_ROOT, '../../check-maturity-gate.mjs');

/** The smallest workspace the guard grades: the two keys it reads, nothing else. */
const ARMED = [
  'minimumReleaseAge: 10080',
  'minimumReleaseAgeExclude:',
  "  - '@galanov-and-co/*'",
  '',
].join('\n');

interface GateRun {
  exitCode: number;
  stdout: string;
  stderr: string;
}

/**
 * The shipped dated-exemption list, declaration to closing `];` (one line when empty): what a case replaces with
 * its own.
 */
const SHIPPED_TEMPORARY = /^const TEMPORARY = \[(?:\];|[\s\S]*?^\];)$/m;

/** The guard's one clock read: the line a test pins to put `now` exactly on an instant. */
const CLOCK = 'const now = Date.now();';

/** Replace `line` in the guard, failing loudly if the shipped guard no longer carries it. */
function patch(guard: string, line: string | RegExp, replacement: string): string {
  const found = typeof line === 'string' ? guard.includes(line) : line.test(guard);
  if (!found) throw new Error(`${GUARD} no longer ships \`${String(line)}\``);
  return guard.replace(line, replacement);
}

/**
 * Lay out `<tmp>/scripts/check-maturity-gate.mjs` + `<tmp>/pnpm-workspace.yaml` and run it. `temporary`, when given,
 * replaces the shipped list's initialiser, so a case grades its own list apart from the shipped one; `now`, when
 * given, pins the guard's clock to that epoch-millisecond value.
 */
async function runGate(workspace: string, temporary?: string, now?: number): Promise<GateRun> {
  const root = await mkdtemp(path.join(tmpdir(), 'cga-maturity-'));
  await mkdir(path.join(root, 'scripts'));
  let guard = await readFile(GUARD, 'utf-8');
  if (temporary !== undefined)
    guard = patch(guard, SHIPPED_TEMPORARY, `const TEMPORARY = ${temporary};`);
  if (now !== undefined) guard = patch(guard, CLOCK, `const now = ${now};`);
  await writeFile(path.join(root, 'scripts', 'check-maturity-gate.mjs'), guard, 'utf-8');
  await writeFile(path.join(root, 'pnpm-workspace.yaml'), workspace, 'utf-8');
  try {
    const { stdout, stderr } = await execFileAsync(
      process.execPath,
      [path.join(root, 'scripts', 'check-maturity-gate.mjs')],
      { timeout: 30_000 },
    );
    return { exitCode: 0, stdout, stderr };
  } catch (error) {
    const e = error as { code?: number; stdout?: string; stderr?: string };
    return { exitCode: e.code ?? -1, stdout: e.stdout ?? '', stderr: e.stderr ?? '' };
  }
}

/** One `['<entry>', Date.parse('<instant>')],` row of the shipped guard's `TEMPORARY` list. */
const SHIPPED_ROW = /^[ \t]+\['([^']+)', Date\.parse\('([^']+)'\)\],?[ \t]*$/;

/**
 * Read every row of the guard's `TEMPORARY` list, failing on any line inside its brackets that is neither blank, a
 * `//` comment nor a row `SHIPPED_ROW` reads, so a row written in another shape (double quotes, an epoch number)
 * fails here rather than reading as no rows at all.
 */
function readShippedRows(guard: string): (readonly [string, number])[] {
  const list = SHIPPED_TEMPORARY.exec(guard)?.[0];
  if (list === undefined)
    throw new Error(`${GUARD} no longer ships \`${String(SHIPPED_TEMPORARY)}\``);
  return list
    .split('\n')
    .slice(1, -1)
    .filter((line) => line.trim() !== '' && !line.trimStart().startsWith('//'))
    .map((line) => {
      const row = SHIPPED_ROW.exec(line);
      if (!row) throw new Error(`unreadable TEMPORARY row: ${line}`);
      return [row[1] ?? '', Date.parse(row[2] ?? '')] as const;
    });
}

describe('the shipped dated-exemption list', () => {
  // While the list is empty, a fresh scaffold exempts the first-party scope alone. A dated exemption added
  // later changes the first two cases with it.
  async function renderedWorkspace(): Promise<string> {
    return renderTemplate(WORKSPACE_TEMPLATE, fixtureContext);
  }

  it('the rendered workspace exempts the first-party scope alone', async () => {
    const ws = parseYaml(await renderedWorkspace()) as { minimumReleaseAgeExclude?: string[] };
    expect(ws.minimumReleaseAgeExclude).toEqual(['@galanov-and-co/*']);
  });

  it('the shipped guard admits the rendered workspace', async () => {
    const run = await runGate(await renderedWorkspace());
    expect(run.exitCode, run.stderr).toBe(0);
    expect(run.stdout).toContain('carries 1 permitted entry: @galanov-and-co/*');
  });

  it("equals gco-devkit's own shared guard list, entry for entry and instant for instant", async () => {
    // devkit's CI runs its own guard, which fails once an entry matures, so its removal there
    // turns this row red until the template's copy goes in the same change. Exemptions for devkit's
    // own packages are not in the shared list: no scaffold installs those packages.
    const shipped = readShippedRows(await readFile(GUARD, 'utf-8'));
    const { sharedExceptions } = (await import(pathToFileURL(DEVKIT_GUARD).href)) as {
      sharedExceptions: Map<string, number>;
    };
    expect(shipped).toEqual([...sharedExceptions]);
  });

  it('reads a well-formed row and refuses one in any other shape', () => {
    const list = (row: string): string =>
      `const TEMPORARY = [\n  // GHSA-xxxx-xxxx-xxxx\n${row}\n];\n`;
    expect(readShippedRows(list("  ['pkg@1.2.3', Date.parse('2026-01-31T00:00:00Z')],"))).toEqual([
      ['pkg@1.2.3', Date.parse('2026-01-31T00:00:00Z')],
    ]);
    expect(() =>
      readShippedRows(list('  ["pkg@1.2.3", Date.parse("2026-01-31T00:00:00Z")],')),
    ).toThrow(/unreadable TEMPORARY row/);
    expect(() => readShippedRows(list("  ['pkg@1.2.3', 1769817600000],"))).toThrow(
      /unreadable TEMPORARY row/,
    );
    expect(readShippedRows('const TEMPORARY = [];\n')).toEqual([]);
  });
});

describe('the emitted maturity-gate guard grades what it claims to', () => {
  it('exits 0 on the shipped policy, naming what it read', async () => {
    const run = await runGate(ARMED);
    expect(run.exitCode, run.stderr).toBe(0);
    // §1 positive evidence: exit 0 alone cannot tell "graded one entry" from
    // "found no entries and said nothing".
    expect(run.stdout).toContain('maturity gate armed at 10080 min');
    expect(run.stdout).toContain('carries 1 permitted entry: @galanov-and-co/*');
  });

  it('exits 1 — a FINDING — on an exemption beyond the first-party scope', async () => {
    const run = await runGate(
      ARMED.replace("  - '@galanov-and-co/*'\n", "  - '@galanov-and-co/*'\n  - '@expo/*'\n"),
    );
    expect(run.exitCode).toBe(1);
    expect(run.stderr).toContain('@expo/*');
  });

  describe('dated security exemptions (tech-stack.md §4)', () => {
    const WITH_DATED = ARMED.replace(
      "  - '@galanov-and-co/*'\n",
      "  - '@galanov-and-co/*'\n  - 'cross-spawn@7.1.2'\n",
    );
    const FUTURE = "[['cross-spawn@7.1.2', Date.parse('2999-01-01T00:00:00Z')]]";
    const PAST = "[['cross-spawn@7.1.2', Date.parse('2000-01-01T00:00:00Z')]]";

    it('admits a listed entry before its instant', async () => {
      const run = await runGate(WITH_DATED, FUTURE);
      expect(run.exitCode, run.stderr).toBe(0);
      expect(run.stdout).toContain(
        'carries 2 permitted entries: @galanov-and-co/*, cross-spawn@7.1.2',
      );
    });

    it('exits 1 at or after its instant, telling the reader to delete it from both files', async () => {
      const run = await runGate(WITH_DATED, PAST);
      expect(run.exitCode, run.stdout).toBe(1);
      expect(run.stderr).toContain('past its removal instant');
      expect(run.stderr).toContain('delete it here and in pnpm-workspace.yaml');
      expect(run.stderr).toContain('cross-spawn@7.1.2 (cleared 2000-01-01T00:00:00.000Z)');
    });

    it('exits 1 at exactly its instant, and admits it one millisecond before', async () => {
      // The boundary belongs to expiry: admission is `now < instant`, never `now <= instant`.
      const instant = Date.parse('2026-06-01T00:00:00Z');
      const listed = `[['cross-spawn@7.1.2', ${instant}]]`;
      const at = await runGate(WITH_DATED, listed, instant);
      expect(at.exitCode, at.stdout).toBe(1);
      expect(at.stderr).toContain('cross-spawn@7.1.2 (cleared 2026-06-01T00:00:00.000Z)');
      const before = await runGate(WITH_DATED, listed, instant - 1);
      expect(before.exitCode, before.stderr).toBe(0);
    });

    it.each([
      ['a mistyped date', "Date.parse('2999-13-45')"],
      ['a missing date', 'undefined'],
      ['a plain string', "'2999-01-01T00:00:00Z'"],
    ])(
      'exits 2 — DID NOT RUN — on %s rather than admitting or expiring',
      async (_label, instant) => {
        const run = await runGate(WITH_DATED, `[['cross-spawn@7.1.2', ${instant}]]`);
        expect(run.exitCode, run.stdout).toBe(2);
        expect(run.stderr).toContain('unparseable removal instant for: cross-spawn@7.1.2');
      },
    );

    it('still exits 1 on an unlisted third-party entry while another is listed', async () => {
      const run = await runGate(
        WITH_DATED.replace(
          "  - 'cross-spawn@7.1.2'\n",
          "  - 'cross-spawn@7.1.2'\n  - 'left-pad@1.3.0'\n",
        ),
        FUTURE,
      );
      expect(run.exitCode, run.stdout).toBe(1);
      expect(run.stderr).toContain('carries 1 entry beyond the first-party scope');
      expect(run.stderr).toContain('    - left-pad@1.3.0');
      expect(run.stderr).not.toContain('    - cross-spawn@7.1.2');
    });

    it('exits 1 on the same entry when the list is empty', async () => {
      const run = await runGate(WITH_DATED, '[]');
      expect(run.exitCode, run.stdout).toBe(1);
      expect(run.stderr).toContain('    - cross-spawn@7.1.2');
    });
  });

  it('exits 1 on a cooldown below the portfolio floor', async () => {
    const run = await runGate(ARMED.replace('10080', '4320'));
    expect(run.exitCode).toBe(1);
    expect(run.stderr).toContain('the floor is 10080 min');
  });

  it('exits 2 — DID NOT RUN — on a bare entry carrying a stray quote', async () => {
    const run = await runGate(ARMED.replace("  - '@galanov-and-co/*'", "  - @galanov-and-co/*'"));
    expect(run.exitCode, `stdout: ${run.stdout}`).toBe(2);
    expect(run.stderr).toContain('unreadable entry in minimumReleaseAgeExclude');
  });

  it('exits 2 on an unterminated quote', async () => {
    const run = await runGate(ARMED.replace("  - '@galanov-and-co/*'", "  - '@galanov-and-co/*"));
    expect(run.exitCode, `stdout: ${run.stdout}`).toBe(2);
    expect(run.stderr).toContain('unreadable entry in minimumReleaseAgeExclude');
  });

  it('reads a well-formed trailing comment rather than reporting it as a violation', async () => {
    // The other direction, and the reason `stripInlineComment` exists at all: an
    // un-stripped comment rides into the value and a correct file is reported as
    // a security violation.
    const run = await runGate(
      ARMED.replace("  - '@galanov-and-co/*'", "  - '@galanov-and-co/*'  # first-party"),
    );
    expect(run.exitCode, run.stderr).toBe(0);
    expect(run.stdout).toContain('carries 1 permitted entry: @galanov-and-co/*');
  });

  it('exits 2 when the exclude block continues past a column-0 comment', async () => {
    const run = await runGate(`${ARMED}# banner at column 0\n  - '@galanov-and-co/*'\n`);
    expect(run.exitCode, `stdout: ${run.stdout}`).toBe(2);
    expect(run.stderr).toContain('continues after a comment at column 0');
  });

  it('grades a CRLF workspace instead of refusing to read it', async () => {
    // A Windows checkout is not a malformed file. `.` does not match a carriage
    // return in JavaScript and every line pattern in the guard anchors on
    // `[ \t]*$`, so before normalisation this exact policy — byte-identical to
    // the shipped one apart from its line endings — exited 2, DID NOT RUN, on the
    // first exemption line. Fail-closed is right for an ambiguity; `\r` carries no
    // YAML meaning, so this was refusing a spelling, and a gate that cannot run on
    // a whole class of checkouts is one nobody will keep armed.
    const run = await runGate(ARMED.replace(/\n/g, '\r\n'));
    expect(run.exitCode, run.stderr).toBe(0);
    expect(run.stdout).toContain('maturity gate armed at 10080 min');
    expect(run.stdout).toContain('carries 1 permitted entry: @galanov-and-co/*');
  });

  it('exits 2 on a duplicated minimumReleaseAgeExclude rather than grading the first block', async () => {
    // THE UNGUARDED KEY WAS THE ONE CARRYING THE WAIVER. `minimumReleaseAge` has
    // had a duplicate guard from the start; this key did not, and a single `.exec`
    // finds the first block and grades it — so a second block listing anything at
    // all reported GREEN.
    //
    // Stated precisely, because the overstated version is wrong: pnpm REFUSES a
    // duplicate-key workspace outright, so the re-added `@expo/*` could never
    // actually have taken effect. This was never a live exemption. It was a gate
    // reporting PASS on a file it had not graded and could not grade — a
    // `security-scanning.md` §1 violation (0/1/2 must distinguish "ran and found
    // nothing" from "could not run"), which is reason enough.
    const run = await runGate(
      [
        'minimumReleaseAge: 10080',
        'minimumReleaseAgeExclude:',
        "  - '@galanov-and-co/*'",
        'minimumReleaseAgeExclude:',
        "  - '@expo/*'",
        '',
      ].join('\n'),
    );
    expect(run.exitCode, run.stdout).toBe(2);
    expect(run.stderr).toContain('2 top-level `minimumReleaseAgeExclude` keys');
  });

  it('says pnpm cannot load a duplicated key, not that YAML takes the last', async () => {
    // The message is the fix instruction, so its premise has to be true — and it
    // has now been wrong twice, in opposite directions, which is why this is
    // asserted rather than commented. Measured: `pnpm install` (11.15.1) on a
    // duplicate-key workspace exits 1 with `[ERROR] duplicated mapping key (8:1)`
    // and a caret snippet. That is pnpm's own YAML loader, NOT the `yaml` package
    // the scaffolder depends on — `yaml@2.8.4` rejects the same file with a
    // different message ("Map keys must be unique"), so quoting it here was the
    // second error: right conclusion, wrong speaker. What matters to a reader is
    // that the file does not load, so neither copy is honoured.
    const run = await runGate(
      [
        'minimumReleaseAge: 10080',
        'minimumReleaseAge: 1',
        'minimumReleaseAgeExclude:',
        "  - '@galanov-and-co/*'",
        '',
      ].join('\n'),
    );
    expect(run.exitCode, run.stdout).toBe(2);
    expect(run.stderr).toContain('pnpm cannot load this file');
    expect(run.stderr).not.toContain('YAML takes the last');
    // The guard must not re-acquire a claim about WHICH parser: the scaffolder's
    // `yaml` is not what pnpm loads this file with.
    expect(run.stderr).not.toContain('yaml@');
  });

  it('exits 2 on a duplicate key written INLINE, not just the block spelling', async () => {
    // The guard counted `/^minimumReleaseAgeExclude:[ \t]*$/gm`, which requires an
    // empty value after the colon — so a second key spelled as a flow sequence was
    // not counted at all and the file exited 0. A guard that holds for one
    // spelling of a key is not a guard on the key, and this one's own message
    // claims to refuse the whole file.
    const run = await runGate(
      [
        'minimumReleaseAge: 10080',
        'minimumReleaseAgeExclude:',
        "  - '@galanov-and-co/*'",
        "minimumReleaseAgeExclude: ['@expo/*', 'expo']",
        '',
      ].join('\n'),
    );
    expect(run.exitCode, run.stdout).toBe(2);
    expect(run.stderr).toContain('2 top-level `minimumReleaseAgeExclude` keys');
    // The values are echoed so the reader can see WHICH spellings collided.
    expect(run.stderr).toContain("['@expo/*', 'expo']");
  });

  it('exits 2 rather than reporting an empty list for a flow-sequence exclude', async () => {
    // The block reader finds no indented `- ` lines under a flow sequence, so
    // before the value check it would have parsed ZERO entries — and "zero
    // entries" is a different report from "could not read this shape". One of
    // those says the file lists no exemptions; the file plainly lists one.
    const run = await runGate(
      ['minimumReleaseAge: 10080', "minimumReleaseAgeExclude: ['@galanov-and-co/*']", ''].join(
        '\n',
      ),
    );
    expect(run.exitCode, run.stdout).toBe(2);
    expect(run.stderr).toContain('carries an inline value');
    expect(run.stderr).not.toContain('parsed to zero entries');
  });

  it('still reads the block form when the key carries a trailing comment', async () => {
    // The general key pattern has to keep accepting what the block spelling
    // legitimately allows, or item 1's fix trades one false could-not-run for
    // another.
    const run = await runGate(
      [
        'minimumReleaseAge: 10080',
        'minimumReleaseAgeExclude: # the one permitted scope',
        "  - '@galanov-and-co/*'",
        '',
      ].join('\n'),
    );
    expect(run.exitCode, run.stderr).toBe(0);
    expect(run.stdout).toContain('carries 1 permitted entry: @galanov-and-co/*');
  });
});
