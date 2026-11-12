#!/usr/bin/env bash
# ONE-OFF (hub host plan 41.6, R13's "Phase 17" limb): tag the untagged parts of one GHCR package's
# releases, so that only true orphans stay untagged and the GHCR cleanup's tag rule covers the parts of
# a dropped release. A follow-up pull request deletes this script and the workflow that runs it once the
# retag has run. The same file, byte for byte, serves gco-infra (gco-runner) and gco-devkit (vrt-runner).
#
#   ghcr-retag-parts.sh <org> <package> [--apply]
#
# For every exact release tag of the package that names an index (RELEASE_TAG of gco-infra's GHCR cleanup,
# scripts/ghcr_cleanup.py, copied below: `1.2.3`, `v1.2.3`, `deployer-v1.2.3`, gco-runner's `v1-<revision>`;
# never a moving tag such as `v1`, a `fixture-*` tag or a per-platform tag), each manifest the index
# references gets a tag:
#
#   a platform image      <tag>-<arch>                   e.g. v1-<rev>-arm64, as publish-image names it
#   a build attestation   <tag>-<arch>-attestation       the arch of the image it attests
#                         (annotation vnd.docker.reference.type = attestation-manifest, platform unknown)
#
# The manifest's own bytes are PUT under the new tag, so its digest cannot change; the bytes are hashed
# against the digest before the PUT and the tag is read back after it. A part whose platform carries a
# variant (e.g. arm64/v8) stops the run naming the tag and the digest: publish-image names no variant, so
# no tag for it would match a release's per-platform tags. Every target is planned before
# anything is written: a target tag that exists at another digest refuses the whole run, nothing written;
# one that exists at the same digest is skipped. Without --apply (the default) it plans, prints and
# writes nothing, asking the registry for pull scope only.
#
# Env: GHCR_TOKEN, the run's own GITHUB_TOKEN (`packages: write` for --apply); REGISTRY, default
# https://ghcr.io (a test points it at a fake). Prints one line per target tag; never a token.
# Exit 0 done; 1 a refusal or a failed call; 2 a usage error.
set -euo pipefail

die() {
  echo "::error::$*" >&2
  exit 1
}

usage() {
  echo "usage: ghcr-retag-parts.sh <org> <package> [--apply]" >&2
  exit 2
}

