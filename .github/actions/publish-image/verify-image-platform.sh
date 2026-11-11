#!/usr/bin/env bash
#
# Verify that a published image carries an entry for a required platform.
#
#   usage: verify-image-platform.sh <image-reference> <os/arch>
#
# Called by the publish-image composite once per platform it pushed, and by
# deploy-docker's deploy.sh with the deploy target's own architecture, discovered
# over SSH. It is a separate file so the guard can be exercised against any reference —
# the deploy path only ever hands it one, and a guard that can only be run through
# a real deploy cannot be proved red.
#
# Three properties this file exists to hold:
#
#   1. ARCHITECTURES ARE COUNTED, NOT ENTRIES. A buildx push adds an
#      attestation manifest that the registry reports as platform
#      `unknown/unknown`. An amd64-only image therefore has TWO index entries,
#      exactly like a genuine amd64+arm64 image, so any test on the number of
#      entries passes both. The assertion is on the `os/architecture` values.
#   2. A FAILURE TO READ THE REGISTRY IS NOT A WRONG ARCHITECTURE. An expired
#      login, an absent manifest, a wedged registry, and an index entry carrying
#      no platform at all each mean the image's architecture is UNKNOWN.
#      Reported as their own arms, never as a missing platform — a missing
#      platform blocks the release of a real defect, and the other four are the
#      deploy pipeline being broken. The last of them is the quiet one: jq
#      renders a missing platform object as the literal `null/null` and exits 0,
#      so it reaches the membership test looking exactly like an architecture the
#      image does not publish.
#   3. THE CALL IS BOUNDED IN TIME, TERM THEN KILL. `docker manifest inspect`
#      does not fail when the credential store is wedged, it hangs; and plain
#      `timeout N` does not bound it, because GNU timeout sends TERM and then
#      waits. A hang is not a pass and must not be reachable.
#
set -euo pipefail

IMAGE="${1:-}"
REQUIRED_PLATFORM="${2:-}"

# Bounded at TERM+10s→KILL. See property 3 above.
MANIFEST_TIMEOUT_SECONDS=60
MANIFEST_KILL_AFTER_SECONDS=10

log() { printf 'verify-image-platform: %s\n' "$*"; }

fail() {
  printf '::error::verify-image-platform: %s\n' "$*" >&2
  exit 1
}

# --- Refusals: conditions under which the guard would assert nothing ---------

[ -n "$IMAGE" ] ||
  fail "no image reference was given - the guard would assert nothing"
[ -n "$REQUIRED_PLATFORM" ] ||
  fail "no required platform was given for ${IMAGE:-<no image>} - the guard would assert nothing"
command -v docker >/dev/null 2>&1 ||
  fail "$IMAGE - docker is not installed, so the image's architecture is UNKNOWN, not wrong"
command -v jq >/dev/null 2>&1 ||
  fail "$IMAGE - jq is not installed, so the manifest cannot be read and the image's architecture is UNKNOWN, not wrong"
# GNU coreutils installs as `gtimeout` on a Mac that has it under Homebrew's
# default prefix, and stock macOS has neither. The refusal below stays loud: an
# unbounded call HANGS rather than failing when the credential store is wedged,
# and a hang is not a pass.
if command -v timeout >/dev/null 2>&1; then
  TIMEOUT_BIN=timeout
elif command -v gtimeout >/dev/null 2>&1; then
  TIMEOUT_BIN=gtimeout
else
  fail "$IMAGE - neither timeout(1) nor gtimeout(1) is installed, so the registry call cannot be bounded; an unbounded call hangs rather than failing when the credential store is wedged"
fi

# --- Read the manifest ------------------------------------------------------

MANIFEST_STDERR="$(mktemp)"
trap 'rm -f "$MANIFEST_STDERR"' EXIT INT TERM HUP

set +e
MANIFEST_JSON="$(
  "$TIMEOUT_BIN" -k "$MANIFEST_KILL_AFTER_SECONDS" "$MANIFEST_TIMEOUT_SECONDS" \
    docker manifest inspect --verbose "$IMAGE" 2>"$MANIFEST_STDERR"
)"
INSPECT_STATUS=$?
set -e

REGISTRY_SAID="$(tr '\n' ' ' <"$MANIFEST_STDERR")"

if [ "$INSPECT_STATUS" -ne 0 ]; then
  # 124 = TERM at the deadline; 137 = the KILL that follows it.
  if [ "$INSPECT_STATUS" -eq 124 ] || [ "$INSPECT_STATUS" -eq 137 ]; then
    fail "$IMAGE - TIMEOUT. No answer within ${MANIFEST_TIMEOUT_SECONDS}s, so the registry was not read and the image's architecture is UNKNOWN, not wrong (a blocked credential helper produces exactly this). Registry said: $REGISTRY_SAID"
  fi

  # `unauthorized` (no credential at all) and `denied: denied` (a credential
  # without access) are the same arm in two wordings; both were produced against
  # ghcr.io.
  #
  # Classified BEFORE the absent-manifest arm because an unauthenticated request
  # can answer EITHER way, so the two arms can both be live for one request and
  # the more actionable one must win. ghcr.io is observed answering an
  # unauthenticated request for a non-existent component with `manifest unknown`
  # — it does not uniformly refuse to say whether an image exists. Ordering auth
  # first means a request that is both unauthenticated and pointed at a missing
  # image is reported as the credential problem, which is the one to fix first
  # and the one that would otherwise send an operator hunting a release that was
  # published all along.
  case "$REGISTRY_SAID" in
  *unauthorized* | *denied* | *"authentication required"* | *"no basic auth credentials"*)
    fail "$IMAGE - AUTHENTICATION. The registry refused the credentials, so the image's architecture is UNKNOWN, not wrong. Log in to the registry before deploying. Registry said: $REGISTRY_SAID"
    ;;
  *"manifest unknown"* | *MANIFEST_UNKNOWN* | *"no such manifest"* | *"not found"*)
    fail "$IMAGE - MANIFEST_UNKNOWN. The registry authenticated the request and has no such manifest, so there is nothing to deploy. Registry said: $REGISTRY_SAID"
    ;;
  esac

  fail "$IMAGE - the registry could not be read (docker manifest inspect exited $INSPECT_STATUS), so the image's architecture is UNKNOWN, not wrong. Registry said: $REGISTRY_SAID"
