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
# WHEN IT SKIPS, AND WHY THAT IS NOT A HOLE. A job on a GitHub-hosted runner has no bake: it
# downloads from the real CDN and no coupling exists to violate. The skip condition is
# therefore not "the variable is unset" but "there is no bake here at all" — no browsers path,
# or a path holding no browser directory. A path holding SOME browsers is a baked image, and
# then every component the plan names must be present. That distinction is what stops this
# from reporting on its harness instead of on the artifact: on the fleet the bake is always
# non-empty, so the assertion always has reach.
#
# REFUSING IS THE POINT. A plan that parses to zero components exits non-zero. There is no path
# through this file that reports success without having compared something.

set -euo pipefail

fail() {
    printf '::error::assert-baked-browsers: %s\n' "$*" >&2
    exit 1
}

log() { printf 'assert-baked-browsers: %s\n' "$*"; }

[[ "$#" -eq 1 ]] || fail "usage: assert-baked-browsers.sh <working-directory>"
working_directory="$1"
[[ -d "$working_directory" ]] || fail "no directory at '${working_directory}' - it must be the package whose dependencies are installed"

browsers_path="${PLAYWRIGHT_BROWSERS_PATH:-}"

if [[ -z "$browsers_path" ]]; then
    log "PLAYWRIGHT_BROWSERS_PATH is unset - this runner bakes no browsers, so there is no image pin to be skewed against. Nothing to check."
    exit 0
fi

if [[ ! -d "$browsers_path" ]]; then
    log "PLAYWRIGHT_BROWSERS_PATH=${browsers_path} does not exist - this runner bakes no browsers. Nothing to check."
    exit 0
fi

# A browser directory is `<name with - as _>-<revision>`; `.links` and lock files are not.
# `find -maxdepth 1 -type d` plus the revision suffix is what distinguishes a bake from an
# empty cache directory a hosted runner happens to have created.
baked=()
while IFS= read -r directory; do
    [[ -n "$directory" ]] && baked+=("$directory")
done < <(find "$browsers_path" -mindepth 1 -maxdepth 1 -type d -exec basename {} \; |
    grep -E -- '-[0-9]+$' | sort)

if [[ "${#baked[@]}" -eq 0 ]]; then
    log "PLAYWRIGHT_BROWSERS_PATH=${browsers_path} holds no baked browser directory - this runner bakes no browsers. Nothing to check."
    exit 0
fi

# Playwright's own plan for THIS repository's Playwright. `--dry-run` downloads nothing and
# reaches no network; it prints where the real install WOULD put each component, and because
# PLAYWRIGHT_BROWSERS_PATH is exported those paths are paths into the bake.
#
# `chromium` and not the whole default set, deliberately: the image bakes chromium only, on
# purpose (firefox and webkit would roughly double it), and the image routes a firefox/webkit
# request to its OWN tripwire hostname carrying that message. Widening this would make every
# firefox job fail here with the wrong diagnosis. It matches what the install step below asks
# for, which is the request that has to succeed.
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
    cat >&2 <<'EOF'
assert-baked-browsers:
assert-baked-browsers: This runner image bakes its browsers and routes every Playwright
assert-baked-browsers: download at a `.invalid` tripwire, so there is no CDN fallback: the
assert-baked-browsers: install below would fail with `getaddrinfo ENOTFOUND
assert-baked-browsers: this-repos-chromium-revision-is-not-the-baked-one…`, which reads as a
assert-baked-browsers: DNS fault rather than the version skew it is.
assert-baked-browsers:
assert-baked-browsers: Move gco-infra `docker/gco-runner/Dockerfile` `ARG PLAYWRIGHT_VERSION`
assert-baked-browsers: to this repository's Playwright version, republish the `Runner Image`
assert-baked-browsers: workflow, and re-pin the fleet - or hold this repository's
assert-baked-browsers: `@playwright/test` / `playwright-core` catalog entries until that lands.
EOF
    exit 1
fi

log "OK - the image ships every browser this repository's Playwright needs."
