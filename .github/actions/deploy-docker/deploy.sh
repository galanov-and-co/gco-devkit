#!/usr/bin/env bash
#
# The deploy-docker composite's body, in one process so the key's cleanup trap
# spans every later step of the contract.
#
# The order below is the contract, and each step depends on the one above it:
#
#   1. validate the inputs                     — nothing is written before they are known good
#   2. create the mode-0600 key + a trap       — installed BEFORE anything can fail, so every
#                                                exit path removes it, including a failed preflight
#   3. SSH-preflight `uname -m` → a platform   — the deploy target's OWN architecture, read from
#                                                the machine that will run the container, never
#                                                assumed from the runner or from a workflow input
#   4. verify the image publishes that platform
#   5. only then, the deployment SSH
#
# Every input arrives through the environment, set by action.yml from the
# composite's declared inputs. This file adds no input of its own.
#
set -euo pipefail

SCRIPT_DIR="$(CDPATH='' cd -- "$(dirname -- "$0")" && pwd)"

fail() {
  printf '::error::deploy-docker: %s\n' "$*" >&2
  exit 1
}

# --- 1. Validate inputs -----------------------------------------------------

PROJECT_NAME="${PROJECT_NAME:-}"
VERSION="${VERSION:-}"
SSH_HOST="${SSH_HOST:-}"
SSH_USER="${SSH_USER:-}"
SSH_KEY="${SSH_KEY:-}"
GITHUB_REPOSITORY="${GITHUB_REPOSITORY:-}"

if [ -z "$PROJECT_NAME" ] || [ -z "$VERSION" ] || [ -z "$SSH_HOST" ]; then
  fail "Missing required input - project-name, version, and ssh-host must be non-empty"
fi
if [ -z "$SSH_USER" ]; then
  fail "Missing required input - ssh-user must be non-empty"
fi
# Never printed, never echoed: an empty key would otherwise surface as an ssh
# authentication failure against the production VPS, which reads like an outage.
if [ -z "$SSH_KEY" ]; then
  fail "Missing required input - ssh-key is empty"
fi
if [ -z "$GITHUB_REPOSITORY" ]; then
  fail "GITHUB_REPOSITORY is unset - the image reference cannot be derived"
fi

# Defense-in-depth for the remote command and for the image reference.
case "$PROJECT_NAME" in
*[!a-zA-Z0-9._/-]*)
  fail "Invalid characters in project-name - only alphanumeric, hyphens, dots, slashes allowed"
  ;;
esac
case "$VERSION" in
*[!a-zA-Z0-9._-]*)
  fail "Invalid characters in version - only alphanumeric, hyphens, dots allowed"
  ;;
esac

# The reference gco-release-upload-artifacts.yml pushes:
# ghcr.io/{owner}/{repo}/{component}:{version} (portfolio/rules/devops/cicd.md §11).
# Derived from the same two values the remote deploy.sh is handed below, so the
# image checked here and the image deployed there cannot drift apart in component
# or version. What this cannot see is the registry PREFIX the target resolves from
# its own compose environment: if a server were pointed at a different registry,
# the checked reference and the pulled one would differ. §11 fixes that naming,
# and gco-go-deploy.yml's existence check computes the identical reference.
#
# Lowercased because a registry reference must be, and an owner or repository
# name need not be.
IMAGE="ghcr.io/$(printf '%s/%s' "$GITHUB_REPOSITORY" "$PROJECT_NAME" | tr '[:upper:]' '[:lower:]'):${VERSION}"

# --- 2. Key material, and its unconditional cleanup -------------------------

SSH_KEY_FILE="$(mktemp)"
# Installed before the key is written and before any command that can fail, so
# no exit path leaves key material behind: not a failed preflight, not a failed
# manifest check, not a signal.
trap 'rm -f "$SSH_KEY_FILE"' EXIT INT TERM HUP
chmod 600 "$SSH_KEY_FILE"
printf '%s\n' "$SSH_KEY" >"$SSH_KEY_FILE"

ssh_target() {
  ssh -o StrictHostKeyChecking=accept-new \
    -o ConnectTimeout=30 \
    -o LogLevel=ERROR \
    -i "$SSH_KEY_FILE" \
    "$SSH_USER@${SSH_HOST}" \
    "$@"
}

# --- 3. Preflight: the deploy target's own architecture ---------------------

echo "deploy-docker: preflighting $SSH_HOST for its architecture"

set +e
REMOTE_MACHINE="$(ssh_target 'uname -m')"
PREFLIGHT_STATUS=$?
set -e

if [ "$PREFLIGHT_STATUS" -ne 0 ]; then
  fail "PREFLIGHT. $SSH_HOST did not answer 'uname -m' (ssh exited $PREFLIGHT_STATUS) - the deploy target's architecture is UNKNOWN, so nothing was deployed"
fi
REMOTE_MACHINE="$(printf '%s' "$REMOTE_MACHINE" | tr -d '[:space:]')"
if [ -z "$REMOTE_MACHINE" ]; then
  fail "PREFLIGHT. $SSH_HOST answered 'uname -m' with nothing - the deploy target's architecture is UNKNOWN, so nothing was deployed"
fi

# The deploy target is a Linux VPS running docker compose, so the OS half is
# fixed and the machine name is what varies.
case "$REMOTE_MACHINE" in
x86_64 | amd64) TARGET_PLATFORM="linux/amd64" ;;
aarch64 | arm64) TARGET_PLATFORM="linux/arm64" ;;
*)
  fail "PREFLIGHT. $SSH_HOST reports machine '$REMOTE_MACHINE', which maps to no supported deploy platform - the image cannot be checked against it, so nothing was deployed"
  ;;
esac

echo "deploy-docker: $SSH_HOST reports '$REMOTE_MACHINE' -> $TARGET_PLATFORM"

# --- 4. Verify the image publishes that platform ----------------------------

# Authentication is the caller's: it logs in to ghcr.io before invoking this
# action. A missing or refused credential is reported here as its own arm, never
# as a wrong architecture.
bash "$SCRIPT_DIR/../publish-image/verify-image-platform.sh" "$IMAGE" "$TARGET_PLATFORM"

# --- 5. Deploy --------------------------------------------------------------

echo "Deploying $PROJECT_NAME v$VERSION to $SSH_HOST"

ssh_target "deploy.sh '${PROJECT_NAME}' '${VERSION}'"
