#!/usr/bin/env bash
#
# Apply, or verify, the `main` branch ruleset across the GCO portfolio.
#
# `main` protection exists at TWO levels, and this script owns both:
#
#   ORGANIZATION  one ruleset on galanov-and-co scoped to `~ALL` repositories, carrying
#                 wave 1 only. It is the floor: it protects a repository nobody has
#                 configured, including one created tomorrow, because org rulesets match
#                 repositories at access time. Scope and name in org-scope.json.
#   REPOSITORY    one ruleset per repo, adding that repo's required status check — which
#                 CANNOT go org-wide, because a context no CI reports blocks every pull
#                 request in a CI-less repo forever. Contexts in required-checks.json.
#
# The two are additive and the most restrictive wins. Both carry the same rules array,
# from main-ruleset.json, because the org payload is COMPOSED from it rather than copied:
# there is one rules array in this repository, not two that can drift.
#
# A `--verify` that reported only the repository level would read as complete while saying
# nothing about the level that protects everything else, so the org level is always
# reported.
#
# Both levels target `refs/heads/main` and nothing else. Neither must ever grow a tag rule:
# devkit-tag-actions.yml force-pushes the moving `v1` tag on every push touching
# .github/workflows/gco-*.yml, and a tag rule blocking non-fast-forward would break
# reusable-workflow distribution for the whole portfolio.
#
# Usage:
#   ./apply-main-ruleset.sh                 # dry run (default) — show what would change
#   ./apply-main-ruleset.sh --apply         # create or update the rulesets
#   ./apply-main-ruleset.sh --verify        # diff live config against the payload; non-zero on drift
#   ./apply-main-ruleset.sh --wave 1        # omit required status checks (wave 1; repo level only)
#   ./apply-main-ruleset.sh --repo gco-iam  # limit to one repo (repeatable). --apply and --dry-run then
#                                           #   skip the organization level, visibly, rather than mutating
#                                           #   or previewing org-wide config from a single-repo run.
#                                           #   --verify still reports it: it asserts, it does not preview
#   ./apply-main-ruleset.sh --skip-org      # omit the organization level. REFUSED with --verify, which
#                                           #   cannot report completeness while skipping a level
#
set -euo pipefail

OWNER="galanov-and-co"
RULESET_NAME="main"
SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
BASE_PAYLOAD="$SCRIPT_DIR/main-ruleset.json"
CHECKS_MAP="$SCRIPT_DIR/required-checks.json"
ORG_SCOPE="$SCRIPT_DIR/org-scope.json"

MODE="dry-run"
WAVE=2
REPOS=()
SKIP_ORG=0
# Whether --repo was passed, which is NOT the same question as whether REPOS is
# non-empty: REPOS is defaulted from required-checks.json below, so by the time the org
# block runs it always holds five entries. Testing the array made --apply skip the
# organization level on every invocation.
REPO_FILTER=0

while [ $# -gt 0 ]; do
  case "$1" in
    --apply)    MODE="apply" ;;
    --verify)   MODE="verify" ;;
    --dry-run)  MODE="dry-run" ;;
    --wave)     shift; WAVE="${1:?--wave needs 1 or 2}" ;;
    --repo)     shift; REPOS+=("${1:?--repo needs a repo name}"); REPO_FILTER=1 ;;
    --skip-org) SKIP_ORG=1 ;;
    # Bounded by the `set -` line rather than a hardcoded range: the range form meant adding a usage
    # line silently truncated the last one out of --help, and neither bash -n nor shellcheck notices.
    -h|--help)  sed -n '2,/^set -/{/^set -/!p;}' "${BASH_SOURCE[0]}" | sed 's/^# \{0,1\}//'; exit 0 ;;
    *)          echo "unknown argument: $1" >&2; exit 2 ;;
  esac
  shift
done

case "$WAVE" in 1|2) ;; *) echo "--wave must be 1 or 2, got: $WAVE" >&2; exit 2 ;; esac

# A verify that is asked to skip a level cannot report completeness, and exit 0 is what
# CI and humans actually read. Refused rather than downgraded: --verify already fails
# closed with ERROR + rc=1 when the org level is unreadable, so a caller without
# admin:org needs no escape hatch here.
if [ "$MODE" = "verify" ] && [ "$SKIP_ORG" = "1" ]; then
  echo "--verify --skip-org is refused: a verify that omits the organization level cannot report completeness. Drop --skip-org, or use --dry-run --skip-org." >&2
  exit 2
fi

for f in "$BASE_PAYLOAD" "$CHECKS_MAP" "$ORG_SCOPE"; do
  [ -f "$f" ] || { echo "missing payload file: $f" >&2; exit 2; }
done

ORG_RULESET_NAME="$(jq -r '.name' "$ORG_SCOPE" 2>/dev/null || true)"
[ -n "$ORG_RULESET_NAME" ] && [ "$ORG_RULESET_NAME" != "null" ] \
  || { echo "org-scope.json declares no ruleset name" >&2; exit 2; }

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

