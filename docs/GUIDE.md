# Step-by-step: recommended configuration (base + profiles)

End-to-end walkthrough for the **recommended** setup: one local base file holding the
machine infrastructure (Laya URL, auth, audit, debug) and one or more **profiles** holding
only the model distribution, activated through a single symlink.

Everything below is placeholders only: `your-provider/...`, `laya.example.com`, `<slug>`,
`<LAYA_TOKEN_FILE>`. Replace them with values that exist on **your** machine. No real host,
token, or provider name appears in this guide.

> Short version of the tree and commands: [`../README.md#recommended-layout-base--profiles`](../README.md#recommended-layout-base--profiles).
> Unattended agent install: [`../AGENT_INSTALL.md`](../AGENT_INSTALL.md).

---

## 1. Prerequisites

| Requirement | Why | Check |
| --- | --- | --- |
| OpenCode **V2+** | the plugin uses `define({ id, effect })` | `opencode --version` |
| `jq` | profile script, `--check`, JSON validation | `jq --version` |
| `node` ≥ 18 | plugin runtime and `test/router.test.js` | `node --version` |
| Laya (optional) | classifier source; routing also works from rules/default alone | — |

If OpenCode is `v1.x`, stop: this plugin will not load.

Laya optional means: with `classification.provider` set to anything other than `laya`, or
no `baseUrl`, the classifier is skipped and routing falls back to `rules` then
`defaultCategory`. A base-only install is valid.

---

## 2. Install the plugin

Add one entry to the global `opencode.json` (`plugins` array):

```json
{
  "plugins": ["github:LFZDavid/opencode-model-router#master"]
}
```

`#master` follows the branch (each reload may pick up new code). To freeze a release, pin a
tag instead:

```json
{
  "plugins": ["github:LFZDavid/opencode-model-router#vX.Y.Z"]
}
```

Do **not** also drop a copy in `<config>/plugins/opencode-model-router/` — declaring the
plugin twice fails with `Duplicate plugin ID`. Do not point the entry at `index.js`: the
entry must resolve to the repository directory.

Reload the config (hot reload is normally enough), or restart the service:

```bash
opencode service restart
opencode plugin list | grep -i model-router
```

Verify the plugin actually loaded from its debug log (enable debug in step 4 first, or use
`MODEL_ROUTER_DEBUG=1`). The startup line begins with `loaded:`:

```bash
grep 'loaded:' "${XDG_STATE_HOME:-$HOME/.local/state}/opencode-model-router/debug.log" | tail -1
```

Expected shape (one line, `unknown=[]` when every ref exists):

```
loaded: config=/home/<user>/.config/opencode/model-router.config.json enabled=true extends=none categories=[...] default=default baseUrl=- token=none audit=- dryRun=true unknown=[]
```

---

## 3. Layout

Target tree under the OpenCode config directory:

```
~/.config/opencode/
├── model-router.base.json                 # machine infra: classification, audit, debug
├── model-router.profiles/
│   ├── <slug-a>.json                      # distribution + "extends": "../model-router.base.json"
│   └── <slug-b>.json
└── model-router.config.json               # symlink → model-router.profiles/<slug-a>.json
```

| Path | Commit? | Holds |
| --- | --- | --- |
| `model-router.base.json` | **never** | Laya `baseUrl`, auth (token file path), audit/debug paths |
| `model-router.profiles/<slug>.json` | optional (git) | `categories`, `rules`, `defaultCategory`, `extends` |
| `model-router.config.json` | no | symlink to the active profile |

Create the directories:

```bash
CONFIG="$HOME/.config/opencode"
mkdir -p "$CONFIG/model-router.profiles"
```

Keep the base and the profiles out of any repository that could leak host details. The
shipped `.gitignore` already excludes `model-router.profiles/`; add `model-router.base.json`
and `model-router.config.json` to yours if you version the parent directory.

---

## 4. Step 1 — base file

Create `~/.config/opencode/model-router.base.json` with the placeholders below, then edit
them. Every block is one concern.

```json
{
  "classification": {
    "provider": "laya",
    "baseUrl": "https://laya.example.com",
    "path": "/v1/systemone",
    "timeoutMs": 5000,
    "minConfidence": 0.6,
    "levelMinConfidence": 0.4,
    "cacheTtlMs": 300000,
    "auth": { "type": "none" },
    "fallback": {
      "enabled": false,
      "baseUrl": "https://api.example.com",
      "path": "/v1/chat/completions",
      "model": "your-provider/small-classifier",
      "timeoutMs": 1500,
      "maxTokens": 300,
      "temperature": 0,
      "auth": { "type": "none" },
      "headers": {}
    }
  },
  "audit": { "enabled": true, "path": "audit.jsonl" },
  "debug": { "enabled": false, "verbose": false, "dryRun": true, "path": "debug.log" }
}
```

- `classification.provider` — must be exactly `"laya"` to enable the classifier; any other value disables it.
- `classification.baseUrl` — Laya origin, scheme + host + optional port, no trailing `/`, no path.
- `classification.path` — endpoint path appended to `baseUrl`; keep `/v1/systemone` unless told otherwise.
- `timeoutMs` / `cacheTtlMs` — classifier request timeout and decision cache lifetime (ms).
- `minConfidence` / `levelMinConfidence` — thresholds below which the classifier result is ignored (rules/default take over).
- `auth` — `{ "type": "none" }` for an unauthenticated server; otherwise `{ "type": "bearer", "tokenFile": "<LAYA_TOKEN_FILE>" }` (path only, never the token itself).
- `fallback` — optional OpenAI-compatible light classifier; **disabled by default** (`enabled: false`). It never inherits the Laya credential; set its own `auth`.
- `audit` — JSONL file with one line per routed delegation (hash only, no raw prompt).
- `debug` — decision log; start with `"dryRun": true` so nothing is applied until step 6.

Validate the JSON:

```bash
jq empty "$CONFIG/model-router.base.json" && echo "BASE OK"
```

If the server needs a token, keep it outside every config file and reference it by path:

```json
{
  "classification": {
    "auth": { "type": "bearer", "tokenFile": "<LAYA_TOKEN_FILE>" }
  }
}
```

Never put the token value in the JSON, in `opencode.json`, or in a log.

---

## 5. Step 2 — first profile

Create `~/.config/opencode/model-router.profiles/<slug-a>.json`. It holds only the
distribution and points back at the base.

```json
{
  "extends": "../model-router.base.json",
  "enabled": true,
  "defaultCategory": "default",
  "categories": {
    "code": {
      "economy": ["your-provider/code-small#low"],
      "balanced": ["your-provider/code-medium#medium"],
      "premium": ["your-provider/code-large#high"]
    },
    "vision": {
      "balanced": ["your-provider/vision-model#medium"]
    },
    "default": {
      "balanced": ["your-provider/general-model#medium"]
    }
  },
  "rules": {
    "strong": {
      "vision": ["image", "screenshot", "ocr", "diagram"],
      "code": ["code", "implement", "refactor", "fix", "test"]
    },
    "weak": {
      "vision": ["photo", "ui", "mockup"],
      "code": ["bug", "function", "script", "api"],
      "default": ["summarize", "translate", "explain"]
    }
  }
}
```

- `extends` — relative to the **profile's real path** (symlinks followed); chains allowed up to depth 3. Arrays are replaced, objects merged recursively.
- `enabled` — `false` disables **dynamic routing only** (no Laya/fallback/rules hook) without uninstalling; static `roles`/`agents` assignment and the root default are still applied at startup.
- `defaultCategory` — the last-resort category when nothing else matches; its `balanced` list is used.
- `categories.<cat>.<level>` — `economy` / `balanced` / `premium`, each an ordered list of refs.
- `rules.strong` / `rules.weak` — prompt keywords → category, case-insensitive substring; object key order is priority. Use `{}` to disable.
- `roles` / `agents` (optional) — static assignment applied at OpenCode startup. `roles` holds 8 recognised roles (`small_low`, `small_medium`, `small_high`, `default_medium`, `default_high`, `code_high`, `vision_medium`, `large`) as `provider/model[#variant]` refs; `agents` maps agent ids to role names (`ctx.agent.transform`). The root default comes from `roles.default_high` **without** its variant (`ctx.model.transform`). `enabled: false` still applies `roles`/`agents` (it only disables dynamic routing); invalid refs or unknown roles are skipped per agent (fail-open). See [`CONFIGURATION.md`](CONFIGURATION.md#roles).

### Choosing refs

Only use `provider/model` pairs and variants that exist on this instance. List them:

```bash
opencode api GET /api/model \
  | jq -r '(.data // .)[] | "\(.providerID)/\(.modelID // .id)\(if ((.variants // []) | length) > 0 then "#" + ([((.variants // [])[]) | if type == "string" then . else .id end] | join(",")) else "" end)"'
```

Pick one ref per level:

```bash
printf '%s\n' "your-provider/code-small#low" >/dev/null   # <-- replace with a line printed above
```

A ref absent from the registry is ignored at runtime and reported in `unknown=[...]`. There
is no automatic mode: if all refs are invalid, nothing is routed and the caller keeps its
model.

Validate:

```bash
jq empty "$CONFIG/model-router.profiles/<slug-a>.json" && echo "PROFILE OK"
```

---

## 6. Step 3 — activate

Symlink the profile to the active config path with the shipped helper script:

```bash
cd /path/to/opencode-model-router    # package checkout (contains scripts/)
scripts/router-profile.sh <slug-a>   # symlink model-router.profiles/<slug-a>.json → model-router.config.json
```

Inspect and validate:

```bash
scripts/router-profile.sh ls         # list profiles, * marks the active one
scripts/router-profile.sh show       # active real path, baseUrl, effective categories
scripts/router-profile.sh --check    # 0 valid, 1 missing ref, 2 catalogue unavailable
```

`show` and `--check` operate on the **merged** config (base under profile), so the effective
`baseUrl`, `categories`, and `rules` are what the plugin will use.

> 💡 On a `github:` install (`scripts/` is not shipped), use the native `model_router_profile`
> tool instead of the script: `action=ls`, `action=switch name=<slug>`, `action=show`.

If a regular file already sits at `model-router.config.json`, activation refuses to replace
it; pass `--force` to overwrite it with the symlink:

```bash
scripts/router-profile.sh <slug-a> --force
```

Override locations with `MODEL_ROUTER_PROFILES` and `MODEL_ROUTER_CONFIG` if your paths differ.

---

## 7. Step 4 — verify

Keep `debug.dryRun: true` (step 4 default) for the first pass: dynamic routing decisions are logged but the
candidate model is **not** applied. `dryRun` does not affect static `roles`/`agents` assignment or the root
default — those are still applied at startup.

```bash
CONFIG="${XDG_CONFIG_HOME:-$HOME/.config}/opencode"
LOG="$CONFIG/debug.log"    # or $XDG_STATE_HOME/opencode-model-router/debug.log if you set debug.path there

# 1) startup summary
grep 'loaded:' "$LOG" | tail -1

# 2) trigger a delegation that should match a rule, then inspect the decision line
grep 'tool=subagent' "$LOG" | tail -1
```

Trigger a delegation from any OpenCode session (e.g. ask an orchestrator agent to `task` a
subagent with a prompt containing a `rules` keyword). With `dryRun` on, the line ends with
`dry-run`:

```
tool=subagent hash=<sha> -> your-provider/code-medium#medium cat=code/balanced level=balanced source=rules 12ms dry-run
```

Check that:

- `loaded:` shows `dryRun=true` and `unknown=[]` (no invalid refs).
- the decision line's `-> ref` belongs to the category you expect, and `dry-run` is present.

Then turn it off and re-verify with a real change:

```json
{
  "debug": { "enabled": true, "verbose": false, "dryRun": false, "path": "debug.log" }
}
```

```bash
grep 'tool=subagent' "$LOG" | tail -1   # same shape, WITHOUT the trailing "dry-run"
```

`MODEL_ROUTER_DRY_RUN=1` and `MODEL_ROUTER_DEBUG=1` force those modes from the environment.
Note: an explicit `input.model` set by the caller always wins, so a delegation with a forced
model will not change.

---

## 8. Step 5 — switch profiles

Add a second profile (another provider, plan or budget) next to the first, then switch:

```bash
scripts/router-profile.sh <slug-b>        # repoints the symlink
scripts/router-profile.sh ls              # * now marks <slug-b>
scripts/router-profile.sh --check
```

No package checkout, or a `github:` install? Use the native tool instead:

```
model_router_profile action=switch name=<slug-b>
model_router_profile action=ls
model_router_profile action=show
```

Dynamic routing takes effect immediately: the plugin re-reads the active config on every
delegation, so the new `categories`/`rules` apply to the next `task`.

> ⚠️ **Static `roles`/`agents` assignment and the root default need an OpenCode restart or
> reload.** They are read once at startup (`ctx.agent.transform` / `ctx.model.transform`), so
> after switching profiles run `opencode service restart` (or reload OpenCode) to apply them.

---

## 9. Multiple machines

The base is per machine; profiles are the shareable part.

- **Never commit the base.** It carries the Laya URL, token file path, and log locations. Each machine keeps its own `model-router.base.json`.
- **One profile per context** — provider, plan, or budget. Same shape everywhere; only refs and keywords differ.
- **Share profiles through git.** A profile has no secret: it is `provider/model#variant` refs plus keywords, so a team can version `model-router.profiles/` and let each host point `extends` at its own local base.
- **The symlink is local.** `model-router.config.json` is not committed; each machine runs `router-profile.sh <slug>` once.

Same profile, two machines with different bases:

```
machine A: base(baseUrl=https://laya-a.example.com) ← profile work.json
machine B: base(baseUrl=https://laya-b.example.com) ← profile work.json   (same work.json shared via git)
```

---

## 10. Troubleshooting

| Symptom | Cause | Fix |
| --- | --- | --- |
| `extends error: …` | base missing, invalid JSON, cycle, or chain > depth 3 | check the `extends` path from the profile's real directory; `jq empty` the base; drop a level |
| `token=none` in `loaded:` | auth resolves to no token | set `auth.tokenFile` / `auth.tokenEnv` / `integration`, or `"type": "none"` if the server needs none |
| `unknown=[...]` | configured refs absent from the registry | re-list with `opencode api GET /api/model`, replace refs; `--check` reports the first missing one |
| `fallback skipped: no auth` | fallback `enabled: true` but no credential resolves on its own auth | set `fallback.auth` (`tokenFile`/`tokenEnv`/`integration`); it never inherits the Laya token |
| `finish_reason=length` on fallback | reasoning model ate the token budget | raise `fallback.maxTokens` to 300 or more |
| plugin not loaded | stale cache, invalid spec, or non-existent branch/tag | `opencode plugin list`; use `#master` or an existing `#vX.Y.Z`; purge cache `rm -rf ~/.cache/opencode/npm/git-opencode-model-router-*` then restart |
| `Duplicate plugin ID` | declared twice (entry + auto-scanned copy, or two entries) | keep exactly one declaration; remove the other |

More: [`../README.md#troubleshooting`](../README.md#troubleshooting) and
[`CONFIGURATION.md`](CONFIGURATION.md).
