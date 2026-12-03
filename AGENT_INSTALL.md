# AGENT_INSTALL — install and configure `opencode-model-router` on a user machine

Instructions for an **AI agent** installing this plugin on someone else's machine. The only human input is the Laya server URL and, if the server requires one, the token.

Follow the steps in order. Do not skip the diagnostics. Do not improvise paths or key names.

---

## 0. Hard rules

1. **Never print, echo, log, or return a secret.** No `cat`/`echo`/`printenv` on the token file; no token in a command line, JSON file, debug log, commit, or chat message. Report only `present` / `absent` and the file path.
2. **Never modify another plugin's entry and never touch unrelated config.** Only the `plugins` array entry for this plugin, the router config file, and the token file.
3. **Never `git clone`** for a GitHub install. OpenCode fetches the package itself.
4. **Never declare the plugin twice.** A second declaration (same `plugins` entry twice, or a `plugins` entry plus a copy in `<config>/plugins/opencode-model-router/`) makes OpenCode fail with `Duplicate plugin ID`.
5. **Never write a token into `opencode.json`.** Use `tokenFile`, `tokenEnv`, or `{file:...}` (step 4).
6. **No commit, no `git push`.** This guide is a local install only.
7. Dev log files (`debug.log`, `audit.jsonl`) may contain prompt excerpts and audit hashes — never commit them; they are already in `.gitignore`.

---

## 1. Prerequisites and diagnostics

### 1.1 Check the OpenCode version

```bash
opencode --version
```

This plugin is an **OpenCode V2** plugin (`define({ id, effect })`). Required: major version **2 or newer**. On `v1.x`, **STOP** and report `incompatible OpenCode version: <version>, need v2+`. Do not attempt the install.

### 1.2 Locate the global config file

```bash
CONFIG_DIR="${XDG_CONFIG_HOME:-$HOME/.config}/opencode"
CONFIG="$CONFIG_DIR/opencode.json"
[ -f "$CONFIG" ] || CONFIG="$CONFIG_DIR/opencode.jsonc"
printf '%s\n' "$CONFIG"
[ -f "$CONFIG" ] && echo "config: present" || echo "config: absent"
```

- If **present**: edit that exact file; never create a second global config file beside it.
- If **absent**: create `"$CONFIG_DIR/opencode.json"` containing `{}` before step 2:
  ```bash
  install -d -m 700 "$CONFIG_DIR"
  printf '{}\n' > "$CONFIG"
  ```

The plugin's own user config lives at `"$CONFIG_DIR/model-router.config.json"` (step 3). It is separate from `opencode.json`.

### 1.3 Detect an existing declaration (idempotency)

```bash
jq -r '[.plugins[]? | (if type == "string" then . else .package end)]
       | map(select(test("opencode-model-router"))) | length' "$CONFIG"
```

- `0` → continue to step 2.
- `1` → **already installed**. Skip step 2, go to step 3.
- `2` or more → duplicate. Remove all but one entry (keep the one with the highest pinned tag), then re-run this check until it returns `1`.

Also check for an auto-scanned copy that would collide with a `plugins` entry:

```bash
ls -d "$CONFIG_DIR/plugins/opencode-model-router" 2>/dev/null && echo "AUTO-SCANNED COPY PRESENT"
```

If that directory exists **and** the check above returned `1`, delete the auto-scanned copy (or the `plugins` entry — never both) so exactly one install remains.

---

## 2. Installation

### 2.1 Add the plugin entry

Preferred, unpinned (follows `master`, picks up fixes on reload; the `main` ref does not exist in this repo and fails to resolve):

```bash
opencode plugin add 'github:LFZDavid/opencode-model-router#master'
```

Frozen version (recommended for a user machine — resolve the latest released tag first):

```bash
TAG=$(git ls-remote --tags https://github.com/LFZDavid/opencode-model-router.git \
      | awk -F/ '{print $NF}' | grep -E '^v[0-9]+\.[0-9]+\.[0-9]+$' | sort -V | tail -1)
printf 'pin: %s\n' "$TAG"
opencode plugin add "github:LFZDavid/opencode-model-router#$TAG"
```

