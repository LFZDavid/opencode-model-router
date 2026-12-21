# Configuration reference

Full reference for every key read by `index.js`. Each key lists its type, default, effect and an example.

## File resolution

First match wins:

1. `MODEL_ROUTER_PROFILE` — per-launch profile `<profilesDir>/<name>.json` (`MODEL_ROUTER_PROFILES`, default `~/.config/opencode/model-router.profiles`). A missing or invalid profile **name** (unsafe/traversal) or a valid name with no file warns and falls back to the chain below. But an existing profile file with invalid JSON does **not** fall back: routing is disabled (`routing disabled`) and the chain is never consulted.
2. `options.configPath` (plugin option in `opencode.json`)
3. `MODEL_ROUTER_CONFIG` (env var, absolute or relative path)
4. `config.local.json` next to `index.js` (git-ignored)
5. `$XDG_CONFIG_HOME/opencode/model-router.config.json` (default `~/.config/opencode/model-router.config.json`) — survives updates
6. `config.json` next to `index.js` (generic example)

The historical chain (2 → 6) is untouched when `MODEL_ROUTER_PROFILE` is unset. Profiles are normally selected by `ocp` (a standalone copy of `scripts/ocp`), which also passes `--standalone` (see README "Profile per launch").

Plugin options that also override file keys (applied after loading, see [authentication.md](authentication.md)):

| Option | Overrides |
|--------|-----------|
| `options.baseUrl` | `classification.baseUrl` |
| `options.path` | `classification.path` |
| `options.timeoutMs` | `classification.timeoutMs` |
| `options.token` | token used for `classification.auth` (see precedence below) |

Only the listed keys are replaced; the rest of the file stays in effect.

## Expansion rules

- `{env:VAR}` — expanded by the plugin from `process.env` in every string of the file. Unset variables stay literal (`{env:VAR}`), which disables the matching ref or auth.
- `{file:~/...}` — resolved by OpenCode **before** `options` reach the plugin. Only valid in `opencode.json` plugin options, not in the router config file.
- `~` is **not** expanded by the plugin, except in `classification.auth.tokenFile` and `classification.fallback.auth.tokenFile` where a leading `~/` resolves against the home directory.
- Relative paths (`audit.path`, `debug.path`) resolve from the directory containing the config file in use, not from the cwd.

## Top-level keys

### `extends`
- Type: string (path). Default: none.
- Effect: loads a base config and merges it underneath the current file, so a profile can keep only its distribution. The path is resolved relative to the **real path of the active config file (symlinks followed)**: a symlinked `model-router.config.json` resolves `../` from its target's directory, not the symlink's. A leading `~/` and `{env:VAR}` are expanded. The base may itself use `extends` (chains allowed up to depth 3).
- Merge: recursive on objects; **arrays are replaced** (no concatenation); the current file wins. `extends` is removed from the effective config.
- Failure: a cycle (detected on `fs.realpathSync` paths), a chain deeper than 3, or a missing/invalid base logs `extends error: …` and returns the current file's config without the base (fail-open, never throws).
- Example: `"extends": "./router.base.json"`

### `enabled`
- Type: boolean. Default: `true` (any value other than `false` keeps routing on).
- Effect: `false` disables **dynamic routing only**: no Laya/fallback call, no decision, no `input.model` change, no audit or debug write from the hook. The static `roles`/`agents` assignment and root default are still applied at startup.
- Example: `"enabled": true`

### `roles`
- Type: object `{ [roleName]: string }`. Default: none (`roles` absent → static assignment is a no-op).
- Effect: model refs per role, applied at OpenCode startup. Recognised role names (8): `small_low`, `small_medium`, `small_high`, `default_medium`, `default_high`, `code_high`, `vision_medium`, `large`.
- Ref format: `provider/model` or `provider/model#variant`. `{env:VAR}` is expanded; a variant omitted means the model's default. Refs are used as written: static assignment does not check the live registry or provider declarations, so a ref pointing at an undeclared provider is written as-is and fails at OpenCode's own model resolution (not fail-open for an absent provider). `scripts/router-profile.sh --check` flags such refs.
- Root default: the active profile's `roles.default_high` is applied as OpenCode's root default model via `ctx.model.transform` (`editor.default.set(providerID, modelID)`), **without its variant** — OpenCode has no variant slot on the root default. Put variants on agents through `agents`.
- Example:
  ```json
  "roles": {
    "small_low": "your-provider/small#low",
    "default_high": "your-provider/general#high",
    "code_high": "your-provider/code#high"
  }
  ```

