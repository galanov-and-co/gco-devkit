# @galanov-and-co/create-worktree

Create a git worktree for a branch, with local `.env` files copied over from
the current checkout and an optional IntelliJ IDEA launch.

```
create-worktree <branch-name> [--idea]
```

The worktree is created at `<parent>/<project>-worktree-<branch>`. The branch
is checked out if it exists locally or on `origin`, otherwise created. All
untracked `.env`, `.env.local`, and `.env.*.local` files (excluding `*.example`
templates) are copied into the new worktree at their original paths, so the
worktree is immediately runnable.

Scaffolded GCO projects expose this as `pnpm worktree` (see the `worktree`
script in the generated root `package.json`).
