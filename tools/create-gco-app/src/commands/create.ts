import * as p from '@clack/prompts';
import path from 'node:path';
import type { Command } from 'commander';
import {
  createProject,
  GIT_HOOKS_PENDING_NOTICE,
  OPENAPI_CODEGEN_PENDING_NOTICE,
  RELEASE_DEPS_PENDING_NOTICE,
} from '../create.js';
import { formatUnboundNotice } from '../add.js';
import { areaProblem } from '../engine/api-prefix.js';
import { DEFAULT_I18N } from '../manifest/read.js';
import type { I18nBlock } from '../manifest/read.js';
import { parseTokenSecretFlag, type TokenSecretSpec } from '../manifest/token-secret.js';
import { reportFor } from '../scaffold/apply-issue-schema.js';
import { outsideAnyRepository, shellLine } from '../scaffold/outside-any-repository.js';

export function registerCreate(program: Command): void {
  program
    .command('create [project-name]')
    .description('Scaffold a new gco project')
    .option('--org <org>', 'GitHub org (e.g. galanov-and-co)')
    .option('--domain <domain>', 'Root domain (e.g. my-product.dev)')
    .option('--website <name>', 'Add website component (repeatable)', collect, [])
    .option(
      '--website-domain <website=host>',
      'Serve a --website at the root of a host of its own, not on --domain: app=app.example.com (repeatable)',
      collect,
      [],
    )
    .option('--worker <name>', 'Add worker component (repeatable)', collect, [])
    .option(
      '--durable-object <host>',
      'Add a host of Durable Object classes, with the class of its name: tenant gives Tenant (repeatable)',
      collect,
      [],
    )
    .option('--go <name>', 'Add Go server component (repeatable)', collect, [])
    .option(
      '--area <component=area>',
      'Serve a --worker or --go at /api/<area>: api=user, or api=user/session for a nested area (repeatable)',
      collect,
      [],
    )
    .option('--internal <component>', 'Give a --worker or --go no public address (repeatable)', collect, [])
    .option('--mobile <name>', 'Add mobile (Expo/React Native) component (repeatable)', collect, [])
    .option('--d1 <name>', 'Add D1 component (repeatable)', collect, [])
    .option('--postgres <name>', 'Add the Postgres database (one per project)', collect, [])
    .option(
      '--i18n [worker]',
      'Give a worker the i18n part, for one that shows people text: bare, every --worker; with a name, that worker or --durable-object host (repeatable)',
      collectI18n,
      [],
    )
    .option(
      '--max-tier <n>',
      'Ship English and every language of tier 0 to n (0-3; default: 1): the spec\'s i18n.maxTier',
    )
    .option(
      '--cloudflare-token-secret <name>',
      "The GitHub secret holding the project's own Cloudflare token, or staging=<name>,production=<name>: " +
        "the spec's cloudflareTokenSecret",
    )
    .option('--no-install', 'Skip pnpm install')
    .option('--no-git', 'Skip git init')
    // gco-devkit#227: the caller's way to refuse the corpus write. `seedWiki`
    // existed as a programmatic option long before this flag, so a CLI caller
    // had no way to say no — only `GCO_WIKI_PATH`, which the walk-up outranked.
    .option(
      '--no-seed-wiki',
      'Do not seed the project section into a gco-wiki checkout',
    )
    .action(async (projectNameArg: string | undefined, opts: CliOptions) => {
      p.intro('create-gco-app — new project');

      // Resolve the languages FIRST: a malformed tier must fail before any prompt is
      // answered or any directory is created, not after a half-built scaffold.
      let i18n: I18nBlock;
      let cloudflareTokenSecret: TokenSecretSpec | undefined;
      try {
        i18n = resolveMaxTier(opts.maxTier);
        if (opts.cloudflareTokenSecret !== undefined) {
          cloudflareTokenSecret = parseTokenSecretFlag(opts.cloudflareTokenSecret);
        }
      } catch (err) {
        p.log.error(err instanceof Error ? err.message : String(err));
        process.exit(1);
      }

      // Everything on the command line, or no terminal to ask the rest on: a prompt there reads the end of the input
      // and leaves, with nothing created. A project with no component needs none named then.
      const isNonInteractive = Boolean(opts.org && opts.domain && hasAnyComponent(opts)) || process.stdin.isTTY !== true;

      let projectName: string;
      let org: string;
      let domain: string;
      let websiteNames: string[];
      let workerNames: string[];
      let goNames: string[];
      let mobileNames: string[];
      let d1Names: string[];
      let postgresNames: string[];

      const missing = missingValues(projectNameArg, opts);
      if (isNonInteractive && missing.length > 0) {
        p.log.error(
          `Nothing created: missing ${missing.join(', ')}. ` +
            'Usage: create-gco-app create <project-name> --org <org> --domain <domain> [--website <name> ...]',
        );
        process.exit(1);
      }

      if (isNonInteractive) {
        // Non-interactive mode: all values from CLI flags
        projectName = projectNameArg!;
        org = opts.org!;
        domain = opts.domain!;
        websiteNames = opts.website ?? [];
        workerNames = opts.worker ?? [];
        goNames = opts.go ?? [];
        mobileNames = opts.mobile ?? [];
        d1Names = opts.d1 ?? [];
        postgresNames = opts.postgres ?? [];
      } else {
        // Interactive mode: prompt for missing values
        const nameResult =
          projectNameArg ??
          (await p.text({
            message: 'Project name:',
            placeholder: 'my-product',
            validate: (v) =>
              (v ?? '').trim().length === 0
                ? 'Project name is required'
                : undefined,
          }));

        if (p.isCancel(nameResult)) {
          p.cancel('Cancelled.');
          process.exit(0);
        }
        projectName = String(nameResult);

        const orgResult =
          opts.org ??
          (await p.text({
            message: 'GitHub org:',
            placeholder: 'galanov-and-co',
            validate: (v) =>
              (v ?? '').trim().length === 0 ? 'Org is required' : undefined,
          }));

        if (p.isCancel(orgResult)) {
          p.cancel('Cancelled.');
          process.exit(0);
        }
        org = String(orgResult);

        const domainResult =
          opts.domain ??
          (await p.text({
            message: 'Root domain:',
            placeholder: 'my-product.dev',
            validate: (v) =>
              (v ?? '').trim().length === 0 ? 'Domain is required' : undefined,
          }));

        if (p.isCancel(domainResult)) {
          p.cancel('Cancelled.');
          process.exit(0);
        }
        domain = String(domainResult);

        // Component selection
        const componentTypes = await p.multiselect<string>({
          message: 'Select components to add:',
          options: [
            { value: 'website', label: 'Website (Astro)' },
            { value: 'worker', label: 'Worker (Cloudflare Workers/Hono)' },
            { value: 'go', label: 'Go server' },
            { value: 'mobile', label: 'Mobile (Expo/React Native)' },
            { value: 'd1', label: 'D1 (Cloudflare D1 database)' },
            { value: 'postgres', label: 'Postgres database' },
          ],
          required: false,
        });

        if (p.isCancel(componentTypes)) {
          p.cancel('Cancelled.');
          process.exit(0);
        }

        const selectedTypes = componentTypes;

        // Prompt for component names
        websiteNames = selectedTypes.includes('website')
          ? await promptComponentNames('website', opts.website)
          : (opts.website ?? []);

        workerNames = selectedTypes.includes('worker')
          ? await promptComponentNames('worker', opts.worker)
          : (opts.worker ?? []);

        goNames = selectedTypes.includes('go')
          ? await promptComponentNames('go', opts.go)
          : (opts.go ?? []);

        mobileNames = selectedTypes.includes('mobile')
          ? await promptComponentNames('mobile', opts.mobile)
          : (opts.mobile ?? []);

        d1Names = selectedTypes.includes('d1')
          ? await promptComponentNames('d1', opts.d1)
          : (opts.d1 ?? []);

        postgresNames = selectedTypes.includes('postgres')
          ? await promptComponentNames('postgres', opts.postgres)
          : (opts.postgres ?? []);
      }

      let localizedWorkers: string[];
      let websiteDomains: Record<string, string>;
      let addresses: BackendAddresses;
      try {
        localizedWorkers = resolveLocalizedWorkers(opts.i18n, workerNames, opts.durableObject ?? []);
        websiteDomains = resolveWebsiteDomains(opts.websiteDomain ?? [], websiteNames);
        const backends = [
          ...workerNames.map((name) => ({ type: 'worker' as const, name })),
          ...goNames.map((name) => ({ type: 'go' as const, name })),
        ];
        addresses = resolveAddresses(opts.area ?? [], opts.internal ?? [], backends);
        for (const { backend, problem } of withoutAddress(addresses, backends)) {
          if (isNonInteractive) throw new Error(`Nothing created: ${problem}.`);
          const area = await promptArea(backend);
          if (area === '') addresses.internal.push(backend.name);
          else addresses.areas[backend.name] = area;
        }
      } catch (err) {
        p.log.error(err instanceof Error ? err.message : String(err));
        process.exit(1);
      }

      const targetDir = path.resolve(process.cwd(), projectName);

      const spinner = p.spinner();
      spinner.start(`Creating project "${projectName}"…`);

      try {
        const result = await createProject({
          projectName,
          org,
          domain,
          targetDir,
          i18n,
          cloudflareTokenSecret,
          components: {
            website: websiteNames.length > 0 ? websiteNames : undefined,
            worker: workerNames.length > 0 ? workerNames : undefined,
            go: goNames.length > 0 ? goNames : undefined,
            mobile: mobileNames.length > 0 ? mobileNames : undefined,
          },
          databases: {
            d1: d1Names.length > 0 ? d1Names : undefined,
            postgres: postgresNames.length > 0 ? postgresNames : undefined,
          },
          localizedWorkers,
          ...(Object.keys(websiteDomains).length > 0 ? { websiteDomains } : {}),
          areas: addresses.areas,
          internal: addresses.internal,
          ...((opts.durableObject?.length ?? 0) > 0 ? { durableObjects: opts.durableObject } : {}),
          install: opts.install ?? true,
          git: opts.git ?? true,
          seedWiki: opts.seedWiki ?? true,
        });

        spinner.stop(`Project "${projectName}" created at ${targetDir}`);

        // Surface worker/go components left unbound by an ambiguous DB
        // spec, naming the `add binding` remedy. Also recorded in README.md.
        const unboundNotice = formatUnboundNotice(result.unboundComponents);
        if (unboundNotice.length > 0) {
          p.log.warn(unboundNotice.join('\n'));
        }
        if (result.openapiCodegenPending) {
          p.log.warn(OPENAPI_CODEGEN_PENDING_NOTICE);
        }
        if (result.releaseDepsPending) {
          p.log.warn(RELEASE_DEPS_PENDING_NOTICE);
        }
        if (result.gitHooksPending) {
          p.log.warn(GIT_HOOKS_PENDING_NOTICE);
        }

        // The work-tracking schema for the new repository. Printed
        // AFTER the spinner stops — a failure here is reported, never swallowed,
        // and its message always names the daily-verify fallback.
        //
        // THE STEP NEVER ABORTS THE SCAFFOLD, SO IT HAS TO BE LOUD INSTEAD. The tree
        // is already written and a project whose labels are not yet created is a
        // working project, so aborting here would destroy more than it reports. That
        // makes the OUTPUT the whole of the signal, and a yellow line followed by
        // `Done!` is not a signal — the last thing the operator reads would say
        // everything went fine. Two levels, because the two failures are different
        // questions: `ran` and reported a problem is a finding about the store and
        // prints as an ERROR; could not run at all (no `gh`, not logged in) is a gap
        // in the machine, not in the store, and stays a warning. Either way the outro
        // says so, rather than claiming a clean finish.
        if (result.issueSchema === undefined) {
          // `--no-git`: the tree never becomes a repository, so its first install would let lefthook's postinstall
          // overwrite the hooks of a repository enclosing it (gco-devkit#1037). Name one that finds none.
          if (opts.install === false) p.log.info(installOutsideAnyRepositoryNotice(targetDir));
          p.outro(`Done! Run: cd ${projectName}`);
        } else {
          const report = reportFor(result.issueSchema, projectName);
          p.log[report.level](result.issueSchema.message);
          p.outro(report.outro);
        }
      } catch (err) {
        spinner.stop('Failed');
        p.cancel(err instanceof Error ? err.message : String(err));
        process.exit(1);
      }
    });
}

