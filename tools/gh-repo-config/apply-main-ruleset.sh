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
    -h|--help)  sed -n '2,21p' "${BASH_SOURCE[0]}" | sed 's/^# \{0,1\}//'; exit 0 ;;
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
                        required_review_thread_resolution,
                        # Availability drift is still drift: a `required_reviewers`
                        # entry appearing makes EVERY pull request unmergeable, and
                        # restricting `allowed_merge_methods` changes how work lands.
                        # Both were invisible to this projection until they were
                        # measured against a mutation battery.
                        allowed_merge_methods: (.allowed_merge_methods // [] | sort),
                        required_reviewers: (.required_reviewers // []),
                        dismissal_restriction_enabled:
                          (.dismissal_restriction.enabled // false)
                      } end ),
    # Compared as objects, not bare context strings. `integration_id` unset is the
    # LOOSER state — any actor with `statuses: write` can post a success status
    # under this context — so a value appearing (or a pinned one vanishing) has to
    # be visible here, whichever direction it moves.
    required_checks: ( [ .rules[] | select(.type=="required_status_checks") ] | first
                       | .parameters.required_status_checks // []
                       | map({context, integration_id: (.integration_id // null)})
                       | sort_by(.context) ),
    strict_checks: ( [ .rules[] | select(.type=="required_status_checks") ] | first
                     | .parameters.strict_required_status_checks_policy // false ),
    # This script COMPOSES do_not_enforce_on_create, so leaving it out made it the
    # one field the tool writes but cannot verify.
    do_not_enforce_on_create: ( [ .rules[] | select(.type=="required_status_checks") ] | first
                                | .parameters.do_not_enforce_on_create // false )
  }'
}

# `gh api` has no --arg flag, so the ruleset name reaches jq through the environment.
# The single quotes are deliberate: $__RULESET_NAME below is a jq env lookup, not a
# shell variable, and must not be expanded by the shell.
ruleset_id() {
  local repo="$1" out
  # NOT `|| true`: on an unreadable repo `gh api --jq` prints its error JSON to
  # STDOUT, so swallowing the status made `id` the 404 blob, which was then
  # spliced into the by-id URL. Failing here with the repo name is the whole
  # point — otherwise `--verify` aborts on the first unreadable repo and never
  # reports on the rest.
  if ! out="$(__RULESET_NAME="$RULESET_NAME" gh api "repos/$OWNER/$repo/rulesets" \
      --jq '.[] | select(.name == env.__RULESET_NAME) | .id' 2>&1)"; then
    echo "cannot read rulesets for $OWNER/$repo: $out" >&2
    return 1
  fi
  printf '%s' "$out"
}

# The caller already resolved the id, so pass it in as $2: re-deriving it here cost a
# second list call per repo for an answer the loop was holding. $2 is optional so the
# function still stands alone.
live_ruleset() {
  local repo="$1" id="${2-}"
  if [ -z "$id" ]; then
    id="$(ruleset_id "$repo")" || return 1
  fi
  [ -n "$id" ] || return 1
  # The list endpoint omits `rules`; only the by-id endpoint returns the full object.
  gh api "repos/$OWNER/$repo/rulesets/$id"
}

rc=0
for repo in "${REPOS[@]}"; do
  desired="$(compose "$repo")"
  desired_n="$(printf '%s' "$desired" | normalise)"
  # `|| { ...; continue; }` rather than letting `set -e` abort: one unreadable
  # repo must not stop the other four from being reported on. It still fails
  # closed — rc becomes 1 and the repo is named.
  if ! id="$(ruleset_id "$repo")"; then
    echo "ERROR  $repo — could not read its rulesets (see above)"
    rc=1
    continue
  fi

  case "$MODE" in
    verify)
      if [ -z "$id" ]; then
        echo "DRIFT  $repo — no ruleset named '$RULESET_NAME'"
        rc=1
        continue
      fi
      # Same reason as the `ruleset_id` guard above, one level down: a bare
      # assignment lets `set -e` + `pipefail` abort the WHOLE loop when the by-id
      # call fails, so a single transient 5xx on the first repo would leave the
      # other four unreported — measured: zero verdict lines and exit 5. Inside an
      # `if` condition `set -e` is suspended, so the loop survives and still fails
      # closed.
      if ! live_n="$(live_ruleset "$repo" "$id" | normalise)"; then
        echo "ERROR  $repo — could not read ruleset $id (see above)"
        rc=1
        continue
      fi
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
        if ! live_n="$(live_ruleset "$repo" "$id" | normalise)"; then
          echo "ERROR         $repo — could not read ruleset $id (see above)"
          rc=1
          continue
        fi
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