(($# == 2 || $# == 3)) || usage
org=$1 package=$2 apply=false
if (($# == 3)); then
  [[ "$3" == --apply ]] || usage
  apply=true
fi
[[ -n "${GHCR_TOKEN:-}" ]] || die "GHCR_TOKEN is not set; nothing was read"
registry=${REGISTRY:-https://ghcr.io}
repo="$org/$package"

INDEX_TYPES='application/vnd.oci.image.index.v1+json application/vnd.docker.distribution.manifest.list.v2+json'
ACCEPT='application/vnd.oci.image.index.v1+json, application/vnd.docker.distribution.manifest.list.v2+json, application/vnd.oci.image.manifest.v1+json, application/vnd.docker.distribution.manifest.v2+json'
RELEASE='^([a-z][a-z0-9-]*-)?v?[0-9]+\.[0-9]+\.[0-9]+([-+][0-9A-Za-z.+-]+)?$|^v[0-9]+-[0-9a-f]{7,40}$'

work=$(mktemp -d)
trap 'rm -rf "$work"' EXIT
umask 077

sha256() {
  if command -v sha256sum >/dev/null; then sha256sum "$1" | cut -d' ' -f1; else shasum -a 256 "$1" | cut -d' ' -f1; fi
}

# The credential travels in curl config files, never on a command line.
printf 'user = "x:%s"\n' "$GHCR_TOKEN" >"$work/basic"
scope="repository:$repo:pull"
[[ "$apply" == true ]] && scope+=",push"
status=$(curl -sS --max-time 60 -K "$work/basic" -o "$work/token.json" -w '%{http_code}' \
  "$registry/token?service=ghcr.io&scope=$scope")
[[ "$status" == 200 ]] || die "the registry token for $repo ($scope): HTTP $status"
bearer=$(jq -er '.token' "$work/token.json") || die "the registry token for $repo: no token in the answer"
printf 'header = "Authorization: Bearer %s"\n' "$bearer" >"$work/bearer"
rm -f "$work/basic" "$work/token.json"

# call <method> <url> [curl args...]: the body to $work/body, the headers to $work/headers; prints the status.
call() {
  local method=$1 url=$2
  shift 2
  curl -sS --max-time 60 -K "$work/bearer" -X "$method" -o "$work/body" -D "$work/headers" \
    -w '%{http_code}' "$@" "$url"
}

header() {
  tr -d '\r' <"$work/headers" | awk -v name="$1" 'tolower($1) == tolower(name ":") { print $2 }' | tail -n1
}

# The digest a tag resolves to, or nothing when the registry has no such tag. Any other answer stops the run:
# an unread tag is never taken as absent.
digest_of() {
  local status
  status=$(call GET "$registry/v2/$repo/manifests/$1" -H "Accept: $ACCEPT")
  case "$status" in
    200)
      local found
      found=$(header docker-content-digest)
      [[ -n "$found" ]] || die "$repo:$1 answered 200 with no Docker-Content-Digest; an unread digest is never taken as absent"
      echo "$found"
      ;;
    404) ;;
    *) die "$repo:$1 could not be read: HTTP $status" ;;
  esac
}

exact() {
  [[ "$1" =~ $RELEASE ]] && [[ "$1" != fixture-* ]] && ! [[ "$1" =~ -(amd64|arm64)(v[0-9]+)?$|-attestation$ ]]
}

status=$(call GET "$registry/v2/$repo/tags/list?n=10000")
[[ "$status" == 200 ]] || die "the tags of $repo: HTTP $status"
[[ -z "$(header link)" ]] || die "the tags of $repo came back paginated; this one-off reads one page only"
jq -r '.tags // [] | .[]' "$work/body" | LC_ALL=C sort >"$work/tags"

# Plan: target <tab> digest <tab> media type, one row per part, from every exact tag naming an index.
: >"$work/plan"
while read -r tag; do
  exact "$tag" || continue
  status=$(call GET "$registry/v2/$repo/manifests/$tag" -H "Accept: $ACCEPT")
  [[ "$status" == 200 ]] || die "$repo:$tag could not be read: HTTP $status"
  type=$(jq -r '.mediaType // ""' "$work/body")
  [[ " $INDEX_TYPES " == *" $type "* ]] || continue
  jq -r --arg tag "$tag" '
    .manifests as $all
    | def arch($p; $digest):
        if ($p.variant // "") != "" then
          error("refusing: \($tag): part \($digest) is \($p.architecture)/\($p.variant); a platform variant has no per-platform tag name")
        else ($p.architecture // "") end;
      .manifests[]
    | if (.annotations // {})["vnd.docker.reference.type"] == "attestation-manifest" then
        (.annotations["vnd.docker.reference.digest"]) as $ref
        | ([$all[] | select(.digest == $ref) | arch(.platform // {}; .digest)] | first // "") as $a
        | if $a == "" or $a == "unknown" then error("\($tag): attestation \(.digest) attests nothing in the index")
          else "\($tag)-\($a)-attestation\t\(.digest)\t\(.mediaType)" end
      elif ((.platform // {}).architecture // "unknown") == "unknown" then
        error("\($tag): part \(.digest) names no platform and is no attestation")
      else "\($tag)-\(arch(.platform; .digest))\t\(.digest)\t\(.mediaType)" end
  ' "$work/body" >>"$work/plan" || die "$repo:$tag: an index part this one-off cannot name"
done <"$work/tags"
LC_ALL=C sort -u -o "$work/plan" "$work/plan"
dupes=$(cut -f1 "$work/plan" | uniq -d)
[[ -z "$dupes" ]] || die "refusing: these tags would name two different parts: ${dupes//$'\n'/ }"

# Read every target before writing any: a target at another digest refuses the run with nothing written.
refused=0
: >"$work/todo"
while IFS=$'\t' read -r target digest type; do
  current=$(digest_of "$target")
  if [[ -z "$current" ]]; then
    printf '%s\t%s\t%s\n' "$target" "$digest" "$type" >>"$work/todo"
  elif [[ "$current" == "$digest" ]]; then
    echo "already $repo:$target $digest"
  else
    echo "::error::refusing: $repo:$target exists at $current, not at the part $digest" >&2
    refused=1
  fi
done <"$work/plan"
((refused == 0)) || die "refused: nothing was written to $repo"

written=0
while IFS=$'\t' read -r target digest type; do
  if [[ "$apply" != true ]]; then
    echo "would tag $repo:$target $digest"
    continue
  fi
  status=$(call GET "$registry/v2/$repo/manifests/$digest" -H "Accept: $type")
  [[ "$status" == 200 ]] || die "$repo@$digest could not be read: HTTP $status"
  cp "$work/body" "$work/part"
  [[ "sha256:$(sha256 "$work/part")" == "$digest" ]] || die "$repo@$digest: the bytes read do not hash to it"
  status=$(call PUT "$registry/v2/$repo/manifests/$target" -H "Content-Type: $type" --data-binary "@$work/part")
  [[ "$status" == 201 ]] || die "PUT $repo:$target: HTTP $status"
  got=$(digest_of "$target")
  [[ "$got" == "$digest" ]] || die "$repo:$target reads ${got:-nothing} after the PUT, not $digest"
  echo "tagged $repo:$target $digest"
  written=$((written + 1))
done <"$work/todo"

if [[ "$apply" == true ]]; then
  echo "$repo: $written tag(s) written, $(($(wc -l <"$work/plan") - $(wc -l <"$work/todo"))) already in place."
else
  echo "$repo: a dry run; $(wc -l <"$work/todo" | tr -d ' ') tag(s) would be written, nothing was."
fi
