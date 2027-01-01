#!/usr/bin/env bash
# Fails a step whose script ended with 0 but did not finish its work.
#
#   node "$GITHUB_ACTION_PATH/<script>"
#   bash "$GITHUB_ACTION_PATH/../require-result.sh" <output>
#
# <output> is a step output the script writes only when its work is done (`a|b`: one of them), through
# `step-output.mjs`. An exit code alone can't tell a check that passed from one that never ran.
set -euo pipefail

if ! grep -qE "^($1)=" "$GITHUB_OUTPUT"; then
  echo "::error::This step's script ended without an error but wrote no output \"$1\", so its work was not done. The step fails."
  exit 1
fi
