#!/usr/bin/env bash
# Validates Renovate config files with renovate-config-validator from Renovate's own image (action.yml).
# Environment: FILES (whitespace-separated paths relative to GITHUB_WORKSPACE), STRICT (true|false),
# RENOVATE_WORKFLOW (empty, or the caller's Renovate workflow, relative to GITHUB_WORKSPACE, to read the Renovate version
# it runs in production from), GITHUB_WORKSPACE, GITHUB_ACTION_PATH.
set -euo pipefail

# THE IMAGE, pinned by digest: the image production Renovate runs (devkit-renovate.yml's renovatebot/github-action
# pulls ghcr.io/renovatebot/renovate at `renovate-version`), with its native `re2` built in, so nothing is installed
# or compiled here. A custom manager in gco-devkit's renovate.json moves the tag and the digest together, after the
# preset's release-age gate: it looks the tag up on Docker Hub (renovate/renovate, the same digests), which gives
# Renovate release timestamps where GHCR gives none. Every such bump moves `renovate-version` in the same PR (the
# shared preset's manager), and `devkit-renovate-validator-action.unit.test.ts` fails while the two versions differ.
IMAGE='ghcr.io/renovatebot/renovate:45.20.3@sha256:731131c219dc081c62a06d9f17e30de9343c487a78dc2ac6eb577fcab527f9c5'

# LIMITS, so a stalled registry or validator fails this step in minutes and names what stalled. About 4 times the
# slowest pull measured (48 s locally; 32 to 41 s on four cold fleet runners, 2026-11-15) and 5 times the slowest
# validation (4 to 7 s on the fleet, 17 s on one loaded runner).
PULL_LIMIT_S=180
RUN_LIMIT_S=90

fail() {
  echo "::error title=Renovate validator::$1"
  exit 1
}

workspace="${GITHUB_WORKSPACE:?GITHUB_WORKSPACE is unset - this action runs on a GitHub Actions runner}"
action_dir="${GITHUB_ACTION_PATH:?GITHUB_ACTION_PATH is unset - this script runs as the validate-renovate-config action}"

case "${STRICT:-false}" in
  true) strict=(--strict) ;;
  false) strict=() ;;
  *) fail "strict must be true or false, not '${STRICT}'" ;;
esac