/** Printed by `create --no-install --no-git`: the install to run, in the tree, so no enclosing repository is reached. */
export function installOutsideAnyRepositoryNotice(targetDir: string): string {
  return (
    'Install from inside the project with no repository above it discoverable, or lefthook\'s postinstall ' +
    `overwrites the hooks of a repository enclosing it: ${shellLine(outsideAnyRepository(targetDir), 'pnpm install')}`
  );
}

/**
 * The workers `--i18n` gives the i18n part: with no value, every HTTP worker the command names (`true`); with values,
 * each one named, which must be one of `workers` or of `hosts` (the `--durable-object` hosts).
 */
export function resolveLocalizedWorkers(
  flag: true | string[] | undefined,
  workers: readonly string[],
  hosts: readonly string[] = [],
): string[] {
  if (flag === undefined || (Array.isArray(flag) && flag.length === 0)) return [];
  if (flag === true && workers.length === 0) {
    throw new Error('--i18n gives the i18n part to a worker this command creates, and it creates none.');
  }
  if (flag === true) return [...workers];
  const unknown = flag.find((name) => !workers.includes(name) && !hosts.includes(name));
  if (unknown !== undefined) {
    throw new Error(`--i18n names "${unknown}", which is not a worker this command creates.`);
  }
  return [...new Set(flag)];
}

