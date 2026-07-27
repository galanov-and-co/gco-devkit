#!/usr/bin/env bash
#
# Apply, or verify, the `main` branch ruleset across the GCO portfolio.
#
# The payload lives in main-ruleset.json (identical everywhere) and the per-repo
# required status checks in required-checks.json. This script composes the two and
# creates-or-updates the ruleset by NAME, so it is idempotent: running it twice
# produces the same live config and the second run reports no change.
#
# It targets `refs/heads/main` and nothing else. It must never grow a tag rule:
# devkit-tag-actions.yml force-pushes the moving `v1` tag on every push touching
# .github/workflows/gco-*.yml, and a tag rule blocking non-fast-forward would break
# reusable-workflow distribution for the whole portfolio.
#
# Usage:
#   ./apply-main-ruleset.sh                 # dry run (default) — show what would change
#   ./apply-main-ruleset.sh --apply         # create or update the ruleset
#   ./apply-main-ruleset.sh --verify        # diff live config against the payload; non-zero on drift
#   ./apply-main-ruleset.sh --wave 1        # omit required status checks (wave 1)
#   ./apply-main-ruleset.sh --repo gco-iam  # limit to one repo (repeatable)
#
set -euo pipefail

OWNER="galanov-and-co"
RULESET_NAME="main"
SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
BASE_PAYLOAD="$SCRIPT_DIR/main-ruleset.json"
CHECKS_MAP="$SCRIPT_DIR/required-checks.json"

MODE="dry-run"
WAVE=2
REPOS=()

while [ $# -gt 0 ]; do
  case "$1" in
    --apply)    MODE="apply" ;;
    --verify)   MODE="verify" ;;
    --dry-run)  MODE="dry-run" ;;
    --wave)     shift; WAVE="${1:?--wave needs 1 or 2}" ;;
    --repo)     shift; REPOS+=("${1:?--repo needs a repo name}") ;;
    -h|--help)  sed -n '2,26p' "${BASH_SOURCE[0]}" | sed 's/^# \{0,1\}//'; exit 0 ;;
    *)          echo "unknown argument: $1" >&2; exit 2 ;;
  esac
  shift
done

case "$WAVE" in 1|2) ;; *) echo "--wave must be 1 or 2, got: $WAVE" >&2; exit 2 ;; esac

for f in "$BASE_PAYLOAD" "$CHECKS_MAP"; do
  [ -f "$f" ] || { echo "missing payload file: $f" >&2; exit 2; }
done

command -v gh  >/dev/null || { echo "gh is required" >&2; exit 2; }
command -v jq  >/dev/null || { echo "jq is required" >&2; exit 2; }

if [ ${#REPOS[@]} -eq 0 ]; then
  while IFS= read -r r; do REPOS+=("$r"); done < <(jq -r '.repos | keys[]' "$CHECKS_MAP")
fi

# Compose the payload for one repo: the shared base, plus a required_status_checks
# rule when this repo has contexts AND we are applying wave 2. Wave 1 deliberately
# carries no required check, so it can be applied before any caller has reported.
compose() {
  local repo="$1" contexts
  contexts="$(jq -c --arg r "$repo" '.repos[$r] // []' "$CHECKS_MAP")"
  if [ "$WAVE" = "1" ] || [ "$contexts" = "[]" ]; then
    jq -S '.' "$BASE_PAYLOAD"
    return
  fi
  jq -S --argjson ctx "$contexts" '
    .rules += [{
      type: "required_status_checks",
      parameters: {
        strict_required_status_checks_policy: false,
        do_not_enforce_on_create: false,
        required_status_checks: ($ctx | map({context: .}))
      }
    }]' "$BASE_PAYLOAD"
}

# Reduce a ruleset (ours or GitHub's) to the fields we actually assert on.
# GitHub echoes back id, created_at, _links, source and parameter defaults we never
# set, so a raw deep-equal reports drift that is not drift. Comparing a normalised
# projection keeps the check meaningful in BOTH directions: every rule we specify
# must be present with our values, and no rule type we did not specify may exist.
normalise() {
  jq -S '{
    name,
    target,
    enforcement,
    include: (.conditions.ref_name.include // []),
    exclude: (.conditions.ref_name.exclude // []),
    bypass_actors: [ .bypass_actors[]? | {actor_id, actor_type, bypass_mode} ],
    rule_types: ([ .rules[].type ] | sort),
    pull_request: ( [ .rules[] | select(.type=="pull_request") ] | first | .parameters // null
                    | if . == null then null else {
                        required_approving_review_count,
                        dismiss_stale_reviews_on_push,
                        require_code_owner_review,
                        require_last_push_approval,
                        required_review_thread_resolution
                      } end ),
    required_checks: ( [ .rules[] | select(.type=="required_status_checks") ] | first
                       | .parameters.required_status_checks // [] | map(.context) | sort ),
    strict_checks: ( [ .rules[] | select(.type=="required_status_checks") ] | first
                     | .parameters.strict_required_status_checks_policy // false )
  }'
}

# `gh api` has no --arg flag, so the ruleset name reaches jq through the environment.
# The single quotes are deliberate: $__RULESET_NAME below is a jq env lookup, not a
# shell variable, and must not be expanded by the shell.
ruleset_id() {
  __RULESET_NAME="$RULESET_NAME" gh api "repos/$OWNER/$1/rulesets" \
    --jq '.[] | select(.name == env.__RULESET_NAME) | .id' 2>/dev/null || true
}

live_ruleset() {
  local repo="$1" id
  id="$(ruleset_id "$repo")"
  [ -n "$id" ] || return 1
  # The list endpoint omits `rules`; only the by-id endpoint returns the full object.
  gh api "repos/$OWNER/$repo/rulesets/$id"
}

rc=0
for repo in "${REPOS[@]}"; do
  desired="$(compose "$repo")"
  desired_n="$(printf '%s' "$desired" | normalise)"
  id="$(ruleset_id "$repo")"

  case "$MODE" in
    verify)
      if [ -z "$id" ]; then
        echo "DRIFT  $repo — no ruleset named '$RULESET_NAME'"
        rc=1
        continue
      fi
      live_n="$(live_ruleset "$repo" | normalise)"
      if [ "$live_n" = "$desired_n" ]; then
        echo "ok     $repo"
      else
        echo "DRIFT  $repo"
        diff <(printf '%s\n' "$desired_n") <(printf '%s\n' "$live_n") | sed 's/^/       /' || true
        rc=1
      fi
      ;;

    dry-run)
      if [ -z "$id" ]; then
        echo "would CREATE  $repo (wave $WAVE)"
      else
        live_n="$(live_ruleset "$repo" | normalise)"
        if [ "$live_n" = "$desired_n" ]; then
          echo "unchanged     $repo"
        else
          echo "would UPDATE  $repo (ruleset $id)"
          diff <(printf '%s\n' "$live_n") <(printf '%s\n' "$desired_n") | sed 's/^/       /' || true
        fi
      fi
      ;;

    apply)
      if [ -z "$id" ]; then
        printf '%s' "$desired" | gh api --method POST "repos/$OWNER/$repo/rulesets" \
          --input - >/dev/null
        echo "created  $repo (wave $WAVE)"
      else
        printf '%s' "$desired" | gh api --method PUT "repos/$OWNER/$repo/rulesets/$id" \
          --input - >/dev/null
        echo "updated  $repo (ruleset $id, wave $WAVE)"
      fi
      ;;
  esac
done

exit $rc
