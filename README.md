# opencode-model-router

OpenCode V2 plugin that routes `subagent`/`task` delegations from prompt context. Routing is fail-open, so errors never block delegation, and an explicit `input.model` from the caller always wins.

## How it decides

1. **Cache** — reuse a decision for the same prompt and config while `cacheTtlMs` is valid.
2. **Laya** — classify with `POST {baseUrl}{path}` when Laya is configured and authenticated.
3. **Light model** — try the optional OpenAI-compatible fallback classifier.
4. **Rules** — check `rules.strong`, then `rules.weak`.
5. **Default** — use `defaultCategory` at level `balanced`.

Any lookup failure continues to the next step.

## Quick start: hosted Laya

Keep the credential outside `opencode.json`; see [Authentication](docs/authentication.md).

```json
{
  "plugins": [
    {
      "package": "github:LFZDavid/opencode-model-router#v0.2.0",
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

> The shipped config is an example: replace the `categories` with your own valid model refs. See the warning in [docs/CONFIGURATION.md](docs/CONFIGURATION.md#categories) (no automatic mode; nothing routes without it).

## Installation

| Method | Entry | Clone required | Update mode |
| --- | --- | --- | --- |
| GitHub tag | `github:LFZDavid/opencode-model-router#v0.2.0` | No; OpenCode fetches it | Select a new tag |
| GitHub branch | `github:LFZDavid/opencode-model-router#main` | No; OpenCode fetches it | Refresh the cached checkout |
| GitHub SHA | `github:LFZDavid/opencode-model-router#<sha>` | No; OpenCode fetches it | Select a new commit SHA |
| Local directory | `/absolute/path/opencode-model-router` | Yes, if not present | Pull or edit that directory |
| File URL | `file:///absolute/path/opencode-model-router` | Yes, if not present | Pull or edit that directory |
| Relative path | `../opencode-model-router` | Yes, if not present | Pull or edit that directory |
| Config plugins directory | `<config>/plugins/opencode-model-router/` symlink or copy | Yes for source | Update source or replace copy |

Use a directory: a single `.js` file is rejected. `link:` specs are unsupported. Never declare the plugin twice, including both a config entry and a plugins-directory entry, or OpenCode reports `Duplicate plugin ID`. The package is not published to npm yet.

Equivalent CLI form: `opencode plugin add '<spec>'`. GitHub installs are cached under `~/.cache/opencode/npm/`.

### Keeping it up to date

Git/npm installs download into the OpenCode cache; **no `git clone`** is needed. Cloning only concerns local directory, `file://` and symlink methods.

1. Edit the tag in `opencode.json`: `#v0.2.0` → `#vX.Y.Z`.
2. Reloading the config installs the new version into a **new** cache directory. If the server does not reload, run `opencode service restart`.
3. Without editing the file: `opencode plugin update 'github:LFZDavid/opencode-model-router#v0.2.0'`.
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

Config precedence is `options.configPath` → `MODEL_ROUTER_CONFIG` → `config.local.json` → `config.json`. Token precedence is `options.token` → the environment named by `classification.auth.tokenEnv` → none. Option fields only override the keys they set; all other config remains unchanged.

See [Configuration](docs/CONFIGURATION.md) for the complete schema and routing reference. List models available to this OpenCode instance with:

```bash
opencode api GET /api/model | jq
```

## Debug

Set `debug.enabled: true` for decision logs, `debug.verbose: true` for a short prompt excerpt, or `debug.dryRun: true` to log without applying a model change. `debug.path` controls the log path; relative paths resolve beside the selected config file. Startup output shows `unknown=[...]` for configured model refs absent from the live registry. `MODEL_ROUTER_DEBUG=1` and `MODEL_ROUTER_DRY_RUN=1` force the corresponding modes.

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
