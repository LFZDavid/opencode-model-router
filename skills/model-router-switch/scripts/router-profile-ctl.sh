#!/usr/bin/env bash
# Wrapper: locate opencode-model-router's router-profile.sh without git clone.
# Search: ${XDG_CACHE_HOME:-$HOME/.cache}/opencode/npm/git-opencode-model-router-*/<slot>/node_modules/opencode-model-router/scripts/router-profile.sh
# Latest numeric slot wins. Fallback ~/work/opencode-model-router only if cache absent.
set -euo pipefail

CACHE_ROOT="${XDG_CACHE_HOME:-$HOME/.cache}/opencode/npm"
FALLBACK="$HOME/work/opencode-model-router/scripts/router-profile.sh"
REL="node_modules/opencode-model-router/scripts/router-profile.sh"

locate_script() {
  local dir slot base best="" best_slot="" candidates slots
  shopt -s nullglob
  candidates=("$CACHE_ROOT"/git-opencode-model-router-*)
  shopt -u nullglob
  for dir in "${candidates[@]}"; do
    [[ -d "$dir" ]] || continue
    shopt -s nullglob
    slots=("$dir"/*)
    shopt -u nullglob
    for slot in "${slots[@]}"; do
      [[ -f "$slot/$REL" ]] || continue
      base="$(basename "$slot")"
      [[ "$base" =~ ^[0-9]+$ ]] || continue
      if [[ -z "$best_slot" ]] || (( 10#$base > 10#$best_slot )); then
        best="$slot/$REL"
        best_slot="$base"
      fi
    done
  done
  if [[ -n "$best" ]]; then
    printf '%s\n' "$best"
    return 0
  fi
  if [[ -f "$FALLBACK" ]]; then
    printf '%s\n' "$FALLBACK"
    return 0
  fi
  return 1
}

if ! SCRIPT="$(locate_script)"; then
  printf 'router-profile-ctl: router-profile.sh not found\n' >&2
  printf '  searched: %s/git-opencode-model-router-*/<slot>/%s\n' "$CACHE_ROOT" "$REL" >&2
  printf '  fallback: %s\n' "$FALLBACK" >&2
  printf 'Hint: ensure the opencode-model-router plugin is installed; do not clone manually.\n' >&2
  exit 127
fi

exec bash "$SCRIPT" "$@"
