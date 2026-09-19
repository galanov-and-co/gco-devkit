# @galanov-and-co/create-worktree

Create a git worktree for a branch, with the main checkout's local env files copied over.

```bash
create-worktree <branch-name> [--push] [--idea]
```

GCO repositories expose it as `pnpm worktree <branch-name>`.

## What it does

1. `git fetch origin`.
2. Resolves the branch:
   - exists locally, or on `origin` → checked out as it is;
   - otherwise → created from `origin/main` with `--no-track`, never from the main checkout's `HEAD`. A branch
     whose upstream is `origin/main` makes a bare `git push` exit 0 and push nothing, so a new branch gets no
     upstream.
3. For a new branch, sets `push.autoSetupRemote true` in the repository's local config, so a bare `git push`
   creates the same-named branch on `origin` and sets the upstream. The setting is shared by every worktree of
   the repository. It needs git 2.37; on older git the tool prints the `git push -u origin <branch>` command
   instead.
4. Copies local env files from the main checkout: `.env`, `.env.local`, `.env.*.local` and `.dev.vars`, at any
   depth. `*.example` files are tracked and are not copied. A subdirectory that is its own git checkout is
   skipped, so a workspace root never copies its members' files.

The worktree is `<repo>-worktree-<branch-slug>`, a sibling of the repository (`/` in the branch becomes `-`).
For the repository that is the workspace root, that is beside the workspace root.

Nothing is installed, built or gated: bootstrap differs per repository and stays a manual step.

## Options

| Option   | Effect                                                                          |
| -------- | ------------------------------------------------------------------------------- |
| `--push` | Publish a newly created branch (`git push -u origin <branch>`). Default: local. |
| `--idea` | Open the worktree in IntelliJ IDEA.                                             |
| `--help` | Print usage.                                                                    |
