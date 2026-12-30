#!/usr/bin/env bash
# Switch between model-router configuration profiles.
# Profiles live OUTSIDE this repository and are never committed.
set -euo pipefail

PROFILES_DIR="${MODEL_ROUTER_PROFILES:-$HOME/.config/opencode/model-router.profiles}"
TARGET="${MODEL_ROUTER_CONFIG:-$HOME/.config/opencode/model-router.config.json}"

usage() {
  cat <<'EOF'
router-profile — switch model-router configuration profiles

Usage:
  router-profile ls                 list profiles, mark active
  router-profile <name>             activate <profiles>/<name>.json
  router-profile <name> --force     overwrite a regular file at the target path
  router-profile show               show active profile summary
  router-profile --check            validate refs/variants (categories + roles) and agent role names against the live registry
  router-profile --help | -h        this help

Paths:
  profiles  ${MODEL_ROUTER_PROFILES:-$HOME/.config/opencode/model-router.profiles}
  target    ${MODEL_ROUTER_CONFIG:-$HOME/.config/opencode/model-router.config.json}

Inheritance:
  A profile may set "extends": "base.json" (relative, or ~/...). Base is deep-merged
  underneath the profile; arrays are replaced. Effective config is used by show/--check.

Exit codes:
  0 ok   1 invalid/missing ref   2 registry unavailable   64 usage error
EOF
}

die() { printf 'router-profile: %s\n' "$*" >&2; exit 1; }

# Resolve an `extends` value: leading ~/ → $HOME, relative → real profile directory.
# The declaring file is canonicalised first (realpath follows symlinks): the active
# config is a symlink to the profile, so `../` must resolve from the profile's real
# location, not from the symlink's directory.
resolve_extends_path() {
  local value="$1" file="$2" real
  real="$(realpath -m -- "$file" 2>/dev/null || printf '%s' "$file")"
  if [[ "$value" == '~'* ]]; then
    value="$HOME${value:1}"
  fi
  if [[ "$value" != /* ]]; then
    value="$(dirname "$real")/$value"
  fi
  realpath -m -- "$value" 2>/dev/null || printf '%s\n' "$value"
}

# Print the effective config: profile merged over its `extends` base when present.
# Usage: merged_config [profile-file] (default: active TARGET).
merged_config() {
  local file="${1:-$TARGET}" real extends base
  [[ -e "$file" ]] || return 1
  real="$(readlink -f "$file")" || real="$file"
  extends="$(jq -r '.extends // empty' "$real" 2>/dev/null || true)"
  if [[ -z "$extends" ]]; then
    jq . "$real"
    return 0
  fi
  base="$(resolve_extends_path "$extends" "$real")"
  [[ -f "$base" ]] || return 1
  jq -s '.[0] * .[1]' "$base" "$real"
}

list_profiles() {
  local active='' f name base cats merged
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
    if merged="$(merged_config "$f")"; then
      base="$(jq -r '.classification.baseUrl // "-"' <<<"$merged" 2>/dev/null || printf '?')"
      cats="$(jq -r '(.categories // {}) | length' <<<"$merged" 2>/dev/null || printf '?')"
    else
      base='extends?'
      cats='?'
    fi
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

  base="$(merged_config | jq -r '.classification.baseUrl // "-"' 2>/dev/null || printf '%s' '-')"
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
  merged_config | jq '{baseUrl:.classification.baseUrl, categories:(.categories|keys), dryRun:.debug.dryRun}'
}

catalogue() {
  command -v opencode >/dev/null 2>&1 || return 2
  local raw n
  raw="$(opencode api GET /api/model 2>/dev/null)" || return 2
  n="$(jq -r 'if type=="array" then length elif (.data|type)=="array" then (.data|length) else 0 end' <<<"$raw" 2>/dev/null)" || return 2
  [[ "$n" =~ ^[0-9]+$ ]] && ((n > 0)) || return 2
  printf '%s' "$raw"
}

check_refs() {
  local ref base variant provider model entry variants bad=0 found merged
  [[ -e "$TARGET" ]] || die "no active config at $TARGET"
  merged="$(merged_config)" || die "cannot resolve active config (missing extends base?)"

  local raw
  raw="$(catalogue)" || { printf 'catalogue unavailable (opencode api GET /api/model)\n' >&2; exit 2; }

  declare -A models=()
  while IFS=$'\t' read -r entry variants; do
    [[ -n "$entry" ]] && models["$entry"]="$variants"
  done < <(jq -r '(if type=="array" then . elif (.data|type)=="array" then .data else [] end)[] | "\(.providerID)/\(.modelID // .id)\t\([(.variants // [])[] | if type == "string" then . else .id end] | join(","))"' <<<"$raw")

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
  done < <(
    {
      jq -r '.categories // {} | .[][]? | .[]? | select(type == "string")' <<<"$merged"
      jq -r '.roles // {} | to_entries[] | select(.value | type == "string") | .value' <<<"$merged"
    } | sort -u
  )

  declare -A roles=()
  while IFS= read -r role; do
    [[ -n "$role" ]] && roles["$role"]=1
  done < <(jq -r '(.roles // {}) | keys[]' <<<"$merged")

  while IFS=$'\t' read -r rname rtype rval; do
    [[ -n "$rname" ]] || continue
    if [[ "$rtype" != "string" || -z "$rval" ]]; then
      printf 'INVALID role    %s -> %s (role must be a non-empty string)\n' "$rname" "${rval:-<empty>}"
      bad=$((bad + 1))
    fi
  done < <(jq -r '.roles // {} | to_entries[] | [.key, (.value | type), (.value | tostring)] | @tsv' <<<"$merged")

  while IFS=$'\t' read -r agent vtype role; do
    [[ -n "$agent" ]] || continue
    if [[ "$vtype" != "string" || -z "$role" ]]; then
      printf 'INVALID role    %s -> %s (non-string role name)\n' "$agent" "$role"
      bad=$((bad + 1))
    elif [[ -z "${roles[$role]+x}" ]]; then
      printf 'MISSING role    %s -> %s\n' "$agent" "$role"
      bad=$((bad + 1))
    fi
  done < <(jq -r '.agents // {} | to_entries[] | [.key, (.value | type), (.value | tostring)] | @tsv' <<<"$merged")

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
  --help|-h|help) usage ;;
  '') usage >&2; exit 64 ;;
  ls) list_profiles ;;
  show) show_active ;;
  --check) check_refs ;;
  -*) die "unknown option: $cmd (see --help)" ;;
  *) activate "$force" "$cmd" ;;
esac