fi

# --- Read the architectures, not the entry count ----------------------------

# `--verbose` reports one object per entry for an index and a single object for a
# plain manifest, each carrying `.Descriptor.platform` — so both shapes are read
# the same way. Variants (`linux/arm64/v8`) compare as their os/arch: a runner
# reports a machine, not a variant.
PLATFORM_QUERY='if type == "array" then . else [.] end | .[] | .Descriptor.platform | "\(.os)/\(.architecture)"'

ALL_PLATFORMS="$(printf '%s' "$MANIFEST_JSON" | jq -r "$PLATFORM_QUERY")" ||
  fail "$IMAGE - the manifest could not be parsed, so the image's architecture is UNKNOWN, not wrong"

RUNNABLE_PLATFORMS=""
ATTESTATION_ENTRIES=0
UNREADABLE_ENTRIES=0
# An index with no entries at all yields an EMPTY string, and a here-document
# feeds even that to `read` as one empty line — which would be counted as an
# unreadable entry and reported as "1 entry/entries" for zero entries. Every
# other case is safe: command substitution strips the trailing newline, so a
# non-empty list produces no phantom line, and jq renders a real entry as at
# minimum the literal `null/null`. The refusal below still fires on the empty
# list, because nothing runnable was collected.
while [ -n "$ALL_PLATFORMS" ] && IFS= read -r platform; do
  case "$platform" in
  # An attestation manifest reports BOTH fields unknown, and this arm is an exact
  # literal rather than a glob — which is what makes the classification
  # order-independent. A glob here (`unknown/*`, `*/unknown`) shadows the arm
  # below it under `case`'s first-match-wins: `null/unknown` and `linux/unknown`
  # both matched it and were counted as attestations, so on the negative side
  # they produced MISSING PLATFORM with no hedge — and a message asserting the
  # entry reported `unknown/unknown` when it had not. Measured before this
  # comment was written.
  unknown/unknown)
    ATTESTATION_ENTRIES=$((ATTESTATION_ENTRIES + 1))
    ;;
  # Anything else missing an os or an architecture is not an architecture the
  # image lacks — it is a manifest this guard could not read. jq does not fail on
  # it: `.Descriptor.platform | "\(.os)/\(.architecture)"` renders a missing
  # object as the literal `null/null` and exits 0. Left in the runnable set it
  # survives every refusal below and is reported as MISSING PLATFORM, sending an
  # operator after a build problem that does not exist. Counted separately
  # instead — half-known is unknown, and unknown is never wrong.
  / | null/* | */null | /* | */ | unknown/* | */unknown)
    UNREADABLE_ENTRIES=$((UNREADABLE_ENTRIES + 1))
    ;;
  *)
    RUNNABLE_PLATFORMS="${RUNNABLE_PLATFORMS}${platform} "
    ;;
  esac
done <<EOF
$ALL_PLATFORMS
EOF

[ -n "$RUNNABLE_PLATFORMS" ] ||
  fail "$IMAGE - UNREADABLE MANIFEST. It carries no runnable platform entry at all ($ATTESTATION_ENTRIES attestation entry/entries, which report platform unknown/unknown and are not runnable platforms; $UNREADABLE_ENTRIES entry/entries whose platform could not be read), so the image's architecture is UNKNOWN, not wrong"

# Membership by equality, one entry at a time. Never `printf … | grep -q`: a
# quiet grep exits on its first match, the producer takes SIGPIPE, and under
# `pipefail` a MATCH is reported as failure.
FOUND=no
for platform in $RUNNABLE_PLATFORMS; do
  if [ "$platform" = "$REQUIRED_PLATFORM" ]; then
    FOUND=yes
  fi
done

PUBLISHED="$(printf '%s' "$RUNNABLE_PLATFORMS" | sed 's/ $//')"
ATTESTATION_NOTE=""
if [ "$ATTESTATION_ENTRIES" -gt 0 ]; then
  ATTESTATION_NOTE=" (plus $ATTESTATION_ENTRIES attestation entry/entries, which report platform unknown/unknown, are not runnable platforms, and are not counted)"
fi

if [ "$FOUND" != yes ]; then
  # A find is definitive whatever else the index holds, so unreadable entries are
  # only decisive on the negative side: with one present, "not among the entries
  # I could read" is not the same claim as "the image does not publish it".
  if [ "$UNREADABLE_ENTRIES" -gt 0 ]; then
    fail "$IMAGE - UNREADABLE MANIFEST. $REQUIRED_PLATFORM is absent from the entries that could be read, but $UNREADABLE_ENTRIES entry/entries carry no platform - so the image's architecture is UNKNOWN, not wrong. Read: $PUBLISHED$ATTESTATION_NOTE"
  fi
  fail "$IMAGE - MISSING PLATFORM $REQUIRED_PLATFORM. The deploy target runs $REQUIRED_PLATFORM and the image does not publish it. Published: $PUBLISHED$ATTESTATION_NOTE"
fi

log "ok $IMAGE publishes $REQUIRED_PLATFORM. Published: $PUBLISHED$ATTESTATION_NOTE"