### `agents`
- Type: object `{ [agentId]: roleName }`. Default: none (every agent keeps OpenCode's default/inherited model).
- Effect: at startup, each agent id mapped to a role gets that role's model (`provider/model#variant`) via `ctx.agent.transform`, overriding `opencode.json`'s agent `model`/`variant`. The reference config maps 29 agents.
- Fail-open per agent: an agent absent from `agents` keeps OpenCode's default/inherited model; an unknown role, missing or malformed ref is skipped (debug line `static skip agent=<id> role=<role>: <reason>`). Mapped agents are updated even when not yet visible in `editor.get`/`editor.list` at transform time (the transform runs before custom Markdown agents are loaded; `editor.update` still applies to them). Invalid refs and missing `ctx.agent.transform`/`ctx.model.transform` APIs never crash the plugin.
- Example:
  ```json
  "agents": {
    "opencode-expert": "default_medium",
    "explorer": "small_low"
  }
  ```

> ⚠️ **Profile switching requires an OpenCode restart or reload.** `roles`/`agents` and the root default are read once at startup. `scripts/router-profile.sh <name>`, `model_router_profile action=switch` and `ocp` change the active config, but only dynamic routing picks the new profile up immediately; restart/reload to apply static assignment.

### `defaultCategory`
- Type: string. Default: `"default"`.
- Effect: category used when no rule/classifier matches, and as fallback when the chosen category has no valid candidate. Its `balanced` list is tried first.
- Example: `"defaultCategory": "default"`

### `categories`

> **⚠️ There is no automatic mode.** The plugin does not pick categories, levels or models for you. You MUST define `categories` yourself, with levels (`economy`/`balanced`/`premium`) and model refs valid for your instance (list them with `opencode api GET /api/model`). Otherwise nothing is routed: fail-open, the agent's own model is kept.

- Type: object `{ [category]: { [level]: string[] } }`. Required for any routing. Missing → nothing routed.
- Levels: `economy`, `balanced`, `premium`. Missing level → `balanced` is used, then the first defined level.
- Ref format: `provider/model` or `provider/model#variant`.
  - `provider` / `model` must match a registry entry (`ctx.model.list()`); otherwise the candidate is rejected (`not in registry`).
  - `#variant` must exist in that model's variant list; otherwise rejected (`variant X absent`). The next candidate is tried.
  - Refs may use `{env:VAR}`; malformed refs (no `/`) are rejected (`malformed ref`).
- Example:
  ```json
  "categories": {
    "code": { "economy": ["p/haiku"], "balanced": ["p/sonnet#high"], "premium": ["p/opus#high"] },
    "default": { "balanced": ["p/haiku"] }
  }
  ```

### `rules.strong` / `rules.weak`
- Type: `{ [category]: string[] }`. Default: none (no rule matching).
- Effect: first category whose keyword appears in the prompt wins. Keywords match whole words (word boundaries at their extremities, so multi-word expressions work), case-insensitively; accents are not normalized (`implémente` does not match `implemente`). Object key order defines priority. `strong` is checked before `weak`; both only after Laya.
- Non-array values are ignored.
- Example:
  ```json
  "rules": {
    "strong": { "vision": ["screenshot", "ocr"], "code": ["implement", "refactor"] },
    "weak": { "code": ["bug"], "default": ["summarize"] }
  }
  ```

## `classification`

Laya classifier and optional light model. Missing `classification` → no network call; rules and default apply.

### `classification.provider`
- Type: string. Default: none (absent → Laya not called). Only `"laya"` enables Laya and the fallback classifier; any other value skips both.
- Example: `"provider": "laya"`

### `classification.baseUrl`
- Type: string. Default: none; empty → Laya skipped (`laya skip: no baseUrl`).
- Effect: origin of the Laya endpoint. Trailing `/` stripped. Overridden by `options.baseUrl`.
- Example: `"baseUrl": "https://laya.example.com"`

### `classification.path`
- Type: string. Default: `"/v1/systemone"`.
- Effect: appended to `baseUrl`. Overridden by `options.path`.
- Example: `"path": "/v1/systemone"`

### `classification.timeoutMs`
- Type: number (ms). Default: `2500` in code (`config.json` ships `3500`).
- Effect: `AbortSignal.timeout` on the Laya request. Overridden by `options.timeoutMs` (only when a finite number).
- Example: `"timeoutMs": 3500`

### `classification.minConfidence`
- Type: number 0–1. Default: `0.65`.
- Effect: Laya category answer (q1) accepted only if `answer_confidence` (else `confidence`) ≥ this value and the choice is a known category.
- Example: `"minConfidence": 0.65`

### `classification.levelMinConfidence`
- Type: number 0–1. Default: `0.5`.
- Effect: Laya level answer (q2) applied only if its confidence ≥ this value and its choice is `economy|balanced|premium`; otherwise level = `balanced`.
- Example: `"levelMinConfidence": 0.5`

### `classification.cacheTtlMs`
- Type: number (ms). Default: `300000` (5 min). `0` disables reuse.
- Effect: in-memory cache keyed by prompt + full config JSON. Process-local, lost on restart.
- Example: `"cacheTtlMs": 300000`

### `classification.auth`
Authentication for Laya (and the fallback classifier, see below).

| Key | Type | Default | Effect |
|-----|------|---------|--------|
| `type` | `none` \| `bearer` \| `header` \| `integration` | `none` | `header` sends `headerName: token`; `integration` reuses an OpenCode integration credential (never copied into the config); any other type with a token sends `Authorization: Bearer <token>`. Only an explicit `none` skips token resolution; an `auth` object without `type` still resolves `tokenFile`/`tokenEnv` |
| `tokenFile` | string | none | path to a file holding the token (absolute or `~/...`). Read by the plugin, trimmed; used when `options.token` is absent |
| `tokenEnv` | string | none | env var name holding the token (may be `{env:...}`). Used when `options.token` and a readable `tokenFile` are absent |
| `integrationID` | string | none | OpenCode integration id resolved via `ctx.integration.connection.active()` then `.resolve()`; its `Credential.Value.key` (key type) or `.access` (OAuth type) becomes the token. Used last, after `tokenEnv` |
| `headers` | object | none | extra request headers merged into the Laya call; empty values are dropped |
| `headerName` | string | `X-API-Key` | header name when `type` is `header` |

Behaviour:
- Token precedence: `options.token` → `auth.tokenFile` (when readable and non-empty) → env named by `tokenEnv` → `auth.type: "integration"` → none.
- `type: "none"` with no token → no auth header, Laya still runs.
- Token required (`type` ≠ `none`) but absent from every source → Laya disabled, debug line `inactive: no token`, rules/default apply.
- A `tokenFile` that is missing, unreadable, or empty does **not** disable auth by itself: the plugin logs the cause (`tokenFile unreadable: <path>` / `tokenFile empty: <path>` or `tokenFile empty`) then falls through to `tokenEnv`. The content is never printed.
- A token file readable by group or other (`stat` mode & `0o077`) logs `tokenFile permissions: <path> is readable by group/other`; this is a debug warning, not a failure.
- The `loaded:` summary reports the source as `token=options|file:<path>|env:<NAME>|none`.

```json
"auth": { "type": "header", "tokenFile": "~/.laya-token", "headerName": "X-API-Key" }
```

### `classification.fallback`
OpenAI-compatible light classifier. Runs **only** when `provider` is `laya` and Laya returned a miss/error.

| Key | Type | Default | Effect |
|-----|------|---------|--------|
| `enabled` | boolean | `false` | must be `true` to call |
| `baseUrl` | string | none | origin; required |
| `path` | string | `/v1/chat/completions` | appended to `baseUrl` |
| `model` | string | none | required model id sent in the body |
| `timeoutMs` | number | `1500` | request timeout |
| `maxTokens` | number | `200` | `max_tokens` |
| `temperature` | number | `0` | `temperature` |
| `auth` | object | none | independent auth for the fallback call; same shape as `classification.auth` (`type`, `tokenFile`, `tokenEnv`, `integrationID`, `headers`, `headerName`). It never inherits the Laya token, and a failing `tokenFile` falls back to this object's own `tokenEnv` then `integration` |
| `headers` | object | none | extra request headers merged into the fallback call; empty values never overwrite an existing header such as `Authorization` |

Example:
```json
"fallback": {
  "enabled": true, "baseUrl": "https://api.example.com", "path": "/v1/chat/completions",
  "model": "small-classifier", "timeoutMs": 1500, "maxTokens": 300, "temperature": 0,
  "auth": { "type": "integration", "integrationID": "opencode" },
  "headers": { "x-opencode-session": "classifier" }
}
```

> ⚠️ Note: reasoning models need headroom — set `maxTokens` to 300 or more. A tight budget is consumed by `reasoning_content`, leaving `content` empty with `finish_reason=length`.

> ⚠️ Note: `fallback.auth` is resolved independently. It never inherits the Laya token from `classification.auth` or `options.token`, so a third-party endpoint only receives a credential declared on the fallback itself.

## `audit`

| Key | Type | Default | Effect |
|-----|------|---------|--------|
| `enabled` | boolean | `true` when object present | `false` disables JSONL writes |
| `path` | string | none (no log without it) | JSONL file, one line per routed delegation |

Each line: `timestamp`, `promptHash` (sha256, no raw prompt), `category`, `level`, `source`, `ref`, `latencyMs`.

```json
"audit": { "enabled": true, "path": "audit.jsonl" }
```

## `debug`

| Key | Type | Default | Effect |
|-----|------|---------|--------|
| `enabled` | boolean | `false` | writes `debug.log` lines. Env `MODEL_ROUTER_DEBUG=1` or `true` forces on |
| `verbose` | boolean | `false` | adds first 200 chars of the prompt to each decision line |
| `dryRun` | boolean | `false` | logs dynamic routing decisions but does not set `input.model`; applies to dynamic routing only — static `roles`/`agents` assignment and the root default are still applied. Env `MODEL_ROUTER_DRY_RUN=1|true` forces on |
| `path` | string | none | debug log file (no log without it) |

Startup line shows `config=<abs path>`, `enabled`, categories, `token=<options|file:<path>|env:NAME|none>` and `unknown=[...]` (refs absent from the registry, max 10 listed).

```json
"debug": { "enabled": true, "verbose": false, "dryRun": false, "path": "debug.log" }
```

## Base + profiles

Keep the infrastructure (`classification`, `audit`, `debug`) in a local base file and the distribution (`categories`, `rules`, `defaultCategory`, and optionally `roles`/`agents`) in profiles that inherit it. See [Recommended layout: base + profiles](../README.md#recommended-layout-base--profiles) for the tree and commands, plus the shipped `examples/base.example.json` and `examples/profile.example.json`.

Three rules:

1. **Base is local and never committed** — it holds the Laya URL and token paths.
2. **`extends` is relative to the profile's real path** (symlinks followed), not to the symlink location.
3. **Arrays are replaced**, never concatenated; chains are capped at depth 3.

## Minimal working example

```json
{
  "enabled": true,
  "defaultCategory": "default",
  "categories": {
    "default": { "balanced": ["your-provider/general-model#medium"] }
  },
  "rules": { "strong": {}, "weak": {} },
  "classification": { "provider": "laya", "baseUrl": "https://laya.example.com", "auth": { "type": "none" } }
}
```
