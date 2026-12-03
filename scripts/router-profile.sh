#!/usr/bin/env bash
# Switch between model-router configuration profiles.
# Profiles live OUTSIDE this repository and are never committed.
set -euo pipefail

PROFILES_DIR="${MODEL_ROUTER_PROFILES:-$HOME/.config/opencode/model-router.profiles}"
TARGET="${MODEL_ROUTER_CONFIG:-$HOME/.config/opencode/model-router.config.json}"

usage() {
  cat <<'EOF'
Usage: router-profile <name> [--force] | ls | show | --check | --help

  <name>      Activate <profiles>/<name>.json by symlinking it to the active
              config target. Refuses to replace a regular (non-symlink) file
              unless --force is given.
  --force     Allow replacing a regular file at the target path.
  ls          List available profiles, marking the active one.
  show        Show the active profile path and a summary (baseUrl, categories).
  --check     Verify every provider/model#variant ref against
              `opencode api GET /api/model`.
              Exit 0 all valid, 1 missing refs, 2 catalogue unavailable.
  --help      Show this help.

Environment:
  MODEL_ROUTER_PROFILES  Profiles directory (default ~/.config/opencode/model-router.profiles)
  MODEL_ROUTER_CONFIG    Active config path   (default ~/.config/opencode/model-router.config.json)

Profiles contain private URLs (and possibly secret paths). Keep them out of
the repository; only this script and its docs are versioned.
EOF
}

die() { printf 'router-profile: %s\n' "$*" >&2; exit 1; }

list_profiles() {
  local active='' f name base cats
  [[ -L "$TARGET" ]] && active="$(readlink -f "$TARGET" || true)"
  shopt -s nullglob
  local files=("$PROFILES_DIR"/*.json)
  shopt -u nullglob
  if ((${#files[@]} == 0)); then
    printf 'no profiles in %s\n' "$PROFILES_DIR"
    return 0
  fi
  for f in "${files[@]}"; do
    name="$(basename "$f" .json)"
    base="$(jq -r '.classification.baseUrl // "-"' "$f" 2>/dev/null || printf '?')"
    cats="$(jq -r '(.categories // {}) | length' "$f" 2>/dev/null || printf '?')"
    if [[ -n "$active" && "$(readlink -f "$f")" == "$active" ]]; then
      printf '* %-20s %s  categories=%s\n' "$name" "$base" "$cats"
    else
      printf '  %-20s %s  categories=%s\n' "$name" "$base" "$cats"
    fi
  done
}

activate() {
  local force="$1" name="$2" file base
  [[ -n "$name" ]] || die 'missing profile name'
  name="${name%.json}"
  file="$PROFILES_DIR/$name.json"
  [[ -f "$file" ]] || die "profile not found: $file"
  jq empty "$file" 2>/dev/null || die "invalid JSON: $file"

  if [[ -e "$TARGET" && ! -L "$TARGET" && "$force" != 1 ]]; then
    die "target exists and is not a symlink: $TARGET (use --force to replace it)"
  fi
  if [[ -d "$TARGET" && ! -L "$TARGET" ]]; then
    die "target is a directory: $TARGET"
  fi

  mkdir -p "$(dirname "$TARGET")"
  [[ -e "$TARGET" && ! -L "$TARGET" ]] && rm -f "$TARGET"
  ln -sfn "$(readlink -f "$file")" "$TARGET"

  base="$(jq -r '.classification.baseUrl // "-"' "$TARGET")"
  printf 'active profile: %s\n' "$name"
  printf 'config: %s -> %s\n' "$TARGET" "$(readlink -f "$TARGET")"
  printf 'baseUrl: %s\n' "$base"
}

show_active() {
  local real
  [[ -e "$TARGET" ]] || die "no active config at $TARGET"
  real="$(readlink -f "$TARGET")"
  printf 'config: %s\n' "$TARGET"
  printf 'profile: %s\n' "$real"
  jq '{baseUrl:.classification.baseUrl, categories:(.categories|keys), dryRun:.debug.dryRun}' "$real"
}

catalogue() {
  command -v opencode >/dev/null 2>&1 || return 2
  local raw
  raw="$(opencode api GET /api/model 2>/dev/null)" || return 2
  jq -e . >/dev/null 2>&1 <<<"$raw" || return 2
  printf '%s' "$raw"
}

check_refs() {
  local real ref base variant provider model entry variants bad=0 found
  [[ -e "$TARGET" ]] || die "no active config at $TARGET"
  real="$(readlink -f "$TARGET")"

  local raw
  raw="$(catalogue)" || { printf 'catalogue unavailable (opencode api GET /api/model)\n' >&2; exit 2; }

  declare -A models=()
  while IFS=$'\t' read -r entry variants; do
    [[ -n "$entry" ]] && models["$entry"]="$variants"
  done < <(jq -r '(.data // .)[] | "\(.providerID)/\(.modelID // .id)\t\([(.variants // [])[] | if type == "string" then . else .id end] | join(","))"' <<<"$raw")

  while IFS= read -r ref; do
    [[ -n "$ref" ]] || continue
    base="${ref%%#*}"
    variant=''
    [[ "$ref" == *'#'* ]] && variant="${ref#*#}"
    provider="${base%%/*}"
    model="${base#*/}"
    entry="$provider/$model"
    if [[ -z "${models[$entry]+x}" ]]; then
      printf 'MISSING model   %s\n' "$ref"
      bad=$((bad + 1))
    elif [[ -n "$variant" ]]; then
      found=0
      IFS=',' read -ra _vars <<<"${models[$entry]}"
      for v in "${_vars[@]}"; do
        [[ "$v" == "$variant" ]] && found=1 && break
      done
      if ((found == 0)); then
        printf 'MISSING variant %s (available: %s)\n' "$ref" "${models[$entry]:-none}"
        bad=$((bad + 1))
      fi
    fi
  done < <(jq -r '.categories // {} | .[][]? | .[]? | select(type == "string")' "$real" | sort -u)

  if ((bad > 0)); then
    printf '%d invalid ref(s)\n' "$bad" >&2
    return 1
  fi
  printf 'all refs valid\n'
  return 0
}

force=0
args=()
for a in "$@"; do
  case "$a" in
    --force) force=1 ;;
    *) args+=("$a") ;;
  esac
done
cmd="${args[0]:-}"

case "$cmd" in
  ''|--help|-h|help) usage ;;
  ls) list_profiles ;;
  show) show_active ;;
  --check) check_refs ;;
  -*) die "unknown option: $cmd (see --help)" ;;
  *) activate "$force" "$cmd" ;;
esac
