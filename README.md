# opencode-model-router

OpenCode V2 plugin that routes `subagent`/`task` delegations from prompt context. Routing is fail-open, so errors never block delegation, and an explicit `input.model` from the caller always wins.

## How it decides

1. **Cache** — reuse a decision for the same prompt and config while `cacheTtlMs` is valid.
2. **Laya** — classify with `POST {baseUrl}{path}` when Laya is configured and authenticated.
3. **Light model** — try the optional OpenAI-compatible fallback classifier.
4. **Rules** — check `rules.strong`, then `rules.weak`.
5. **Default** — use `defaultCategory` at level `balanced`.

Any lookup failure continues to the next step.

## Static model assignment (`roles` / `agents`)

Besides dynamic routing of `task`/`subagent` delegations, the active profile can assign models and variants to agents statically at OpenCode startup.

- `roles` — object with up to 8 keys: `small_low`, `small_medium`, `small_high`, `default_medium`, `default_high`, `code_high`, `vision_medium`, `large`. Each value is a model ref `provider/model` or `provider/model#variant` (`{env:VAR}` expanded).
- `agents` — object mapping an **agent id** (e.g. `opencode-expert`, 29 entries in the reference config) to a role name from `roles`.
- Each mapped agent gets its model (and optional `#variant`) through `ctx.agent.transform` at startup.
- The **root default** model comes from `roles.default_high`, applied through `ctx.model.transform` (`editor.default.set(providerID, modelID)`), **without** its variant: OpenCode has no variant slot on the root default, so put variants on agents instead.
- `enabled: false` disables only the dynamic routing (Laya, fallback, rules, `execute.before` hook); the static `roles`/`agents` assignment is still applied.
- **Fail-open** per agent: an agent absent from `agents` keeps OpenCode's default/inherited model; an unknown role, missing or malformed ref is skipped and logged only in debug (`static skip agent=…`); a missing `roles` object is a no-op. Invalid refs and missing transform APIs never crash the plugin.

```json
{
  "roles": {
    "small_low": "your-provider/small#low",
    "small_medium": "your-provider/small#medium",
    "small_high": "your-provider/small#high",
    "default_medium": "your-provider/general#medium",
    "default_high": "your-provider/general#high",
    "code_high": "your-provider/code#high",
    "vision_medium": "your-provider/vision#medium",
    "large": "your-provider/large#high"
  },
  "agents": {
    "opencode-expert": "default_medium",
    "explorer": "small_low"
  }
}
```

> ⚠️ Changing the active profile (symlink switch, `model_router_profile action=switch`, `ocp`) requires an OpenCode **restart or reload** for the static `roles`/`agents` assignment and root default to take effect — they are read once at startup. Dynamic routing still re-reads the config on every delegation, so its changes apply immediately.

## Quick start

1. Add one line to `opencode.json`:

   ```json
   {
     "plugins": ["github:LFZDavid/opencode-model-router#master"]
   }
   ```

2. Create the router config by copying the shipped `config.json`, then replace every `your-provider/...` ref with a model available to this instance:

   ```bash
   mkdir -p ~/.config/opencode
   cp /path/to/opencode-model-router/config.json ~/.config/opencode/model-router.config.json
   opencode api GET /api/model | jq -r '.data[] | "\(.providerID)/\(.modelID)"'
   $EDITOR ~/.config/opencode/model-router.config.json
   ```

3. Enable debug in that config (`"debug": { "enabled": true, "path": "/home/<user>/.local/state/opencode-model-router/debug.log" }`), restart, and check the startup line:

   ```bash
   mkdir -p ~/.local/state/opencode-model-router
   opencode service restart
   tail -n 20 ~/.local/state/opencode-model-router/debug.log   # or the configured debug.path
   ```

   Expect `loaded: config=… unknown=[]`.

