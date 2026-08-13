#!/usr/bin/env bash
#
# Refuse a job whose Playwright wants browser revisions the RUNNER IMAGE did not bake.
#
#   usage: assert-baked-browsers.sh <working-directory>
#
# WHY THIS EXISTS. The `gco-runner` image (gco-infra `docker/gco-runner/Dockerfile`) bakes
# chromium at its own `ARG PLAYWRIGHT_VERSION` into `PLAYWRIGHT_BROWSERS_PATH`, and in the
# same file it points every Playwright download host at a `.invalid` tripwire, deliberately,
# because the real download path HANGS in extraction on that image. So a repository whose
# `@playwright/test` resolves to a version wanting a DIFFERENT chromium revision cannot fall
# back to the CDN — it fails hard. Measured on gco-iam's `Accessibility Tests`, which died at
# this very action's install step with
#
#     getaddrinfo ENOTFOUND
#     this-repos-chromium-revision-is-not-the-baked-one.rebuild-the-gco-runner-image.invalid
#
# fetching chromium 1228 against an image baked at 1217. Before the bake that skew was a slow
# download; now it is a red job several minutes in, whose message reads as a DNS problem.
#
# The image's Playwright pin and every consumer's Playwright pin are therefore COUPLED, and
# nothing declared that coupling. This is the declaration, and it is enforced where — and only
# where — both sides of it exist at the same time: inside the image, on the fleet, in a job
# that has installed its own dependencies.
#
# BOTH SIDES ARE READ OFF THE PRODUCING CONSTRUCT. Nothing here is a version number, a revision
# number, an image tag or a path, restated beside the thing it describes:
#
#   * what the job NEEDS comes from `playwright install --dry-run chromium`, run through the
#     job's own `pnpm exec` — that is Playwright's own plan, printing one `Install location:`
#     per component, the exact output the image's bake reads to decide what to fetch. Asking
#     the installed Playwright is the only thing that cannot disagree with the Playwright that
#     is about to run;
#   * what the image HAS comes from the filesystem at `PLAYWRIGHT_BROWSERS_PATH` — the image's
#     own `ENV`, read from the environment rather than typed here — and from Playwright's own
#     `INSTALLATION_COMPLETE` marker inside each directory, which is the completeness test
#     Playwright itself applies (a directory without it is re-downloaded, which on this image
#     means the tripwire).
#
# So the check has no third copy of the truth to go stale, and it survives a version bump on
# either side with no edit here.
#
# WHEN IT SKIPS, AND WHAT TELLS A SKIP FROM A BROKEN BAKE. A job on a GitHub-hosted runner has
# no bake: it downloads from the real CDN and no coupling exists to violate. But "no bake found"
# is NOT by itself evidence of such a runner. On the fleet the same observation is produced by
# `PLAYWRIGHT_BROWSERS_PATH` unset or empty, by a mount masking the bake path, by the path being
# renamed or swallowed by an ancestor mount, and by a path this process cannot read — and from
# the bake side alone every one of those is indistinguishable from a hosted runner. Skipping on
# that observation is how this guard was measured failing open in the exact scenario it exists
# for.
#
# So the two are separated by a signal only the fleet can carry: A PLAYWRIGHT DOWNLOAD HOST IN
# THE `.invalid` TLD. `.invalid` is reserved by RFC 2606 and resolves nowhere by construction, so
# a runner carrying one has provably no CDN to fall back to. The `gco-runner` image sets exactly
# that — the two read here are `ENV PLAYWRIGHT_DOWNLOAD_HOST` and
# `ENV PLAYWRIGHT_CHROMIUM_DOWNLOAD_HOST`; the image also tripwires firefox and webkit, which
# this file never reads because it plans for chromium only — and a
# GitHub-hosted runner never can. It is read off the environment as a TLD test, never as a copy
# of gco-infra's hostname. Under it, "no bake found" is a REFUSAL, not a skip: whatever this job
# needs it cannot fetch. Without it, the job can download, and there is nothing here to enforce.
#
# THE BOUNDARY, STATED AS IT ACTUALLY IS. This file reports success in exactly two shapes:
#
#   1. every component the plan named is present at the bake path and carries Playwright's
#      completeness marker; or
#   2. there is no bake AND no `.invalid` download host — a runner that can download whatever
#      it lacks.
#
# Everything else exits non-zero: a plan that would not run, a plan parsing to zero components,
# a browsers path that could not be READ (an unreadable path is a failed measurement, never a
# negative result), and any absent-or-empty bake under a tripwire.
#
# What shape 2 does NOT verify is that the reachable host actually serves those revisions — it
# trusts the CDN. A hosted runner whose network is broken still fails at the install step below,
# not here. That is the one success path on which this file has compared nothing, and it is
# admitted deliberately, gated on there being a real download path to fall back to.