/**
 * The websites `--website-domain` gives a host of their own, each value `<website>=<host>` naming a website the
 * command creates, at most once. `createProject` checks the hosts themselves.
 */
export function resolveWebsiteDomains(values: readonly string[], websites: readonly string[]): Record<string, string> {
  return assignments(values, websites, {
    flag: '--website-domain',
    shape: '<website>=<host>, such as app=app.example.com',
    kind: 'website',
  });
}

/** What `--area` and `--internal` say of the Workers and Go services a command creates. */
export interface BackendAddresses {
  /** Each component's area, by name. */
  areas: Record<string, string>;
  /** The names of the components with no public address. */
  internal: string[];
}

/** A Worker or Go service the command creates. */
interface CreatedBackend {
  type: 'worker' | 'go';
  name: string;
}

/** `--area`'s and `--internal`'s values, each naming one of `backends`. `createProject` checks the areas themselves. */
export function resolveAddresses(
  areas: readonly string[],
  internal: readonly string[],
  backends: readonly CreatedBackend[],
): BackendAddresses {
  const names = backends.map(({ name }) => name);
  const unknown = internal.find((name) => !names.includes(name));
  if (unknown !== undefined) {
    throw new Error(`--internal names "${unknown}", which is not a Worker or Go service this command creates.`);
  }
  return {
    areas: assignments(areas, names, {
      flag: '--area',
      shape: '<component>=<area>, such as api=user',
      kind: 'Worker or Go service',
    }),
    internal: [...new Set(internal)],
  };
}

