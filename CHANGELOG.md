# Changelog

All notable changes to this project. Format: [Keep a Changelog](https://keepachangelog.com/en/1.1.0/), versioning: [SemVer](https://semver.org/).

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