set -euo pipefail

fail() {
    printf '::error::assert-baked-browsers: %s\n' "$*" >&2
    exit 1
}

log() { printf 'assert-baked-browsers: %s\n' "$*"; }

[[ "$#" -eq 1 ]] || fail "usage: assert-baked-browsers.sh <working-directory>"
working_directory="$1"
[[ -d "$working_directory" ]] || fail "no directory at '${working_directory}' - it must be the package whose dependencies are installed"

# THE DISCRIMINATOR, DERIVED FROM THE ENV RATHER THAN FROM A COPY OF gco-infra's HOSTNAME.
# A host in the `.invalid` TLD cannot resolve (RFC 2606), so a runner whose Playwright downloads
# are pointed at one has no CDN. Only a tripwired image can be in that state; a GitHub-hosted
# runner never is.
#
# THE TWO VARIABLES ARE ORed, NOT RANKED. This does not model Playwright's own precedence
# between the per-browser host and the generic one: EITHER carrying a `.invalid` host arms the
# guard. Deliberate — the only input the two spellings could disagree on is a mixed pair (one
# `.invalid`, one real), and no runner produces it: the image sets both to `.invalid` hosts and
# a hosted runner sets neither. On a pair nothing produces, erring toward enforcement is the
# safe direction.
tripwire_host=""
for candidate in "${PLAYWRIGHT_CHROMIUM_DOWNLOAD_HOST:-}" "${PLAYWRIGHT_DOWNLOAD_HOST:-}"; do
    [[ -n "$candidate" ]] || continue
    host="${candidate#*://}" # strip any scheme
    host="${host%%/*}"       # strip any path
    host="${host%%:*}"       # strip any port
    host="$(printf '%s' "$host" | tr '[:upper:]' '[:lower:]')"
    # A value the Dockerfile cannot produce, but which must not read as "no tripwire" if some
    # other producer ever does: surrounding whitespace, and the FQDN's trailing root dot.
    host="${host#"${host%%[![:space:]]*}"}"
    host="${host%"${host##*[![:space:]]}"}"
    host="${host%.}"
    # `invalid` bare is the TLD itself, and resolves nowhere for the same reason.
    if [[ "$host" == *.invalid || "$host" == invalid ]]; then
        tripwire_host="$candidate"
        break
    fi
done

# "No bake here" is only a skip on a runner that can still download. Under a `.invalid` download
# host it is the fatal state instead: the job's browsers can come from nowhere else.
no_bake() {
    if [[ -z "$tripwire_host" ]]; then
        log "$1 - and no Playwright download host is in the .invalid TLD, so this runner downloads from a real CDN and carries no bake to be skewed against. Nothing to check."
        exit 0
    fi
    printf '::error::assert-baked-browsers: NO BAKED BROWSERS ON A RUNNER THAT CANNOT DOWNLOAD\n' >&2
    printf 'assert-baked-browsers:   %s\n' "$1" >&2
    printf 'assert-baked-browsers:   Playwright download host: %s\n' "$tripwire_host" >&2
    cat >&2 <<'EOF'
assert-baked-browsers:
assert-baked-browsers: That host is in the `.invalid` TLD, which resolves nowhere by
assert-baked-browsers: construction, so this runner has NO CDN to fall back to and baked
assert-baked-browsers: browsers are the only source there is - but none were found. This is a
assert-baked-browsers: broken runner, not a runner without a bake: the image was replaced by one
assert-baked-browsers: that bakes nothing, a mount masks PLAYWRIGHT_BROWSERS_PATH, or the bake
assert-baked-browsers: sits at a different path than that variable names. Every Playwright job
assert-baked-browsers: on this host will die at its install step with `getaddrinfo ENOTFOUND`.
assert-baked-browsers:
assert-baked-browsers: Recreate the container from a `gco-runner` image that bakes browsers, and
assert-baked-browsers: check that no compose mount target masks PLAYWRIGHT_BROWSERS_PATH.
EOF
    exit 1
}

browsers_path="${PLAYWRIGHT_BROWSERS_PATH:-}"

if [[ -z "$browsers_path" ]]; then
    no_bake "PLAYWRIGHT_BROWSERS_PATH is unset or empty, so no bake path was named"
fi

if [[ ! -d "$browsers_path" ]]; then
    no_bake "PLAYWRIGHT_BROWSERS_PATH=${browsers_path} is not a directory"
fi

# A FAILED READ IS NOT AN EMPTY RESULT. `find` reporting `Permission denied` used to be swallowed
# by the process substitution, and its empty output was then reported as the positive fact "this
# runner bakes no browsers". Its status is captured and refused instead.
#
# Nothing here spells out playwright-core's `${name.replace(/-/g,'_')}-${revision}` directory
# layout: any non-hidden subdirectory counts as a bake. `.links` and Playwright's lock files are
# excluded because they are hidden or not directories, not because of what they are named - so a
# future rename of the components cannot make a populated bake read as an empty one. Which
# components must be PRESENT is decided below, entirely from the paths Playwright itself printed.
listing=""
listing_status=0
listing="$(find "$browsers_path" -mindepth 1 -maxdepth 1 -type d ! -name '.*' -exec basename {} \; 2>&1)" ||
    listing_status=$?
if [[ "$listing_status" -ne 0 ]]; then
    printf '%s\n' "$listing" >&2
    fail "could not read PLAYWRIGHT_BROWSERS_PATH=${browsers_path} (find exited ${listing_status}), so what the image ships could not be measured at all. Refusing rather than reporting an unread directory as empty."
fi

baked=()
while IFS= read -r directory; do
    [[ -n "$directory" ]] && baked+=("$directory")
done < <(printf '%s\n' "$listing" | sort)

# THE BAKE SIDE IS HELD TO THE SAME RULE AS THE PLAN SIDE BELOW: an empty result is a measurement
# that found nothing, and on a runner that cannot download it must refuse rather than pass.
if [[ "${#baked[@]}" -eq 0 ]]; then
    no_bake "PLAYWRIGHT_BROWSERS_PATH=${browsers_path} holds no browser directory"
fi

# Playwright's own plan for THIS repository's Playwright. `--dry-run` downloads nothing and
# reaches no network; it prints where the real install WOULD put each component, and because
# PLAYWRIGHT_BROWSERS_PATH is exported those paths are paths into the bake.
#
# `chromium` and not the whole default set, deliberately: the image bakes chromium only, on
# purpose (firefox and webkit would roughly double it), and the image routes a firefox/webkit
# request to its OWN tripwire hostname carrying that message. Widening this would make every
# firefox job fail here with the wrong diagnosis. It must match what `action.yml`'s install step
# asks for, which is the request that has to succeed — the two browser lists live in separate
# files and `devkit-browser-cache-alignment.unit.test.ts` reads both and refuses a disagreement,
# so widening the install without widening this is a red test rather than a narrowed guard.
plan=""
if ! plan="$(cd "$working_directory" && pnpm exec playwright install --dry-run chromium 2>&1)"; then
    printf '%s\n' "$plan" >&2
    fail "'pnpm exec playwright install --dry-run chromium' failed in '${working_directory}', so what this repository needs could not be derived at all. Dependencies must be installed before this action runs."
fi

required=()
while IFS= read -r location; do
    [[ -n "$location" ]] && required+=("$location")
done < <(printf '%s\n' "$plan" | sed -nE 's/^[[:space:]]*Install location:[[:space:]]+(.+[^[:space:]])[[:space:]]*$/\1/p')

# A DERIVATION THAT CAME BACK EMPTY MUST REFUSE, NOT PASS. If a future Playwright renames or
# drops the `Install location:` line, an empty `required` would make every comparison below
# vacuously true and this guard would go green having measured nothing - the exact shape it
# exists to catch on the version axis.
if [[ "${#required[@]}" -eq 0 ]]; then
    printf '%s\n' "$plan" >&2
    fail "'playwright install --dry-run chromium' named no 'Install location:' - the plan's output shape changed and what this repository needs can no longer be derived. Refusing rather than guessing."
fi

log "browsers path:        ${browsers_path}"
log "image ships:          ${baked[*]}"
log "this repo requires:   ${required[*]}"

missing=()
for location in "${required[@]}"; do
    # Playwright treats a component without this marker as INVALID and re-downloads it, which
    # on this image means the tripwire. So a present-but-unmarked directory is a miss here for
    # exactly the reason it is a miss at run time.
    if [[ ! -d "$location" || ! -e "${location}/INSTALLATION_COMPLETE" ]]; then
        missing+=("$location")
    fi
done

if [[ "${#missing[@]}" -gt 0 ]]; then
    printf '::error::assert-baked-browsers: PLAYWRIGHT / RUNNER-IMAGE SKEW\n' >&2
    printf 'assert-baked-browsers:   this repository requires: %s\n' "${required[*]}" >&2
    printf 'assert-baked-browsers:   the image ships:          %s\n' "${baked[*]}" >&2
    printf 'assert-baked-browsers:   missing from the image:   %s\n' "${missing[*]}" >&2
    if [[ -n "$tripwire_host" ]]; then
        printf 'assert-baked-browsers:\n' >&2
        printf 'assert-baked-browsers: This runner routes Playwright downloads at %s\n' "$tripwire_host" >&2
        cat >&2 <<'EOF'
assert-baked-browsers: - a `.invalid` host that resolves nowhere - so there is no CDN fallback:
assert-baked-browsers: the install below would fail with `getaddrinfo ENOTFOUND`, which reads as
assert-baked-browsers: a DNS fault rather than the version skew it is.
EOF
    fi
    cat >&2 <<'EOF'
assert-baked-browsers:
assert-baked-browsers: The OLDER side is the one that moves, and the image always lands first.
assert-baked-browsers:
assert-baked-browsers: If this repository is BEHIND the image (the image was bumped, this
assert-baked-browsers: repository's catalog was held): move this repository's `@playwright/test`
assert-baked-browsers: and `playwright-core` catalog entries to the image's Playwright version.
assert-baked-browsers:
assert-baked-browsers: If this repository is AHEAD of the image (the catalog was bumped, the
assert-baked-browsers: image was not rebuilt): move gco-infra `docker/gco-runner/Dockerfile`
assert-baked-browsers: `ARG PLAYWRIGHT_VERSION` to this repository's Playwright version,
assert-baked-browsers: republish the `Runner Image` workflow and re-pin the fleet - or hold
assert-baked-browsers: this repository's catalog entries until that lands.
EOF
    exit 1
fi

log "OK - the image ships every browser this repository's Playwright needs."