If `git` is unavailable for the tag lookup, use `#master` instead. If the CLI is unavailable, add the entry by hand — the global config key is **`plugins`** (array), each entry a string or `{ "package": ..., "options": {...} }`:

```json
{
  "plugins": ["github:LFZDavid/opencode-model-router#vX.Y.Z"]
}
```

Do not create a parallel `plugin` key. Do not add `options` unless step 4 needs them.

### 2.2 Validate the JSON

```bash
jq empty "$CONFIG" && echo "JSON OK"
```

`JSON OK` means valid. Any error → fix the syntax, re-run.

### 2.3 Confirm how the package is fetched

OpenCode downloads the GitHub package into its cache; **no `git clone`** and no local checkout is needed:

```bash
ls -d ~/.cache/opencode/npm/git-opencode-model-router-* 2>/dev/null
```

A directory must appear after the first load. Different versions get different cache directories. Nothing in that cache must be edited: edits are lost on version change.

### 2.4 Reload

Hot reload of the config is normally enough. If the plugin does not appear in the next steps:

```bash
opencode service restart
```

Then:

```bash
opencode plugin list | grep -i model-router
```

Expected: one line naming `opencode-model-router`. Zero lines → go to step 6 (troubleshooting).

---

## 3. User configuration (categories)

### 3.1 Create the user config from the shipped example

`config.json` is shipped inside the installed package. Copy it out of the cache; never edit the cached copy:

```bash
CONFIG_DIR="${XDG_CONFIG_HOME:-$HOME/.config}/opencode"
SRC=$(ls -d ~/.cache/opencode/npm/git-opencode-model-router-* 2>/dev/null | sort | tail -1)
test -n "$SRC" && cp "$SRC/config.json" "$CONFIG_DIR/model-router.config.json"
jq empty "$CONFIG_DIR/model-router.config.json" && echo "CONFIG OK"
```

Target path (mandatory): `~/.config/opencode/model-router.config.json` — or `$XDG_CONFIG_HOME/opencode/model-router.config.json` when `XDG_CONFIG_HOME` is set. This file survives plugin updates.

Resolution order, first match wins: `options.configPath` → `MODEL_ROUTER_CONFIG` → `config.local.json` (package dir) → user config (above) → shipped `config.json`.

If the file already exists, **do not overwrite it**. Inspect it and only fix invalid refs (`jq . "$CONFIG_DIR/model-router.config.json"`).

### 3.2 List the models actually available

```bash
opencode api GET /api/model | jq -r '(.data // .)[] | "\(.providerID)/\(.modelID // .id)\(if ((.variants // []) | length) > 0 then "#" + ([((.variants // [])[]) | if type == "string" then . else .id end] | join(",")) else "" end)"'
```

Run it where the OpenCode server is reachable; if `data` is empty, re-run once or from the user's project directory. Use **only** `provider/model` pairs printed by this command, and only variants listed after `#`. A ref absent from this registry is rejected at runtime (`not in registry`) and routed around.

### 3.3 Replace the `your-provider/...` refs

`categories` is `{ [category]: { [level]: string[] } }` with levels `economy`, `balanced`, `premium`. Ref format: `provider/model` or `provider/model#variant`.