inside_workspace() {
  case "$1" in
    /* | .. | ../* | */.. | */../*) fail "${1}: name a path inside the workspace, relative to it" ;;
  esac
  [ -f "${workspace}/${1}" ] || fail "${1}: no such file in the workspace"
}

# THE CALLER'S PRODUCTION MAJOR, read from its Renovate workflow's single `renovate-version` value. The read takes
# exactly the lines the shared preset's `renovate-version` manager moves (configs/renovate/default.json: the key, then
# an exact version, optionally quoted, alone on its line) and refuses any other line carrying the key, such as a
# major-only value, which runs releases younger than the gate, or a trailing comment, which Renovate would never move.
# It also refuses a missing file, no value, or more than one: a guessed major validates the wrong schema. Only the
# majors are compared: a caller on another minor runs the same config grammar, and its own gated bump moves it.
image_version="${IMAGE#*:}"
image_version="${image_version%%@*}"
image_major="${image_version%%.*}"
caller_major=''
if [ -n "${RENOVATE_WORKFLOW:-}" ]; then
  inside_workspace "$RENOVATE_WORKFLOW"
  unread="$(awk '$1 == "renovate-version:" && $0 !~ /^[ \t]+renovate-version: ["\047]?[0-9]+\.[0-9]+\.[0-9]+["\047]?[ \t\r]*$/ { printf "%s ", NR }' \
    "${workspace}/${RENOVATE_WORKFLOW}")"
  [ -z "$unread" ] || fail "${RENOVATE_WORKFLOW} line ${unread% }: write renovate-version as an exact version alone on its line (renovate-version: \"${image_version}\"), the form the shared preset's Renovate manager moves"
  versions="$(awk '$1 == "renovate-version:" { v = $2; gsub(/["\047\r]/, "", v); print v }' \
    "${workspace}/${RENOVATE_WORKFLOW}" | sort -u)"
  case "$versions" in
    '' | *[!0-9.]*) fail "${RENOVATE_WORKFLOW}: expected one exact renovate-version value, found '$(printf '%s' "$versions" | tr '\n' ' ')'" ;;
  esac
  caller_major="${versions%%.*}"
fi

# A caller whose production Renovate runs another major than this image validates against the wrong schema, so the
# step fails until the two agree, and the message names what moves them together.
# - AHEAD: the caller's own Renovate-major PR, opened before gco-devkit has merged the same major. It stays red until
#   that merge, which validates the shared preset on the major and moves this action's image (`v1` moves on the push).
# - BEHIND: gco-devkit merged the major first; the caller's own bump PR is green and is the remedy. Passing here
#   instead would validate the caller's config with a grammar its production does not run.
if [ -n "$caller_major" ] && [ "$caller_major" != "$image_major" ]; then
  if [ "$caller_major" -gt "$image_major" ]; then
    fail "this action validates with Renovate ${image_major}, and the caller runs Renovate ${caller_major} in production. Re-run this job once gco-devkit has merged its Renovate ${caller_major} pull request (branch renovate/create-gco-app-major-renovate), which validates the shared preset on ${caller_major} and moves this action to it"
  fi
  fail "this action validates with Renovate ${image_major}, and the caller runs Renovate ${caller_major} in production. Merge this repository's Renovate ${image_major} pull request (approve it on the Dependency Dashboard if it waits there); gco-devkit already validates the shared preset on ${image_major}"
fi

read -r -a files <<<"${FILES:-}"
if [ "${#files[@]}" -eq 0 ]; then
  fail 'files names no config file'
fi
for file in "${files[@]}"; do
  inside_workspace "$file"
  # The shared preset's non-major rule sets `automerge: true`, and a later rule that only regroups a package keeps it.
  # That rule matches no major, so a group of majors alone inherits nothing.
  groups="$(jq -r '[.packageRules[]? | select(.groupName and (has("automerge") | not) and .matchUpdateTypes != ["major"]) | .groupName] | join(", ")' "${workspace}/${file}")" ||
    fail "${file}: not readable as JSON"
  [ -z "$groups" ] || fail "${file}: the rule with groupName '${groups}' does not set automerge, so it inherits the shared preset's true. Add \"automerge\": false"
done

# A host that holds the image already (the fleet keeps each runner pair's images between jobs) pulls nothing.
if docker image inspect "$IMAGE" >/dev/null 2>&1; then
  echo "${IMAGE} is already on this host"
else
  started=$SECONDS
  if ! timeout --kill-after=10 "$PULL_LIMIT_S" docker pull --quiet "$IMAGE"; then
    fail "pulling ${IMAGE} failed or did not finish in ${PULL_LIMIT_S} s"
  fi
  echo "pulled ${IMAGE} in $((SECONDS - started)) s"
fi

# NO NETWORK, and the workspace read-only: the validator reads the files and nothing else. Only the variables named
# here reach the container, so a RENOVATE_* variable set on the runner cannot change what is validated.
started=$SECONDS
set +e
docker run --rm --pull never --network none --cap-drop ALL --security-opt no-new-privileges \
  --volume "${workspace}:/workspace:ro" --workdir /workspace \
  --volume "${action_dir}:/action:ro" \
  "$IMAGE" \
  timeout --kill-after=10 "$RUN_LIMIT_S" bash /action/in-container.sh /action/re2-canary.json \
  ${strict[@]+"${strict[@]}"} "${files[@]}"
status=$?
set -e
echo "validation took $((SECONDS - started)) s"
# 124 is timeout's own expiry and 137 its SIGKILL after the grace; 125 to 127 are docker's or the container's (no
# container, an unrunnable or missing command), so they name the runtime, not the config; 3 is the canary, which
# printed its own error.
case "$status" in
  0) ;;
  124 | 137) fail "the validator did not finish in ${RUN_LIMIT_S} s" ;;
  3) exit 1 ;;
  125 | 126 | 127) fail "docker could not run the validator in ${IMAGE} (exit ${status})" ;;
  *) fail "renovate-config-validator rejected ${files[*]} (exit ${status})" ;;
esac
