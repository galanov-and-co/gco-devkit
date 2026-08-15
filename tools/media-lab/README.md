# @galanov-and-co/media-lab

A private harness for comparing image-generation endpoints across arms, subjects and replicates: it issues
the calls, stores each output once under a content-derived key, and emits a contact sheet for grading.

`private: true` — it is never published and never a dependency of the study it serves. The binary is invoked
by absolute path from the study directory:

```bash
node <devkit-checkout>/tools/media-lab/dist/cli.js run
```

## Credential

`FAL_KEY`, developer-local. It reaches neither CI nor runtime. Resolution order, first hit wins:

1. an already-set `FAL_KEY` in the environment — wins outright, and no file is read
2. `$MEDIA_LAB_ENV`
3. `~/.config/media-lab/.env` — **the maintainer default**, outside every repository, so it survives
   worktrees and can never be staged
4. `<toolDir>/.env` — gitignored here

A missing file, and a missing `FAL_KEY` inside a file that exists, both refuse with exit 3 and the named code
`E_NO_CREDENTIAL`. No value ever appears in output, in a log, or in a document.

## Development

```bash
pnpm --filter @galanov-and-co/media-lab quality:local   # lint:tsc && build && test
```

The normative shapes — the CLI surface, exit codes, `requestKey`, the manifest, the descriptor table and the
`Provider` seam — are fixed in the plan's `contract.md`, not restated here.