**There is no automatic mode.** The plugin never invents categories, levels, or models. If `categories` is missing or all refs are invalid, nothing is routed (fail-open: the delegation keeps the caller's model).

Rules:

1. Keep or delete the example categories (`code`, `vision`, `default`) — but keep at least `default`.
2. `defaultCategory` must name an existing category (default `"default"`); its `balanced` list is the last-resort candidate.
3. `vision` requires a genuinely multimodal model; drop the category if the user has none.
4. Every list must contain at least one ref verified in step 3.2.
5. Optional: `rules.strong` / `rules.weak` map a category to prompt keywords (case-insensitive substring, object key order = priority). Leave `{}` to disable.

Minimal valid shape:

```json
{
  "enabled": true,
  "defaultCategory": "default",
  "categories": {
    "code":    { "economy": ["<p>/<m>#low"], "balanced": ["<p>/<m>#medium"], "premium": ["<p>/<m>#high"] },
    "default": { "balanced": ["<p>/<m>#medium"] }
  },
  "rules": { "strong": {}, "weak": {} }
}
```

### 3.4 Validate

```bash
jq empty "$CONFIG_DIR/model-router.config.json" && echo "CONFIG OK"
chmod 600 "$CONFIG_DIR/model-router.config.json"
```

### 3.5 Switching between configurations (optional)

To keep several configs, store each one as a profile in `~/.config/opencode/model-router.profiles/<name>.json` and use `scripts/router-profile.sh` from the package checkout:

```bash
PROFILES="$HOME/.config/opencode/model-router.profiles"
mkdir -p "$PROFILES"
cp "$CONFIG_DIR/model-router.config.json" "$PROFILES/work.json"
scripts/router-profile.sh ls        # * marks the active profile
scripts/router-profile.sh work      # symlink it to the active config path
scripts/router-profile.sh --check   # 0 valid, 1 missing ref, 2 no catalogue
```

The plugin re-reads the config on every delegation, so no restart is needed. **Profiles are private (URLs, secret paths) and live outside the repository — never commit them.** Override locations with `MODEL_ROUTER_PROFILES` and `MODEL_ROUTER_CONFIG`.

A `github:` install does not ship `scripts/`. Use the native tool instead (`action=ls`, `action=switch name=<slug>`, `action=show`); it applies the same precedence, refuses a regular file at the target path unless `force=true`, and `show` never returns auth/token fields.

### 3.6 Recommended: base + profile (`extends`)

For a full placeholder-only walkthrough (prerequisites, base file, first profile, activation, verification, switching, troubleshooting), see [`docs/GUIDE.md`](docs/GUIDE.md).

Recommended when you run **several machines or several Laya servers**: keep the infrastructure once per host and switch only the distribution. Ships as [`examples/base.example.json`](examples/base.example.json) and [`examples/profile.example.json`](examples/profile.example.json) (placeholders only). Store a base next to the profiles and let each profile inherit it:

```bash
PROFILES="$HOME/.config/opencode/model-router.profiles"
BASE="$(dirname "$PROFILES")/router.base.json"
cp "$CONFIG_DIR/model-router.config.json" "$BASE"   # base: classification/audit/debug
# remove categories/rules from $BASE, then in each profile add:
#   "extends": "../router.base.json"
```

The plugin resolves `extends` relative to the profile, merges the base underneath (objects recursive, **arrays replaced**), follows chains up to depth 3 and fails open (keeps the profile alone) on a cycle or a missing base. `scripts/router-profile.sh ls`, `show` and `--check` operate on the merged config.

---

## 4. Laya authentication

### 4.1 Fill the `classification` block

Edit `"$CONFIG_DIR/model-router.config.json"`:

```json
{
  "classification": {
    "provider": "laya",
    "baseUrl": "<LAYA_SERVER_ORIGIN>",
    "path": "/v1/systemone",
    "timeoutMs": 5000,
    "minConfidence": 0.65,
    "levelMinConfidence": 0.5,
    "cacheTtlMs": 300000,
    "auth": { "type": "bearer", "tokenFile": "~/.config/opencode/secrets/laya_api_key" }
  }
}
```

- `baseUrl`: scheme + host + optional port, no trailing `/`, no path (the plugin strips one trailing `/`). Empty → Laya is skipped.
- `path`: keep `"/v1/systemone"` unless the server says otherwise.
- `timeoutMs`: 5000 is the shipped value; raise to `8000` on a slow link.
- `provider` must be exactly `"laya"`, otherwise Laya and the fallback classifier are both skipped.
- Fallback `maxTokens`: reasoning models need headroom — use 300 or more. A tight budget is consumed by `reasoning_content`, leaving `content` empty with `finish_reason=length`.

Auth, pick **one** — precedence is `options.token` → `auth.tokenFile` → `auth.tokenEnv` → none:

| Method | Where | Config value | Use when |
| --- | --- | --- | --- |
| `tokenFile` (recommended) | router config | `"auth": { "type": "bearer", "tokenFile": "~/.config/opencode/secrets/laya_api_key" }` | default |
| `tokenEnv` | router config | `"auth": { "type": "bearer", "tokenEnv": "LAYA_API_KEY" }` | token injected in the service environment |
| `options.token` | `opencode.json` plugin entry | `"token": "{file:~/.config/opencode/secrets/laya_api_key}"` | reference must live in `opencode.json` |

`{file:...}` is expanded by OpenCode and is valid **only** in plugin `options`. Inside the router config use `tokenFile`, not `{file:...}`. Use `"type": "none"` only if the server needs no credential.

For a header-based server: `"auth": { "type": "header", "headerName": "X-API-Key", "tokenFile": "..." }`.

### 4.2 Write the token file without leaking it

Only when the server requires a token. The token must already be in an environment variable of the current shell (`LAYA_API_KEY`), supplied by the user or by the caller. Never paste the value into a command that is echoed or logged.

```bash
install -d -m 700 ~/.config/opencode/secrets
( umask 077; printf '%s' "${LAYA_API_KEY:?token missing}" > ~/.config/opencode/secrets/laya_api_key )
unset LAYA_API_KEY
```

Verify **without reading the content**:

```bash
test -s ~/.config/opencode/secrets/laya_api_key && echo "token: present" || echo "token: ABSENT"
stat -c '%a' ~/.config/opencode/secrets/laya_api_key
```

Expected: `token: present` and `600`. If `ABSENT`, ask the user for the token again; never fall back to a placeholder.

If using `tokenEnv` or `options.token`, skip 4.2: no token file is needed, unless `tokenFile` is also set — in that case the file must exist anyway.

### 4.3 Validate

```bash
jq empty "$CONFIG_DIR/model-router.config.json" && echo "CONFIG OK"
jq empty "$CONFIG" && echo "JSON OK"
```

---

## 5. Verification (dry-run first)

### 5.1 Turn on debug and dry-run

In `"$CONFIG_DIR/model-router.config.json"`:

```json
{
  "debug": {
    "enabled": true,
    "verbose": false,
    "dryRun": true,
    "path": "/home/<user>/.local/state/opencode-model-router/debug.log"
  }
}
```

`path` must be absolute or relative to the config file's directory. Create the parent dir if needed:

```bash
mkdir -p ~/.local/state/opencode-model-router
```

Reload config (hot reload, else `opencode service restart`).

### 5.2 Trigger one delegation

Ask the running OpenCode session to delegate, for example the prompt:

```text
Use the task tool to delegate this to a subagent: reply with OK.
```

The hook only fires for the `task` / `subagent` tools with **no explicit `input.model`**. A caller that sets `input.model` bypasses routing by design — for testing, do not pass a model.

### 5.3 Read the log

```bash
tail -n 20 ~/.local/state/opencode-model-router/debug.log
```

Required lines:

1. Startup summary, once per activation:
   ```text
   loaded: config=/home/<user>/.config/opencode/model-router.config.json enabled=true categories=[code:economy/balanced/premium, default:balanced] default=default baseUrl=https://<laya-host> token=file:~/.config/opencode/secrets/laya_api_key audit=<path> dryRun=true unknown=[]
   ```
   - `token=file:<path>` — the token was read (the value is never printed).
   - `unknown=[]` — every configured ref exists in the registry. A non-empty list names refs that do not exist: fix them in step 3.2/3.3.
2. Decision line for the trigger:
   ```text
   tool=task hash=<sha256> -> <provider>/<model>#<variant> cat=code/balanced level=<default|laya|rules> source=<laya|rules|default|cache> <ms>ms dry-run
   ```
   `dry-run` proves the decision is logged but NOT applied yet.

If `unknown=[]`, no `tokenFile unreadable` / `tokenFile empty` / `inactive: no token`, and a decision line without `rejected=[...]`, the install is correct.

`rejected=[...]` lists candidate refs and the reason (`not in registry`, `variant <x> absent (...)`, `malformed ref`): fix the corresponding `categories` entry.

### 5.4 Apply for real

Set `"dryRun": false`, keep `"enabled": true`, reload, trigger again. Confirm a decision line **without** `dry-run`, then confirm the delegated subagent actually runs on `-> <provider>/<model>#<variant>`.

Optional: set `"debug": { "enabled": false, ... }` once verified.

### 5.5 Final report to the user

Report exactly: OpenCode version, config path, plugin entry (spec + tag), router config path, Laya `baseUrl`/`path`, token source (`file:<path>` only), `unknown=[...]` result, one sample decision line. **No secret.**

---

## 6. Troubleshooting

| Symptom | Cause | Action |
| --- | --- | --- |
| No `loaded:` line, no decision line | Plugin not loaded | `opencode plugin list \| grep -i model-router`; check `~/.local/share/opencode/log/opencode.log`; `opencode service restart`. |
| `Duplicate plugin ID` at startup | Two declarations (double `plugins` entry, or `plugins` entry + `<config>/plugins/opencode-model-router/`) | Run the step 1.3 counter; keep exactly one install; re-validate. |
| `must be a directory` | Entry points at a file (`index.js`) instead of the package/dir | Use `github:LFZDavid/opencode-model-router#<ref>` or a directory path. |
| `inactive: no token` | `auth.type` ≠ `none` and no token resolved | Check precedence: `auth.tokenFile`/`tokenEnv` names, or the `{file:...}` option. Then step 4.2. |
| `tokenFile unreadable: <path>` | Wrong path, wrong user, unreadable file | `test -s <path>`; fix path/permissions (`600`); the log never prints the value. |
| `tokenFile empty: <path>` | File exists but is blank/whitespace | Rewrite it with `printf '%s'` (no `echo`, no trailing newline needed). |
| `unknown=[provider/model, ...]` | Refs absent from the live registry | Re-run step 3.2, replace each ref; reload. |
| `rejected=[... variant X absent ...]` | Variant not offered by that model | Use a variant printed by step 3.2, or drop `#variant`. |
| Laya timeout / `laya error` in log | Server unreachable, wrong `baseUrl`/`path`, or too short `timeoutMs` | `curl -sS -o /dev/null -w '%{http_code}\n' "<baseUrl><path>"` (no token); fix URL; raise `timeoutMs` to `8000`; routing falls back to rules/default meanwhile. |
| No decision logged, delegation works | `debug.enabled` false, or `debug.path` missing, or the caller set `input.model`, or the tool is not `task`/`subagent` | Enable `debug.enabled` + `debug.path`; delegate without an explicit model. |
| Routing inactive but Laya configured | `classification.provider` ≠ `"laya"` or empty `baseUrl` | Set `provider: "laya"` and a non-empty `baseUrl`; reload. |
| Model unchanged although a decision is logged | `dryRun: true` still active, or explicit caller model | Set `dryRun: false`; do not pass `input.model`. |

After any config change: `jq empty "$CONFIG_DIR/model-router.config.json"`, reload, then read the `loaded:` line again.

---

## 7. Rollback

1. Note the tag currently in `opencode.json`:
   ```bash
   jq -r '.plugins[]? | if type == "string" then . else .package end' "$CONFIG"
   ```
2. Set the previous known-good tag in the `plugins` entry (edit the string, or `opencode plugin update 'github:LFZDavid/opencode-model-router#<previous-tag>'`).
3. Purge stale cached versions (destructive, cache only — never the user config):
   ```bash
   rm -rf ~/.cache/opencode/npm/git-opencode-model-router-*
   ```
4. Restart and confirm:
   ```bash
   opencode service restart
   opencode plugin list | grep -i model-router
   ```
   Then trigger one delegation and check the `loaded:` line again (step 5.3).
5. The router config at `~/.config/opencode/model-router.config.json` survives the rollback: do not delete it.
