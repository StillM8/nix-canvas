#!/usr/bin/env bash
# NixCanvas — isolated Nix executor container.
#
# Your host is never touched: Nix lives only inside this container, its store
# lives in a named podman volume, and the only channel to the host is
# `podman exec` (one command at a time) plus a workspace mount.
#
# Usage:
#   ./scripts/nix-container.sh up      # create + start + warm the store
#   ./scripts/nix-container.sh exec    # run a shell inside
#   ./scripts/nix-container.sh nix ARGS# run nix inside
#   ./scripts/nix-container.sh down    # stop (store volume is kept)
#   ./scripts/nix-container.sh destroy # stop AND delete the store volume
#   ./scripts/nix-container.sh status  # show state
set -euo pipefail

NAME="${NC_NAME:-nixcanvas-nix}"
IMAGE="${NC_IMAGE:-docker.io/nixos/nix:2.35.6}"
VOLUME="${NC_VOLUME:-nixcanvas-nixstore}"
WORKSPACE="${NC_WORKSPACE:-/mnt/ssd256/projects/Nix canvas/nixcanvas}"
NIX_VERSION_EXPECTED="2.35.6"

# Inspection policy (report §3.4 / Appendix D.2):
#   - nix-command, flakes  -> modern CLI
#   - allow-import-from-derivation = false -> inspection never triggers a build
#   - sandbox = true       -> builds stay isolated
NIX_CONFIG_VALUE="experimental-features = nix-command flakes
allow-import-from-derivation = false
sandbox = true"

log() { printf '\033[36m[nixcanvas]\033[0m %s\n' "$*" >&2; }
die() { printf '\033[31m[nixcanvas]\033[0m %s\n' "$*" >&2; exit 1; }

container_exists() { podman container exists "$NAME" 2>/dev/null; }
container_running() { [ "$(podman inspect -f '{{.State.Running}}' "$NAME" 2>/dev/null || echo false)" = "true" ]; }

cmd_up() {
  if container_running; then
    log "container '$NAME' already running"
  else
    if container_exists; then
      log "starting existing container '$NAME'"
      podman start "$NAME" >/dev/null
    else
      command -v podman >/dev/null || die "podman not found"
      log "creating container '$NAME' from $IMAGE"
      podman volume exists "$VOLUME" || podman volume create "$VOLUME" >/dev/null
      podman run -d \
        --name "$NAME" \
        --volume "$VOLUME:/nix" \
        --volume "$WORKSPACE:/workspace" \
        --env "NIX_CONFIG=$NIX_CONFIG_VALUE" \
        --env "HOME=/root" \
        "$IMAGE" \
        sleep infinity >/dev/null
      log "created"
    fi
  fi

  local actual
  actual="$(podman exec "$NAME" nix --version 2>/dev/null | awk '{print $NF}')"
  [ "$actual" = "$NIX_VERSION_EXPECTED" ] || die "expected Nix $NIX_VERSION_EXPECTED, container has ${actual:-unknown}"
  log "Nix $actual confirmed (pinned)"

  log "warming store (fetching pinned nixpkgs nixos-26.11)..."
  podman exec "$NAME" bash -c 'set -e
    cd /workspace/fixtures
    nix flake metadata --no-write-lock-file >/dev/null 2>&1 || true
  ' || true
  log "ready"
}

cmd_down() {
  if container_running; then
    podman stop "$NAME" >/dev/null
    log "stopped '$NAME' (store volume '$VOLUME' kept)"
  else
    log "container '$NAME' not running"
  fi
}

cmd_destroy() {
  podman rm -f "$NAME" >/dev/null 2>&1 || true
  podman volume rm -f "$VOLUME" >/dev/null 2>&1 || true
  log "destroyed container and store volume"
}

cmd_status() {
  echo "container: $NAME"
  echo "  image:   $IMAGE"
  echo "  volume:  $VOLUME"
  echo "  running: $(container_running && echo yes || echo no)"
  if container_running; then
    echo "  nix:     $(podman exec "$NAME" nix --version 2>/dev/null)"
    echo "  store:   $(podman exec "$NAME" sh -c 'ls /nix/store | wc -l' 2>/dev/null) objects"
  fi
}

case "${1:-status}" in
  up) cmd_up ;;
  down) cmd_down ;;
  destroy) cmd_destroy ;;
  status) cmd_status ;;
  exec) shift; podman exec -it "$NAME" bash "${@:-}" ;;
  nix) shift; podman exec "$NAME" nix "$@" ;;
  *) die "unknown command: $1 (use up|down|destroy|status|exec|nix)" ;;
esac
