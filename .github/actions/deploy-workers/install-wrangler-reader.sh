#!/usr/bin/env bash
# Installs the lockfile-pinned wrangler ($WRANGLER_SPEC, from resolve-locked-tool) into
# $RUNNER_TEMP so wrangler-reader.mjs can import its config reader. Never into the
# checkout: an npm install inside a pnpm `catalog:` workspace is the defect
# resolve-locked-tool exists to avoid. `cd` first, so the consumer's .npmrc is not read.
#
# Install scripts are skipped: the reader needs no binary to run, and skipping them keeps
# arbitrary code off a deploy runner. A second call in the same job with the same spec
# reuses the install. Writes `dir=<install dir>` to $GITHUB_OUTPUT.
set -euo pipefail

: "${WRANGLER_SPEC:?WRANGLER_SPEC is required}"
dir="${RUNNER_TEMP:?RUNNER_TEMP is unset - this script must run on a GitHub Actions runner}/gco-wrangler-reader"

if [[ -f "$dir/.spec" && "$(cat "$dir/.spec")" == "$WRANGLER_SPEC" ]]; then
  echo "Reusing the $WRANGLER_SPEC config reader in $dir"
else
  rm -rf "$dir"
  mkdir -p "$dir"
  cd "$dir"
  printf '{"private":true}\n' >package.json
  npm install --ignore-scripts --no-audit --no-fund --no-package-lock --loglevel=error "$WRANGLER_SPEC"
  printf '%s' "$WRANGLER_SPEC" >.spec
  echo "Installed the $WRANGLER_SPEC config reader in $dir"
fi

echo "dir=$dir" >>"${GITHUB_OUTPUT:?GITHUB_OUTPUT is unset}"