/** The backends `addresses` leaves out, each with the refusal that says so. */
export function withoutAddress(
  { areas, internal }: BackendAddresses,
  backends: readonly CreatedBackend[],
): { backend: CreatedBackend; problem: string }[] {
  return backends
    .filter(({ name }) => !Object.hasOwn(areas, name) && !internal.includes(name))
    .map((backend) => ({ backend, problem: areaProblem(backend, [], () => [])! }));
}

/** A repeatable flag's `<name>=<value>` values as a record: each names one of `names`, at most once. */
function assignments(
  values: readonly string[],
  names: readonly string[],
  { flag, shape, kind }: { flag: string; shape: string; kind: string },
): Record<string, string> {
  const record: Record<string, string> = {};
  for (const value of values) {
    const separator = value.indexOf('=');
    if (separator <= 0 || separator === value.length - 1) throw new Error(`${flag} takes ${shape}; got "${value}".`);
    const name = value.slice(0, separator);
    if (!names.includes(name)) throw new Error(`${flag} names "${name}", which is not a ${kind} this command creates.`);
    if (Object.hasOwn(record, name)) throw new Error(`${flag} names "${name}" twice.`);
    record[name] = value.slice(separator + 1);
  }
  return record;
}

/** The spec's `i18n` block for `--max-tier`: `DEFAULT_I18N` when it is omitted. */
export function resolveMaxTier(value: string | undefined): I18nBlock {
  if (value === undefined) return { ...DEFAULT_I18N };
  if (!/^[0-3]$/.test(value)) {
    throw new Error(`--max-tier must be 0, 1, 2 or 3; got "${value}".`);
  }
  return { ...DEFAULT_I18N, maxTier: Number(value) };
}

// ─── Types ────────────────────────────────────────────────────────────────────

