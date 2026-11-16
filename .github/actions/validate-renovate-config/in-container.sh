#!/usr/bin/env bash
# Runs inside the Renovate image, started by validate.sh: in-container.sh <canary> [--strict] <file>...
#
# RE2 FIRST. Renovate falls back to JavaScript RegExp, with no message, when its native `re2` module does not
# load (or when RENOVATE_X_IGNORE_RE2 is set), and then accepts patterns production's RE2 rejects. The canary
# holds a lookbehind: valid JavaScript, invalid RE2. Validation runs only after the validator has rejected it
# for that reason.
set -uo pipefail

canary="$1"
shift

canary_log="$(renovate-config-validator --no-global "$canary" 2>&1)"
canary_exit=$?
if [ "$canary_exit" -eq 0 ] || ! grep -q 'Invalid regExp' <<<"$canary_log"; then
  printf '%s\n' "$canary_log"
  echo "::error title=Renovate validator::the RE2 canary was not rejected for its lookbehind (exit ${canary_exit}), so Renovate is matching with JavaScript RegExp, not RE2"
  exit 3
fi
echo "RE2 is active: the canary's lookbehind was rejected."

# --no-global: the files are repository configs and presets, so an option only Renovate's global (self-hosted)
# config accepts, such as dockerMaxPages, is an error in them. Without the flag the validator reads each named file
# as global config and passes it, and Renovate then rejects the repository config at run time.
exec renovate-config-validator --no-global "$@"
