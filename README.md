# opencode-model-router

OpenCode V2 plugin that picks the model/variant for `subagent`/`task` delegations based on the prompt. It only sets the model when the caller did not pass one explicitly (`input.model` always wins).

## How it decides

1. **Cache** — same prompt + config within `cacheTtlMs` → cached decision, no lookup.
2. **Laya classifier** — `POST {baseUrl}{path}`; returns category + level if confidence ≥ `minConfidence` (level applied only if ≥ `levelMinConfidence`).
3. **Light model** — optional OpenAI-compatible fallback classifier (`classification.fallback`, off by default).
4. **Rules** — `rules.strong` then `rules.weak` keyword match on the prompt.
5. **Default** — `defaultCategory`, level `balanced`.

Fail-open: any error is swallowed; the delegation is never blocked. Without a token (`auth` not satisfiable) or a non-`laya` provider, steps 2–3 are skipped and rules apply directly, no network call.

## Install

Pick one:

- **npm**: `npm i -g opencode-model-router` → `{ "plugins": [{ "package": "opencode-model-router" }] }`
- **Local dir** (directory only, a `.js` file is rejected): `{ "package": "/abs/path/opencode-model-router" }`
- **GitHub tag**: `{ "package": "github:LFZDavid/opencode-model-router#v0.1.1" }` (upgrade = new tag)
- **Copy/symlink** into `<config>/plugins/opencode-model-router/` (auto-scan, hot-reload)

⚠️ Never declare it twice (symlink **and** `plugins` entry): `Duplicate plugin ID`.

## Configuration

For GitHub/npm installs, **recommended**: keep private config outside the repository and set `options.configPath` in `opencode.json`. This path survives OpenCode copying the plugin into its npm cache.

```json
{
  "plugins": [
    {
      "package": "github:LFZDavid/opencode-model-router#v0.1.1",
      "options": {
        "configPath": "/home/alice/.config/opencode/model-router.json"
      }
    }
  ]
}
```

Config resolution, first match wins:

1. `options.configPath` (non-empty plugin option; recommended for GitHub/npm installs)
2. `MODEL_ROUTER_CONFIG` (env path)
3. `config.local.json` next to `index.js` (git-ignored, put real models here for source installs)
4. `config.json` next to `index.js` (generic example)

Startup debug line shows the absolute file used: `config=/home/alice/.config/opencode/model-router.json`. `{env:VAR}` values are expanded.

| Block | Content |
|-------|---------|
| `categories` | `{category: {economy\|balanced\|premium: [refs]}}`, ref = `provider/model` or `provider/model#variant` |
| `defaultCategory` / `enabled` | fallback category (`default`) / `false` disables plugin |
| `rules.strong` / `rules.weak` | `{category: [keywords]}` per rule tier, matched in the prompt |
| `classification` | `provider` (`laya`), `baseUrl`, `path`, `timeoutMs` (3500), `minConfidence` (0.65), `levelMinConfidence` (0.5), `cacheTtlMs`, `auth`, `fallback` |
| `classification.auth` | `{type: none\|bearer\|header, tokenEnv}` — token read from the env var named by `tokenEnv` |
| `classification.fallback` | `enabled`, `baseUrl`, `path`, `model`, `timeoutMs`, `maxTokens`, `temperature` |
| `audit` | `enabled`, `path` (JSONL decision log) |
| `debug` | `enabled`, `verbose` (adds 200 chars of prompt), `dryRun` (log only), `path` |

Refs must exist in the live registry; unknown refs are ignored (listed in debug output).

## Listing your models

```bash
opencode api GET /api/model | jq '.[].id'
```

## Environment, debug

- `MODEL_ROUTER_CONFIG` — explicit config path (after `options.configPath`)
- `MODEL_ROUTER_DEBUG=1` / `MODEL_ROUTER_DRY_RUN=1` — force debug / dry-run
- `<auth.tokenEnv>` — variable holding the classifier token
- Debug: load summary + one line per delegation in `debug.log`; `dryRun` logs without applying.

## Limits

- Thinking control only via **variants** (`model#variant`).
- `vision` category expects a multimodal chat model.
- No coupling to agents/profiles: uses `ctx.model.list()` only.

## Tests

```bash
node test/router.test.js
```

CI (`.github/workflows/ci.yml`): syntax check, tests, `jq` on `config.json`.

## License

MIT © David LFZ — see [LICENSE](LICENSE).
