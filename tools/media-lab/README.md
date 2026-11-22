# @galanov-and-co/media-lab

> **Deprecated.** None of its calls moves to [`@galanov-and-co/agent`](../../packages/agent/README.md)
> or to any other package: the lab keeps its own fal client as it is. Every new model call goes
> through `@galanov-and-co/agent`.

A private harness for comparing image-generation endpoints across arms, subjects and replicates: it issues
the calls, stores each output once under a content-derived key, and emits a contact sheet for grading.

`private: true` — it is never published and never a dependency of the study it serves. The binary is invoked
by absolute path from the study directory:

```bash
node <devkit-checkout>/tools/media-lab/dist/cli.js run
```

Run `--help` for the complete command surface. The operator workflow lives in
`devkit/how-to/run-a-media-study.md` in the gco-wiki corpus; the architecture and extension seams live in
`devkit/overview/media-lab.md`.

## Credential

`FAL_KEY`, developer-local. It reaches neither CI nor runtime. Resolution order, first hit wins:

1. an already-set `FAL_KEY` in the environment — wins outright, and no file is read
2. `$MEDIA_LAB_ENV` — an explicit file override; when set it is authoritative and never falls through
3. `~/.config/media-lab/.env` — **the maintainer default**, outside every repository, so it survives
   worktrees and can never be staged
4. `<toolDir>/.env` — gitignored here

A missing file, and a missing `FAL_KEY` inside a file that exists, both refuse with exit 3 and the named code
`E_NO_CREDENTIAL`. No value ever appears in output, in a log, or in a document.

## Development

```bash
pnpm --filter @galanov-and-co/media-lab quality:local   # lint:tsc && build && test
```

The package exports the study-config types from `dist/index.js`. Start code-level investigation at
`src/cli.ts` for command dispatch, `src/run.ts` for cross-product execution, `src/endpoints.ts` for the
vendor descriptor table, and `src/sheet.ts` plus `src/viewer/` for the review surface (`src/blind.ts` holds
blind mode's two draws).