# The organization payload is DERIVED from the repository payload, never copied: same
# rules array, plus the repository scope and a distinct name. Copying it would let the
# two levels drift silently, which is the failure this composition exists to prevent.
#
# It carries wave 1 unconditionally — `--wave 2` does not reach here. A required status
# check at the org level would name a context that a repository with no CI never reports,
# and a ruleset waiting on a context nothing reports blocks every pull request in that
# repository forever.
compose_org() {
  jq -S --slurpfile scope "$ORG_SCOPE" '
    .name = $scope[0].name
    | .conditions.repository_name = ($scope[0].repository_name)
  ' "$BASE_PAYLOAD"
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
    # The blast radius of an organization ruleset lives in conditions.repository_name,
    # and nothing else in this projection would notice it narrowing: ~ALL quietly
    # becoming a single repository name unprotects every other repository in the org
    # while every other field still matches exactly. `protected` is here for the same
    # reason - it silently restricts the ruleset to repositories that already carry
    # branch protections. On a REPOSITORY ruleset the whole key is absent on both sides,
    # so this projection stays symmetric and is used unchanged at both levels.
    # ONE FALSE-POSITIVE MODE, dormant today and verified absent on all six live rulesets: if GitHub ever
    # starts echoing an empty sibling condition it never asked for - repository_property {include:[],
    # exclude:[]} on a payload that does not use it - every verdict goes red at once. The fix is to prune
    # all-empty siblings. It is NOT to go back to naming the known conditions: that is the obvious repair
    # and it silently reopens the hole where a repository_property block added ALONGSIDE repository_name
    # narrows the blast radius invisibly.
    # NOTE: no apostrophes in this jq program. It is inside a single-quoted shell string,
    # so one would terminate it and the shell would fail to parse the rest of the file.
    repository_include: (.conditions.repository_name.include // []),
    repository_exclude: (.conditions.repository_name.exclude // []),
    repository_protected: (.conditions.repository_name.protected // false),
    # Everything under .conditions that is NOT one of the two shapes above, projected as
    # a residue so that ANY unexpected condition is drift by construction. Naming the
    # known siblings instead (repository_property, repository_id) would close todays hole
    # and reopen it for whatever condition type GitHub ships next - which is exactly how
    # this one appeared. Measured: a repository_property block added ALONGSIDE an
    # untouched repository_name narrows the blast radius while leaving every other
    # projected field byte-identical, so verify printed ok and exited 0.
    other_conditions: (.conditions | del(.ref_name, .repository_name)),
    bypass_actors: [ .bypass_actors[]? | {actor_id, actor_type, bypass_mode} ],
    rule_types: ([ .rules[]?.type ] | sort),
    pull_request: ( [ .rules[]? | select(.type=="pull_request") ] | first | .parameters // null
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
                        automatic_copilot_code_review_enabled:
                          (.automatic_copilot_code_review_enabled // false),
                        dismissal_restriction_enabled:
                          (.dismissal_restriction.enabled // false)
                      } end ),
    # Compared as objects, not bare context strings. `integration_id` unset is the
    # LOOSER state — any actor with `statuses: write` can post a success status
    # under this context — so a value appearing (or a pinned one vanishing) has to
    # be visible here, whichever direction it moves.
    required_checks: ( [ .rules[]? | select(.type=="required_status_checks") ] | first
                       | .parameters.required_status_checks // []
                       | map({context, integration_id: (.integration_id // null)})
                       | sort_by(.context) ),
    strict_checks: ( [ .rules[]? | select(.type=="required_status_checks") ] | first
                     | .parameters.strict_required_status_checks_policy // false ),
    # This script COMPOSES do_not_enforce_on_create, so leaving it out made it the
    # one field the tool writes but cannot verify.
    do_not_enforce_on_create: ( [ .rules[]? | select(.type=="required_status_checks") ] | first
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

# Same pair, one scope up. Kept separate from the repo functions rather than
# parameterised on the URL: the failure messages have to name the ORGANIZATION, because
# an org-level failure is not one repo being unreadable — it is the floor under all of
# them being unverifiable.
org_ruleset_id() {
  local out
  if ! out="$(__RULESET_NAME="$ORG_RULESET_NAME" gh api "orgs/$OWNER/rulesets" \
      --jq '.[] | select(.name == env.__RULESET_NAME) | .id' 2>&1)"; then
    echo "cannot read organization rulesets for $OWNER: $out" >&2
    return 1
  fi
  printf '%s' "$out"
}

live_org_ruleset() {
  local id="${1-}"
  if [ -z "$id" ]; then
    id="$(org_ruleset_id)" || return 1
  fi
  [ -n "$id" ] || return 1
  gh api "orgs/$OWNER/rulesets/$id"
}

rc=0

# The organization level goes FIRST, so its verdict is the first thing read. It is
# reported in every mode; only --skip-org, or --apply narrowed by --repo, omits it, and
# both say so out loud. A silently absent org verdict is the projection-incompleteness
# this level was added to close.
if [ "$SKIP_ORG" = "1" ]; then
  echo "skipped  ORG $OWNER — --skip-org"
elif [ "$MODE" != "verify" ] && [ "$REPO_FILTER" = "1" ]; then
  # Not gated on apply alone: --dry-run is a PREVIEW OF APPLY, so previewing an org
  # change that the matching --apply would then refuse to make is a lie about what the
  # next command does. --verify is different and deliberately still reports the org
  # level: it asserts rather than previews, and the floor is not repo-scoped.
  echo "skipped  ORG $OWNER — --repo restricts this run to repository-level config; re-run without --repo to include the organization ruleset"
else
  org_desired="$(compose_org)"
  org_desired_n="$(printf '%s' "$org_desired" | normalise)"

  if ! org_id="$(org_ruleset_id)"; then
    echo "ERROR  ORG $OWNER — could not read its rulesets (see above)"
    rc=1
  else
    case "$MODE" in
      verify)
        if [ -z "$org_id" ]; then
          echo "DRIFT  ORG $OWNER — no ruleset named '$ORG_RULESET_NAME'"
          rc=1
        elif ! org_live_n="$(live_org_ruleset "$org_id" | normalise)"; then
          echo "ERROR  ORG $OWNER — could not read ruleset $org_id (see above)"
          rc=1
        elif [ "$org_live_n" = "$org_desired_n" ]; then
          echo "ok     ORG $OWNER"
        else
          echo "DRIFT  ORG $OWNER"
          diff <(printf '%s\n' "$org_desired_n") <(printf '%s\n' "$org_live_n") | sed 's/^/       /' || true
          rc=1
        fi
        ;;

      dry-run)
        if [ -z "$org_id" ]; then
          echo "would CREATE  ORG $OWNER (wave 1, $(jq -c '.repository_name.include' "$ORG_SCOPE"))"
        elif ! org_live_n="$(live_org_ruleset "$org_id" | normalise)"; then
          echo "ERROR         ORG $OWNER — could not read ruleset $org_id (see above)"
          rc=1
        elif [ "$org_live_n" = "$org_desired_n" ]; then
          echo "unchanged     ORG $OWNER"
        else
          echo "would UPDATE  ORG $OWNER (ruleset $org_id)"
          diff <(printf '%s\n' "$org_live_n") <(printf '%s\n' "$org_desired_n") | sed 's/^/       /' || true
        fi
        ;;

      apply)
        # Guarded for the same reason the read paths are, and more urgently: this block
        # runs BEFORE the repository loop, so under `set -e` a bare write pipeline that
        # fails takes the whole script down and NONE of the five repositories is applied.
        # Measured against a 403: the entire output was a raw GitHub JSON blob and exit 1,
        # with no line naming the organization and no repository touched. Writing the org
        # ruleset needs `admin:org`, which the repository-level work never did, so a token
        # that is fine for the repos alone reaches this path routinely.
        if [ -z "$org_id" ]; then
          if printf '%s' "$org_desired" | gh api --method POST "orgs/$OWNER/rulesets" \
              --input - >/dev/null; then
            echo "created  ORG $OWNER (wave 1)"
          else
            echo "ERROR    ORG $OWNER — could not create its ruleset (see above)"
            rc=1
          fi
        else
          if printf '%s' "$org_desired" | gh api --method PUT "orgs/$OWNER/rulesets/$org_id" \
              --input - >/dev/null; then
            echo "updated  ORG $OWNER (ruleset $org_id, wave 1)"
          else
            echo "ERROR    ORG $OWNER — could not write ruleset $org_id (see above)"
            rc=1
          fi
        fi
        ;;
    esac
  fi
fi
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
      # Guarded for the same reason every other path here is: an unguarded write under
      # `set -e` aborts the loop, so one repo failing to apply would leave the repos after
      # it in the list silently untouched while the run exits with GitHub raw error JSON
      # as its only diagnostic.
      if [ -z "$id" ]; then
        if printf '%s' "$desired" | gh api --method POST "repos/$OWNER/$repo/rulesets" \
            --input - >/dev/null; then
          echo "created  $repo (wave $WAVE)"
        else
          echo "ERROR    $repo — could not create its ruleset (see above)"
          rc=1
        fi
      else
        if printf '%s' "$desired" | gh api --method PUT "repos/$OWNER/$repo/rulesets/$id" \
            --input - >/dev/null; then
          echo "updated  $repo (ruleset $id, wave $WAVE)"
        else
          echo "ERROR    $repo — could not write ruleset $id (see above)"
          rc=1
        fi
      fi
      # Renovate's non-major group merges through GitHub's native auto-merge (gco-portfolio#236).
      if gh api --method PATCH "repos/$OWNER/$repo" -F allow_auto_merge=true >/dev/null; then
        echo "auto-merge on  $repo"
      else
        echo "ERROR    $repo — could not turn on auto-merge (see above)"
        rc=1
      fi
      ;;
  esac
done

exit $rc