interface CliOptions {
  org?: string;
  domain?: string;
  maxTier?: string;
  cloudflareTokenSecret?: string;
  website?: string[];
  /** `--website-domain`: `<website>=<host>` values. */
  websiteDomain?: string[];
  worker?: string[];
  /** `--durable-object`: the hosts to create. */
  durableObject?: string[];
  go?: string[];
  /** `--area`: `<component>=<area>` values. */
  area?: string[];
  /** `--internal`: the components with no public address. */
  internal?: string[];
  mobile?: string[];
  d1?: string[];
  postgres?: string[];
  /** `--i18n`: `true` when given bare, else the workers it names. */
  i18n?: true | string[];
  install?: boolean;
  git?: boolean;
  seedWiki?: boolean;
}

// ─── Helpers ──────────────────────────────────────────────────────────────────

/** `--i18n`'s collector: a bare `--i18n` (every worker) outranks any name given beside it. */
function collectI18n(value: string, previous: true | string[]): true | string[] {
  return previous === true ? true : [...previous, value];
}

/** Collector for repeatable options (commander calls this once per flag). */
function collect(value: string, previous: string[]): string[] {
  return [...previous, value];
}

/** What `create` cannot do without and the command line does not give, as the user would type it. */
function missingValues(projectName: string | undefined, opts: CliOptions): string[] {
  return [
    ...(projectName ? [] : ['<project-name>']),
    ...(opts.org ? [] : ['--org']),
    ...(opts.domain ? [] : ['--domain']),
  ];
}

function hasAnyComponent(opts: CliOptions): boolean {
  return (
    (opts.website?.length ?? 0) > 0 ||
    (opts.worker?.length ?? 0) > 0 ||
    (opts.durableObject?.length ?? 0) > 0 ||
    (opts.go?.length ?? 0) > 0 ||
    (opts.mobile?.length ?? 0) > 0 ||
    (opts.d1?.length ?? 0) > 0 ||
    (opts.postgres?.length ?? 0) > 0
  );
}

/** The name prompt's check: one name or more, and one only for the project's Postgres database. */
export function validateComponentNames(type: string, value: string | undefined): string | undefined {
  const trimmed = (value ?? '').trim();
  if (trimmed.length === 0) return `At least one ${type} name is required`;
  const names = trimmed.split(',').map((s) => s.trim()).filter((s) => s.length > 0);
  if (names.length === 0) return 'Enter at least one valid component name';
  if (type === 'postgres' && names.length > 1) {
    return 'A project has one Postgres database: enter one name, and give each further module a schema in it';
  }
  return undefined;
}

/**
 * Prompt for component names when the user selected a type interactively.
 * Falls back to the CLI-provided list if non-empty.
 */
async function promptComponentNames(
  type: string,
  existing: string[] | undefined,
): Promise<string[]> {
  if (existing && existing.length > 0) return existing;

  const result = await p.text({
    message:
      type === 'postgres'
        ? 'Postgres database name (one per project):'
        : `${capitalize(type)} component name(s) (comma-separated):`,
    placeholder: defaultNameFor(type),
    validate: (v) => validateComponentNames(type, v),
  });

  if (p.isCancel(result)) {
    p.cancel('Cancelled.');
    process.exit(0);
  }

  return String(result)
    .split(',')
    .map((s) => s.trim())
    .filter((s) => s.length > 0);
}

/** Ask for `backend`'s area; empty for a component with no public address. */
async function promptArea({ type, name }: CreatedBackend): Promise<string> {
  const result = await p.text({
    message: `Area of ${type} "${name}", served at /api/<area> (empty: no public address):`,
    placeholder: 'user',
    validate: (v) => (v ? areaProblem({ type, name, area: v.trim() }, [], () => []) : undefined),
  });
  if (p.isCancel(result)) {
    p.cancel('Cancelled.');
    process.exit(0);
  }
  return String(result ?? '').trim();
}

function capitalize(s: string): string {
  return s.charAt(0).toUpperCase() + s.slice(1);
}

function defaultNameFor(type: string): string {
  switch (type) {
    case 'website':
      return 'main';
    case 'worker':
      return 'api';
    case 'go':
      // Not the worker's `api`: a component name is unique across types.
      return 'server';
    case 'mobile':
      return 'app';
    case 'd1':
      return 'main';
    case 'postgres':
      return 'main';
    default:
      return type;
  }
}
