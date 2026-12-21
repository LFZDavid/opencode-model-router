# Changelog

All notable changes to this project. Format: [Keep a Changelog](https://keepachangelog.com/en/1.1.0/), versioning: [SemVer](https://semver.org/).

## [0.6.1]

### Fixed
- Static per-agent assignment no longer skips mapped custom agents when `ctx.agent.transform` runs before OpenCode loads Markdown agents (`editor.get`/`editor.list` only see built-ins at that point). Each mapped agent is passed to `editor.update` directly; per-agent errors remain fail-open.

## [0.6.0]

### Added
- Static per-agent model assignment from the active profile: `roles` (8 keys: `small_low`, `small_medium`, `small_high`, `default_medium`, `default_high`, `code_high`, `vision_medium`, `large`) and `agents` (agent id → role name). Each value is a `provider/model[#variant]` ref; per-agent models are applied at startup through `ctx.agent.transform`.
- Root default model: set at startup from `roles.default_high` through `ctx.model.transform` (`editor.default.set(providerID, modelID)`), without a variant (OpenCode has no variant slot on the root default).
- `enabled: false` now disables only dynamic routing (Laya/rules/hook); the static `roles`/`agents` assignment is still applied.
- Fail-open per agent: an agent absent from `agents` keeps OpenCode's default/inherited model, an unknown role or malformed ref is skipped and only logged in debug (`static skip …`), and a missing `roles` object is a no-op. No crash on invalid refs or missing transform APIs.
- Docs: README "Static model assignment", `docs/CONFIGURATION.md` `roles`/`agents` reference, `docs/GUIDE.md` note that changing a profile requires restarting/reloading OpenCode for the static assignment to take effect.

## [0.5.0]

### Added
- TUI sidebar (`./tui` → `tui.jsx`): appends a `sidebar.content` section listing the model-router profiles and the active profile. `active: <name> (launch)` comes from `MODEL_ROUTER_PROFILE`, `active: <name> (global)` from a `model-router.config.json` symlink resolving into the profiles directory, otherwise `active: global`; `no readable profiles` when the directory is empty, unreadable or has no valid entries. Session sidebar only, no Desktop or home sidebar.
- `sidebar-data.js`: zero-dependency helpers `expandHome`, `profilesDir`, `readProfileNames`, `activeProfile`, shared by the TUI entry and tests.
- Tests for profile listing (sort/filter), missing directory, `~` expansion, launch name, global symlink detection and the no-profile case.

## [0.4.0]

### Added
- Per-launch profile selection: `MODEL_ROUTER_PROFILE=<name>` loads `<profilesDir>/<name>.json` (`MODEL_ROUTER_PROFILES`, default `~/.config/opencode/model-router.profiles`) for the delegations of that process. It takes precedence over `options.configPath`, `MODEL_ROUTER_CONFIG`, `config.local.json`, the user config and the shipped `config.json`; when the variable is unset, resolution is unchanged.
- `scripts/ocp <profile> [args...]` wrapper: forwards a trailing `.json`, requires `--standalone` (a shared OpenCode service reuses its first launch environment), refuses a blank profile or `--server` with exit code 64, and exports `MODEL_ROUTER_PROFILE` for that process only.
- Safe name validation (no `/`, `\`, `.`/`..`, absolute paths) and fail-open handling: unknown profile → warning + global fallback; invalid profile JSON → warning with path + no routing; warnings emitted once per activation and `profile:` recorded in the debug log.
- Docs: README "Profile per launch", `docs/CONFIGURATION.md` file resolution, standalone `ocp` install (no clone required), and tests for precedence, fallbacks, warnings-once and process isolation.
- Native `model_router_profile` tool (`ls` / `switch` / `show`) registered via `ctx.tool.transform` + `editor.add`, so profiles can be switched from inside OpenCode without the `scripts/router-profile.sh` checkout (unavailable on `github:` installs) and without a restart.
- Exported helpers `profilesDir`, `listProfiles`, `activateProfile`, `showProfile` (JS port of the script, `configPath` as a parameter).

### Security
- `switch` constrains the symlink target to the profiles directory (a profile symlink escaping it is refused), uses a unique temp symlink + `renameSync` for an atomic swap, keeps a `.bak` backup when `force` replaces a regular file, and rejects path-traversal names.
- `show` returns only real path, `baseUrl`, `defaultCategory`, category names and `dryRun` — never `classification.auth` or tokens.

## [0.3.4]

### Fixed
- Word-boundary keyword matching: `rules` keywords now match whole words only, so `test` no longer matches `latest`, `fix` no longer matches `prefix`, `code` no longer matches `decode`, and `api` no longer matches `rapid`. Multi-word keywords (`capture d'écran`) are bounded only at their extremities; matching stays case-insensitive, with an `includes` fallback if the boundary regex cannot be built.

## [0.3.3]

### Docs
- Add `docs/GUIDE.md`: placeholder-only step-by-step walkthrough for the recommended base + profiles setup — prerequisites, plugin install, target layout, base file, first profile, activation, verification with `dryRun`, profile switching, multi-machine sharing, and troubleshooting. Linked from `README.md` (Installation and Recommended layout) and `AGENT_INSTALL.md`.

## [0.3.2]

### Docs
- Document the **base + profiles** layout as the recommended configuration: a per-machine base (`classification`, `audit`, `debug`) inherited by versionable profiles (`categories`, `rules`, `defaultCategory`) through `extends`. New README section "Recommended layout: base + profiles" (tree, setup commands, no secrets, symlink-real-path resolution, arrays replaced, depth 3), a short "Base + profiles" section in `docs/CONFIGURATION.md`, and an `AGENT_INSTALL.md` recommendation for multi-machine / multiple Laya server setups.
- Ship `examples/base.example.json` and `examples/profile.example.json` (placeholders only, no real URL or token). Added `examples` to the published `files` list.

## [0.3.1]

### Fixed
- `extends` resolution through a symlinked config: the active config path (`~/.config/opencode/model-router.config.json`, a symlink into `model-router.profiles/`) is canonicalised with `fs.realpathSync` before resolving a relative `extends`, so `../model-router.base.json` now resolves from the profile's real directory instead of the symlink's (`~/.config/model-router.base.json`, missing). Cycle detection still keys on real paths. `scripts/router-profile.sh` `resolve_extends_path()` canonicalises the declaring file with `realpath` before resolving `../`, keeping `show`/`--check` correct on symlinked profiles.

## [0.3.0]

### Added
- `extends` / profile inheritance: a profile can carry only its distribution and inherit the infrastructure from a base file. The path resolves relative to the declaring file (with `~/` and `{env:VAR}`), chains up to depth 3, arrays are replaced, and cycles/missing bases fail open. `scripts/router-profile.sh` uses the merged config for `ls`/`show`/`--check`.

## [0.2.9]

### Added
- `scripts/router-profile.sh`: `--help`/`-h` usage output and explicit usage exit codes (64 on usage error, while `--check` keeps 0/1/2).

## [0.2.8]

### Added
- `scripts/router-profile.sh`: switch between config profiles stored outside the repository (`ls`, `<name>`, `show`, `--check`, `--force`); the plugin re-reads the active config on each delegation, so no restart is needed.
- README section "Switching configurations" and an `AGENT_INSTALL.md` reminder: profiles hold private URLs and must never be committed.

## [0.2.7]

### Docs
- Use `#master` in every install spec: the default branch of this repository is `master`, and the previous `main`-branch spec failed to resolve (it fell back to SSH and reported a misleading `Permission denied (publickey)`).
- Rewrite the README quick start: one-line `opencode.json` entry, copy `config.json` to `~/.config/opencode/model-router.config.json` and replace the `your-provider/...` refs with models listed by `opencode api GET /api/model`, restart and verify `loaded: config=… unknown=[]`, and note that `#master` tracks the branch (may break) while a `#vX.Y.Z` tag freezes it.

## [0.2.6]

### Fixed
- Fallback `maxTokens` headroom for reasoning models: the default is now 200 (shipped example `config.json`: 300). A tight budget was consumed by `reasoning_content`, leaving `content` empty with `finish_reason=length`.

## [0.2.5]

### Fixed
- Fallback parse diagnostics: miss logs now report a cause (`invalid json`, `no content`, `missing category`, or category not in the allowed list) plus `finish_reason` and `model`; when `debug.enabled` is true a truncated raw snippet of the offending response is logged.

## [0.2.4]

### Added
- `auth.type: "integration"` (with `auth.integrationID`) for `classification.auth` and `classification.fallback.auth`: the plugin resolves the credential from OpenCode (`ctx.integration.connection.active()` → `.resolve()`) and uses `Credential.Value.key` (key type) or `.access` (OAuth). No secret is duplicated into the router config, logs, or audit.
- Token precedence extended to `options.token` → `auth.tokenFile` → `auth.tokenEnv` → `auth.type: "integration"` → none. Unresolved integrations log only the cause and fall through; the fallback keeps its own credential and never inherits the Laya token.
- `fallback.headers` and `classification.auth.headers`: optional extra request headers merged after `Content-Type`/auth; empty values never overwrite an existing header such as `Authorization`.

### Changed
- `makeClassifier` accepts an optional context argument so the classifier can resolve integrations; the existing `(config, tokenOrAuth, log)` call signature still works.

## [0.2.3]

### Added
- `classification.auth.tokenFile` (absolute or `~/...`): the plugin reads the Laya token from a file declared in the config, so a GitHub install with a user config needs no `options` at all. The shipped `config.json` keeps `auth: { "type": "none" }`; `tokenFile` is documented, not a default.
- Token precedence updated to `options.token` → `auth.tokenFile` → `auth.tokenEnv` → none. The `loaded:` summary reports `token=options`, `token=file:<path>`, `token=env:<NAME>`, or `token=none`.
- `classification.fallback.auth` accepts its own `tokenFile`/`tokenEnv`; it still never inherits the Laya token.
- Default user config at `$XDG_CONFIG_HOME/opencode/model-router.config.json` (`~/.config/opencode/model-router.config.json`), read after `config.local.json` and before the shipped `config.json`. No file is created; a missing file is skipped.
- One-line GitHub install: `{"plugins": ["github:LFZDavid/opencode-model-router#master"]}` needs no options when the user config exists.

### Fixed
- A missing, unreadable, or empty `tokenFile` no longer disables auth on its own: the plugin logs the cause (`tokenFile unreadable: <path>` / `tokenFile empty: <path>` or `tokenFile empty`) and falls through to `tokenEnv`. Delegations are never blocked; the content is never printed.
- An `auth` object with `tokenFile`/`tokenEnv` but no explicit `type` now resolves the token instead of silently sending an unauthenticated request. Only `type: "none"` skips resolution.
- The fallback classifier applies the same `tokenFile` → `tokenEnv` fallback with its own credentials, never the Laya token.
- A token file readable by group or other logs a non-blocking `tokenFile permissions: <path> is readable by group/other` warning.
- Laya token resolution is performed once per activation and the resolved auth is passed to the classifier, avoiding a second read per call.

## [0.2.2]

### Fixed
- `loaded:` debug summary is now emitted once per plugin activation instead of once per module. A hot reload (new activation, same module) logs again after option changes.
- The `loaded:` summary includes the effective `baseUrl` alongside the token source (`token=options|env:<NAME>|none`).

### Changed
- Private config thresholds lowered: `classification.minConfidence` 0.65 → 0.60, `classification.levelMinConfidence` 0.50 → 0.40. Code and example `config.json` defaults unchanged.

## [0.2.1]

### Fixed
- Concurrent identical classifier calls (duplicate `execute.before` hooks, plugin reloads) now share one in-flight Laya/fallback request via a process-wide map; entries are cleared on settle so failures are not cached.
- Default Laya timeout raised from 3500 ms to 5000 ms (`config.json`, code fallback, private config).

## [0.2.0]

### Added
- Plugin options `baseUrl`, `path`, `timeoutMs`, `token` (overlay on the config file; only listed keys replaced).
- `options.token` used as `Authorization: Bearer <token>` by default; `header` auth type uses `classification.auth.headerName`.
- Token precedence: `options.token` → `classification.auth.tokenEnv` → none.
- Debug line shows token source only (`token=options|env:<NAME>|none`), never the value.
- Debug line `inactive: no token` when auth is required and no token is available (delegation not blocked).
- Tests: `options.token` as Bearer, `options.baseUrl` overrides file config, missing token disables Laya and applies rules.
- README quick start for hosted Laya with a token.

### Changed
- `authHeaders` sends Bearer for any non-header auth type when a token is present.

## [0.1.1]

### Added
- `options.configPath` plugin option: highest-precedence config file (survives OpenCode npm cache copy).

## [0.1.0]

### Added
- Initial public release (MIT license, CI workflow, generic example `config.json`, English README).
- Routing of `subagent`/`task` delegations to a `provider/model#variant` chosen from the prompt.
- Decision chain: in-memory cache → Laya classifier → optional light model → strong rules → weak rules → default category.
- Laya level selection (`economy|balanced|premium`) with `levelMinConfidence`.
- Registry validation of refs (model and variant), `{env:VAR}` expansion, audit JSONL, debug log, dry-run.
- Fail-open behaviour: errors never block a delegation.