4. `#master` tracks the branch: each reload picks up the latest code and may break. To freeze a release, pin a tag instead, e.g. `github:LFZDavid/opencode-model-router#v0.2.6`.

Details on each packaging method, options, and configuration follow.

## Installation

Add the plugin to `opencode.json`:

```json
{
  "plugins": ["github:LFZDavid/opencode-model-router#master"]
}
```

No options are required if the [user config](#configure) exists. `#master` follows the branch, so each reload picks up the latest code; pin `#vX.Y.Z` instead to freeze a version.

| Method | Entry | Clone required | Update mode |
| --- | --- | --- | --- |
| GitHub tag | `github:LFZDavid/opencode-model-router#v0.2.3` | No; OpenCode fetches it | Select a new tag |
| GitHub branch | `github:LFZDavid/opencode-model-router#master` | No; OpenCode fetches it | Refresh the cached checkout |
| GitHub SHA | `github:LFZDavid/opencode-model-router#<sha>` | No; OpenCode fetches it | Select a new commit SHA |
| Local directory | `/absolute/path/opencode-model-router` | Yes, if not present | Pull or edit that directory |
| File URL | `file:///absolute/path/opencode-model-router` | Yes, if not present | Pull or edit that directory |
| Relative path | `../opencode-model-router` | Yes, if not present | Pull or edit that directory |
| Config plugins directory | `<config>/plugins/opencode-model-router/` symlink or copy | Yes for source | Update source or replace copy |

Use a directory: a single `.js` file is rejected. `link:` specs are unsupported. Never declare the plugin twice, including both a config entry and a plugins-directory entry, or OpenCode reports `Duplicate plugin ID`. The package is not published to npm yet.

Equivalent CLI form: `opencode plugin add '<spec>'`. GitHub installs are cached under `~/.cache/opencode/npm/`.

For a guided, placeholder-only walkthrough (base + profiles, verification, switching), see [`docs/GUIDE.md`](docs/GUIDE.md). For an unattended, step-by-step install performed by an AI agent (diagnostics, duplicate detection, categories, Laya auth, verification, rollback), follow [`AGENT_INSTALL.md`](AGENT_INSTALL.md).

### `ocp` launcher

`ocp` is a standalone script. It needs no clone at runtime: fetch the single file, make it executable, and run it.

```bash
mkdir -p ~/.local/bin
curl -fsSL https://raw.githubusercontent.com/LFZDavid/opencode-model-router/master/scripts/ocp \
  -o ~/.local/bin/ocp
chmod +x ~/.local/bin/ocp
```

Pin a tag or a commit SHA instead of `master` for a reproducible install (e.g. `.../v0.4.0/scripts/ocp` or `.../<sha>/scripts/ocp`). From an existing checkout, install the local copy instead: `install -Dm755 scripts/ocp ~/.local/bin/ocp`.

## Configure

Create `~/.config/opencode/model-router.config.json` (or `$XDG_CONFIG_HOME/opencode/model-router.config.json`): copy the shipped [`config.json`](config.json) and replace the `your-provider/...` refs with your own model refs.

```bash
mkdir -p ~/.config/opencode
cp /path/to/opencode-model-router/config.json ~/.config/opencode/model-router.config.json
$EDITOR ~/.config/opencode/model-router.config.json
```

This file survives plugin updates. Everything inside a GitHub install lives in the OpenCode cache (`~/.cache/opencode/npm/...`) and is replaced or orphaned when the version changes, so edits there are lost. Keep your config in the user path and no plugin option is needed.

> The shipped config is an example: replace the `categories` with your own valid model refs. See the warning in [docs/CONFIGURATION.md](docs/CONFIGURATION.md#categories) (no automatic mode; nothing routes without it).

Config precedence is `MODEL_ROUTER_PROFILE` (per-launch profile, see "Profile per launch" below) → `options.configPath` → `MODEL_ROUTER_CONFIG` → `config.local.json` (module dir) → user config → shipped `config.json`. The user config is never created by the plugin; if it is absent, the next file wins.

The user config can also carry the Laya credential, so no plugin `options` is needed:

```json
{
  "classification": {
    "provider": "laya",
    "baseUrl": "https://laya.example.com",
    "path": "/v1/systemone",
    "auth": { "type": "bearer", "tokenFile": "~/.laya-token" }
  }
}
```

With `~/.laya-token` holding the value and mode `0600`, the install stays `{"plugins": ["github:LFZDavid/opencode-model-router#master"]}`. The plugin reads the file itself on each activation.

### Fallback classifier reusing an OpenCode integration

The fallback never inherits the Laya token. Declare its own credential and extra headers:

```json
{
  "classification": {
    "provider": "laya",
    "baseUrl": "https://laya.example.com",
    "auth": { "type": "integration", "integrationID": "opencode" },
    "fallback": {
      "enabled": true,
      "baseUrl": "https://api.example.com",
      "model": "small-classifier",
      "auth": { "type": "integration", "integrationID": "opencode" },
      "headers": { "x-opencode-session": "model-router" }
    }
  }
}
```

The integration credential (`Credential.Value.key` for key type, `.access` for OAuth)
is resolved by OpenCode at runtime, so no secret is duplicated into the config.
Token precedence: `options.token` → `auth.tokenFile` → `auth.tokenEnv` →
`auth.type: "integration"` → none.

> ⚠️ Reasoning models need headroom: set `fallback.maxTokens` to 300 or more. A tight budget is consumed by `reasoning_content`, leaving `content` empty with `finish_reason=length`.

### Alternative configuration

- **Explicit file** — `{"plugins": [{"package": "github:LFZDavid/opencode-model-router#master", "options": {"configPath": "~/.config/opencode/router.json"}}]}` (`{file:...}` expansion applies to options).
- **Env var** — set `MODEL_ROUTER_CONFIG=/absolute/path/config.json` in the OpenCode process environment.
- **Local clone** — add `/absolute/path/opencode-model-router` as a plugin and edit `config.local.json` or `config.json` in that directory.
- **Hosted Laya** — see the example below (add `baseUrl`, `path` and `token` options; keep the credential outside `opencode.json`).

## Recommended layout: base + profiles

Split the configuration in two files: a **base** holding the infrastructure of one machine (Laya URL, auth, audit and debug paths) and **profiles** holding only the model distribution (`categories`, `rules`, `defaultCategory`, and optionally `roles`/`agents` for static assignment). The base changes rarely and stays per host; profiles are small and safe to version, so several machines can share the same routing without copying secrets or URLs. The shipped [`examples/base.example.json`](examples/base.example.json) and [`examples/profile.example.json`](examples/profile.example.json) start from placeholders only. For the full walkthrough (prerequisites, base, first profile, activation, verification, switching), see [`docs/GUIDE.md`](docs/GUIDE.md).

Target tree:

```
~/.config/opencode/
├── model-router.base.json          # infra: classification, audit, debug — per machine
├── model-router.profiles/
│   ├── work.json                   # distribution + "extends": "../model-router.base.json"
│   └── home.json
└── model-router.config.json        # symlink → model-router.profiles/work.json
```

Set it up:

```bash
cd /path/to/opencode-model-router   # package checkout
CONFIG="$HOME/.config/opencode"
mkdir -p "$CONFIG/model-router.profiles"
cp examples/base.example.json   "$CONFIG/model-router.base.json"
cp examples/profile.example.json "$CONFIG/model-router.profiles/work.json"
$EDITOR "$CONFIG/model-router.base.json"      # Laya URL, auth, audit/debug paths
$EDITOR "$CONFIG/model-router.profiles/work.json"
# set "extends": "../model-router.base.json" and replace the your-provider/... refs

scripts/router-profile.sh work   # symlink work.json to model-router.config.json
scripts/router-profile.sh ls     # list profiles, * marks the active one
scripts/router-profile.sh --check
```

- **The base is never committed.** It carries the Laya URL, token paths and log locations. Keep it out of any repository, like the profiles.
- **No secret in a profile.** A profile only holds `provider/model#variant` refs and keywords; credentials stay in the base through `auth.tokenFile`/`auth.tokenEnv`/`integration`.
- **`extends` is resolved from the real path of the file** (symlinks followed), so a relative `../model-router.base.json` works from `model-router.profiles/` even when `model-router.config.json` is a symlink. Arrays are **replaced**, not concatenated, and chains are limited to depth 3. See [Profile inheritance](#profile-inheritance-extends) for the full merge rules.

## Switching configurations

Keep several configs (for example one per Laya endpoint or per machine) as profiles outside the repository, then switch without editing `opencode.json`. The plugin re-reads the active config on every delegation, so dynamic routing takes effect immediately; **static `roles`/`agents` assignment and the root default are read at startup — restart or reload OpenCode after switching profiles** to apply them.

```bash
PROFILES="$HOME/.config/opencode/model-router.profiles"
mkdir -p "$PROFILES"
cp /path/to/opencode-model-router/config.json "$PROFILES/work.json"
cp /path/to/opencode-model-router/config.json "$PROFILES/home.json"
$EDITOR "$PROFILES/work.json"   # set its baseUrl, refs and token path
$EDITOR "$PROFILES/home.json"

scripts/router-profile.sh ls             # list profiles, * marks the active one
scripts/router-profile.sh work           # symlink work.json to the active config
scripts/router-profile.sh show           # active real path, baseUrl, categories
scripts/router-profile.sh --check        # validate every ref against the live catalogue
```

`--check` exits `0` when all refs exist, `1` when a model or variant is missing, and `2` when the catalogue is unavailable (`opencode api GET /api/model`). If the active config path is a regular file, activation refuses to replace it; pass `--force` to overwrite it with the symlink. Paths can be overridden with `MODEL_ROUTER_PROFILES` and `MODEL_ROUTER_CONFIG`.

### Switching from inside OpenCode

The plugin also exposes a native `model_router_profile` tool, so a `github:LFZDavid/opencode-model-router#master` install (which does **not** ship `scripts/`) can still switch profiles — no shell needed. Dynamic routing applies immediately; restart/reload OpenCode for the static `roles`/`agents` assignment (above):

```
model_router_profile action=ls                      # list profiles, * marks the active one
model_router_profile action=switch name=work        # repoint the active config symlink
model_router_profile action=show                    # real path, baseUrl, categories, dryRun
```

`switch` refuses a regular file at the target path unless `force=true` (a `.bak` backup is kept) and never leaves the profiles directory. `show` never returns auth/token fields. The tool uses `MODEL_ROUTER_PROFILES` / `MODEL_ROUTER_CONFIG` with the same precedence as the script.

> ⚠️ Profiles hold private URLs and may reference secret paths. They live outside this repository — **never commit them**. Only the script and its documentation are versioned.

## Profile per launch (`MODEL_ROUTER_PROFILE` / `ocp`)

The symlink switch above changes one shared config. To run several profiles **at the same time**, bind a profile to a process instead with `MODEL_ROUTER_PROFILE` and OpenCode's `--standalone` flag. `ocp` (a standalone copy of `scripts/ocp`) wraps both:

```bash
ocp review             # launch with <profiles>/review.json
ocp fast --model ...   # extra arguments are forwarded to opencode
```

`ocp <name>` resolves `<profilesDir>/<name>.json` (`MODEL_ROUTER_PROFILES`, default `~/.config/opencode/model-router.profiles`), accepts a trailing `.json`, then runs `opencode --standalone` with `MODEL_ROUTER_PROFILE` bound to that process. `--standalone` is mandatory: an already-running shared service reuses the environment of its first launch, so a profile exported in another terminal would be ignored. `ocp` refuses a blank profile and `--server` (exit 64).

Precedence with a profile: `MODEL_ROUTER_PROFILE` → `options.configPath` → `MODEL_ROUTER_CONFIG` → `config.local.json` → user config → `config.json`. A profile file wins over `options.configPath`; the plugin warns once per activation and logs `profile: … configPath-ignored=…` in the debug log. When the variable is unset, resolution is unchanged.

Fail-open: a name with `/`, `..`, `.` or any unsafe character is rejected (warning, global config); a valid but missing profile warns and falls back; an existing profile with invalid JSON warns with its path and disables routing for that delegation without crashing. `input.model` still wins over everything.

`ocp` is installed as a standalone script (see [`Installation`](#ocp-launcher)); no symlink into a checkout is needed. Run `ocp --help` for usage.

### TUI sidebar

The package exposes a TUI entry at `./tui` (`tui.jsx`), loaded by the OpenCode TUI plugin host. It appends a **session sidebar** section only — there is no global/home sidebar and no Desktop surface.

The section shows `Model Router`, then `active: <name> (launch)` when `MODEL_ROUTER_PROFILE` is bound to the process, or `active: <name> (global)` when `model-router.config.json` is a symlink resolving into the profiles directory, else `active: global`. It lists the profiles from `<profilesDir>` (sorted) with `*` on the active one, or `no profiles`. It reads the environment and profiles directory when the session sidebar mounts. `(launch)` requires `<profilesDir>/<name>.json` to exist; a missing or invalid profile falls through. `(global)` is detected only from `MODEL_ROUTER_CONFIG` (or `XDG_CONFIG_HOME`/`~/.config` `opencode/model-router.config.json`) resolving into `<profilesDir>`. Plugin `options.configPath` and `config.local.json` are not visible to the TUI. A launch-bound profile is fixed for the process; a global config switch appears on the next session sidebar mount. Under `XDG_CONFIG_HOME`, set `MODEL_ROUTER_PROFILES` explicitly if profiles are not in `~/.config/opencode/model-router.profiles`.

## Profile inheritance (`extends`)

A profile can carry only the distribution (`categories`, `rules`, `defaultCategory`) and inherit the infrastructure (`classification`, `audit`, `debug`) from a base file. `extends` is a string path resolved relative to the **real path of the active config file (symlinks followed)** — when `model-router.config.json` is a symlink into `model-router.profiles/`, a relative `../` resolves from the profile's directory, not the symlink's. A leading `~/` and `{env:VAR}` are expanded.

Base `~/.config/opencode/router.base.json`:

```json
{
  "classification": { "provider": "laya", "baseUrl": "https://laya.example.com", "path": "/v1/systemone" },
  "audit": { "enabled": true, "path": "audit.jsonl" }
}
```

Profile `~/.config/opencode/model-router.profiles/work.json`:

```json
{
  "extends": "../router.base.json",
  "categories": {
    "code": { "balanced": ["p/sonnet"] },
    "default": { "balanced": ["p/haiku"] }
  }
}
```

Merge rules: the base is loaded first, then the current file overrides it, recursively on objects. Arrays are **replaced**, never concatenated (the profile's `categories.code.balanced` replaces the base list). `extends` itself is removed from the effective config. Chains are allowed up to depth 3. A cycle (detected on real paths), an over-deep chain, or a missing/invalid base logs `extends error: …` and keeps the current file's own config — never throws. The `loaded:` debug summary reports `extends=<resolved path|none>`.

## Hosted Laya example

Keep the credential outside `opencode.json`; see [Authentication](docs/authentication.md).

```json
{
  "plugins": [
    {
      "package": "github:LFZDavid/opencode-model-router#v0.2.3",
      "options": {
        "baseUrl": "https://laya.example.com",
        "path": "/v1/systemone",
        "token": "{file:~/.config/opencode/secrets/laya-key}"
      }
    }
  ]
}
```

```bash
mkdir -p ~/.config/opencode/secrets
printf '%s' '<your-value>' > ~/.config/opencode/secrets/laya-key && chmod 600 ~/.config/opencode/secrets/laya-key
```

OpenCode resolves `{file:...}` before the plugin receives its options.

### Keeping it up to date

Git/npm installs download into the OpenCode cache; **no `git clone`** is needed. Cloning only concerns local directory, `file://` and symlink methods.

1. Edit the tag in `opencode.json`: `#v0.2.3` → `#vX.Y.Z`.
2. Reloading the config installs the new version into a **new** cache directory. If the server does not reload, run `opencode service restart`.
3. Without editing the file: `opencode plugin update 'github:LFZDavid/opencode-model-router#v0.2.3'`.
4. Rollback: set the previous tag back. For strict immutability, pin the full SHA: `git+https://github.com/LFZDavid/opencode-model-router.git#<sha40>`.
5. Verify what runs:
   ```bash
   grep 'model-router' ~/.local/share/opencode/log/opencode.log | tail -3
   opencode plugin list
   ls -d ~/.cache/opencode/npm/git-opencode-model-router-*
   ```
6. Purge old versions (destructive, then restart): `rm -rf ~/.cache/opencode/npm/git-opencode-model-router-*`

## Options

| Option | Effect |
| --- | --- |
| `configPath` | Select the config file explicitly. |
| `baseUrl` | Override `classification.baseUrl`. |
| `path` | Override `classification.path`. |
| `timeoutMs` | Override `classification.timeoutMs`. |
| `token` | Provide the Laya credential directly after OpenCode reference expansion. |

Config precedence is `MODEL_ROUTER_PROFILE` (per-launch profile) → `options.configPath` → `MODEL_ROUTER_CONFIG` → `config.local.json` → user config (`$XDG_CONFIG_HOME/opencode/model-router.config.json`, default `~/.config/opencode/model-router.config.json`) → `config.json`. Token precedence is `options.token` → `classification.auth.tokenFile` → the environment named by `classification.auth.tokenEnv` → `classification.auth.type: "integration"` → none. Option fields only override the keys they set; all other config remains unchanged.

See [Configuration](docs/CONFIGURATION.md) for the complete schema and routing reference. List models available to this OpenCode instance with:

```bash
opencode api GET /api/model | jq
```

## Debug

Set `debug.enabled: true` for decision logs, `debug.verbose: true` for a short prompt excerpt, or `debug.dryRun: true` to log dynamic routing decisions without applying `input.model`. `debug.dryRun` applies to dynamic routing only: static `roles`/`agents` assignment and the root default are still applied at startup. `debug.path` controls the log path; relative paths resolve beside the selected config file. Startup output shows `unknown=[...]` for configured model refs absent from the live registry. `MODEL_ROUTER_DEBUG=1` and `MODEL_ROUTER_DRY_RUN=1` force the corresponding modes.

## Troubleshooting

- **Plugin not loaded**: inspect the debug log, then run `opencode plugin list`.
- **`Duplicate plugin ID`**: remove one declaration; do not combine a `plugins` entry with an auto-scanned install.
- **`must be a directory`**: point the entry at the repository directory, not `index.js`.
- **`inactive: no token`**: configure one of the [authentication methods](docs/authentication.md).
- **Routing inactive**: check `unknown=[...]`, enable debug, and make sure `dryRun` is not active.
- **Model did not change**: an `input.model` explicitly set by the caller always wins.

## Limits

- Thinking levels are controlled only through model variants (`model#variant`).
- The `vision` category needs a multimodal model.
- Routing uses the live model registry; unknown references are ignored.

## Develop

```bash
node test/router.test.js
```

CI checks syntax, runs the tests, and validates `config.json` with `jq`.

## License

MIT © David LFZ. See [LICENSE](LICENSE).
