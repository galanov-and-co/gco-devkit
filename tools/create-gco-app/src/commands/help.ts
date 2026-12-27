import type { Command } from 'commander';

const HELP_TEXT = `create-gco-app — Scaffold generator CLI for gco projects

USAGE
  create-gco-app <command> [options]

COMMANDS

  create [project-name]
    Scaffold a new gco project. Interactive when flags are omitted.
    Options:
      --org <org>            GitHub org (e.g. galanov-and-co)
      --domain <domain>      Root domain (e.g. my-product.dev)
      --website <name>      Add website component (repeatable)
      --website-domain <website=host>
                             Serve a --website at the root of a host of its
                             own, not on --domain (repeatable)
      --worker <name>        Add worker component (repeatable)
      --durable-object <host>
                             Add a host of Durable Object classes: a worker
                             with no route and one class named after it
                             (repeatable)
      --go <name>            Add Go server component (repeatable)
      --area <component=area>
                             Serve a --worker or --go at /api/<area>
                             (repeatable)
      --internal <component>
                             Give a --worker or --go no public address
                             (repeatable)
      --mobile <name>        Add mobile (Expo/React Native) component (repeatable)
      --d1 <name>            Add D1 database (repeatable)
      --postgres <name>      Add the Postgres database (one per project)
      --i18n [worker]        Give a worker the i18n part, for one that shows
                             people text: bare, every --worker; with a name,
                             that worker or --durable-object host (repeatable)
      --max-tier <n>         Ship English and every language of tiers 0 to n
                             (0-3; default 1): the spec's i18n.maxTier
      --cloudflare-token-secret <name>
                             The GitHub secret holding the project's own
                             Cloudflare token, or one for each environment,
                             staging=<name>,production=<name>: the spec's
                             cloudflareTokenSecret
      --no-install           Skip pnpm install
      --no-git               Skip git init
      --no-seed-wiki         Do not seed the project section into a
                             gco-wiki checkout

  add <verb> <arg1> [arg2]
    Add a component, database, schema, binding, Durable Object class, or a worker's i18n to an existing project.
    Run from anywhere inside the project tree.
    Forms:
      add website <name> [--domain <host>]
                                          Astro website at website/<name>/; --domain serves it at the root
                                          of a host of its own
      add worker   <name> --area <area> | --internal [--i18n]
                                          Cloudflare Worker at edge/workers/<name>/, serving /api/<area>, or with no
                                          public address; --i18n gives it the i18n part
      add durable-object <host> [--class <Class>]
                                          A host of Durable Object classes at edge/workers/<host>/, or a class added
                                          to it; with no --class on an existing host, re-render it from its classes
      add go       <name> --area <area> | --internal
                                          Go service at server/<name>/, serving /api/<area>, or with no public address
      add mobile   <name>                 Expo/React Native app at mobile/<name>/
      add database <d1|postgres> <name>   New database: D1 with a public schema, Postgres with a schema named <name>.
                                          One Postgres database per project: a new module is a schema in it
      add schema   <db-name> <schema>     New schema in an existing database
                   [--type d1|postgres]   Which one, when a D1 and a Postgres share the name
      add binding  <worker> d1 <db> | <go-service> <db>
                                          Bind a worker to a D1, or a go service to its one postgres
      add i18n     <worker>               Give a worker the i18n part: catalogs and the sync step; an HTTP worker's
                                          localized error messages, a host's renderer

  dev use-local-deps
    Point @galanov-and-co/* dependencies at a local gco-devkit checkout,
    and at a gco-ui-library checkout beside the project if there is one.
    Options:
      --devkit-path <path>   Path to local gco-devkit checkout
                             (or set GCO_DEVKIT_PATH)
      --dry-run              Print planned changes without writing
      --force                Replace existing overrides

  dev use-published-deps
    Remove local @galanov-and-co/* dependency overrides.
    Options:
      --dry-run              Print planned changes without writing

  completion <bash|zsh>
    Print the shell completion script. Append to your shell rc to install:
      create-gco-app completion zsh >> ~/.zshrc
      create-gco-app completion bash >> ~/.bashrc

  help
    Show this comprehensive overview.

GLOBAL OPTIONS
  -h, --help                 Show command-specific help for any subcommand
  -V, --version              Show CLI version

EXAMPLES
  # Scaffold a full-stack project non-interactively
  create-gco-app create my-product \\
    --org my-org --domain my-product.dev \\
    --website main --d1 main \\
    --worker api --area api=user --go svc --internal svc

  # Add components to an existing project
  create-gco-app add worker notifications --area notifications
  create-gco-app add database postgres core
  create-gco-app add schema core users

  # Local devkit development loop
  create-gco-app dev use-local-deps --devkit-path ../gco-devkit
  create-gco-app dev use-published-deps

  # Install shell completion
  create-gco-app completion zsh >> ~/.zshrc
`;

export function registerHelp(program: Command): void {
  program
    .command('help')
    .description('Show a comprehensive overview of all commands and flags')
    .action(() => {
      process.stdout.write(HELP_TEXT);
    });
}

export { HELP_TEXT };
