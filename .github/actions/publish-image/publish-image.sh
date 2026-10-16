#!/usr/bin/env bash
# The registry half of the publish-image composite (CI/CD Rules §11, R13): the builds are
# docker/build-push-action steps in action.yml, each pushing its platform by digest with no tag;
# this script refuses existing exact tags, tags the platforms and joins them under the exact tag,
# and moves the moving tags onto it.
#
#   publish-image.sh refuse <image> <version> <tag>...   fail naming every exact tag that already exists
#   publish-image.sh join <image> <version> <arch>=<digest>...
#                                tag each digest <version>-<arch>, then push their index as <version>
#                                last, so <version> exists only once every platform is tagged; print
#                                the index's digest
#   publish-image.sh move <image> <digest> <tag>...      point each tag at <digest>, then read each back
#
# Needs a logged-in `docker buildx`.
set -euo pipefail

die() {
  echo "::error::$*" >&2
  exit 1
}

# The digest <ref> resolves to, or nothing when the registry has no such tag. Any other
# failure (auth, network) stops the publish: an unread tag is never taken as absent.
digest_of() {
  local ref=$1 out
  if out=$(docker buildx imagetools inspect "$ref" --format '{{json .Manifest}}' 2>&1); then
    jq -er '.digest' <<<"$out" || die "$ref: no digest in: $out"
  elif grep -qi 'not found' <<<"$out"; then
    return 0
  else
    die "$ref could not be read, so the publish stops: $out"
  fi
}

cmd=${1:-}
shift || true
case "$cmd" in
  refuse)
    image=$1 version=$2
    shift
    existing=()
    for tag in "$@"; do
      d=$(digest_of "$image:$tag")
      if [[ -n "$d" ]]; then existing+=("$image:$tag ($d)"); fi
    done
    if ((${#existing[@]} > 0)); then
      if [[ "${existing[0]}" != "$image:$version "* ]]; then
        die "refusing to publish: $image:$version does not exist, but ${existing[*]} do. An earlier" \
          "publish of $version stopped after tagging its platforms and before joining them under" \
          "$version. An exact tag is never pushed twice, so $version cannot be finished: delete those" \
          "package versions in GHCR (no published $version names them) and re-run, or release a new version."
      fi
      die "refusing to publish: an exact tag is never pushed twice, and these exist: ${existing[*]}"
    fi
    echo "none of these tags exist yet: $*"
    ;;
  join)
    image=$1 tag=$2
    shift 2
    (($# > 0)) || die "join: no per-platform digest given"
    sources=()
    for pair in "$@"; do
      arch=${pair%%=*} d=${pair#*=}
      [[ "$arch" != "$pair" && -n "$arch" && -n "$d" ]] || die "join: give each platform as <arch>=<digest>, got '$pair'"
      # --prefer-index=false: a single manifest is tagged as it is, not wrapped in a new index.
      docker buildx imagetools create --prefer-index=false --tag "$image:$tag-$arch" "$image@$d" >&2
      got=$(digest_of "$image:$tag-$arch")
      [[ "$got" == "$d" ]] || die "$image:$tag-$arch reads ${got:-nothing} after it was tagged, not $d"
      sources+=("$image@$d")
    done
    docker buildx imagetools create --tag "$image:$tag" "${sources[@]}" >&2
    d=$(digest_of "$image:$tag")
    [[ -n "$d" ]] || die "$image:$tag was not found after it was pushed"
    echo "$d"
    ;;
  move)
    image=$1 digest=$2
    shift 2
    for tag in "$@"; do
      docker buildx imagetools create --tag "$image:$tag" "$image@$digest" >&2
      got=$(digest_of "$image:$tag")
      [[ "$got" == "$digest" ]] || die "$image:$tag reads ${got:-nothing} after the move, not $digest"
      echo "$image:$tag -> $digest"
    done
    ;;
  *)
    die "usage: publish-image.sh refuse|join|move ..."
    ;;
esac
