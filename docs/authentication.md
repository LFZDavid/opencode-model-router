# Authentication

## Principle

The credential is never stored in `opencode.json`. That file contains only a non-secret reference that OpenCode resolves, or no reference at all when the router config names a token file.

## Method 1: reuse an OpenCode integration (recommended, no secret duplication)

Reference an existing OpenCode integration instead of copying its credential:

```json
{
  "classification": {
    "provider": "laya",
    "baseUrl": "https://classifier.example.com",
    "auth": { "type": "integration", "integrationID": "opencode" }
  }
}
```

The plugin calls `ctx.integration.connection.active(integrationID)` then
`ctx.integration.connection.resolve(connection)` and reads the credential value:
`value.key` when `value.type === "key"`, `value.access` when `value.type === "oauth"`.
The secret never appears in the router config, logs, or audit. When no connection is
active, resolution fails, or the value is empty, the plugin logs only the cause
(`integration not connected: <id>`, `integration credential empty: <id>`,
`integration resolve failed: <id>: <message>`) and falls through to the next source.
The same `auth` shape works under `classification.fallback.auth`; the fallback
resolves its own integration independently and never inherits the Laya token.

Token precedence for both classifiers: `options.token` (Laya only) →
`auth.tokenFile` → `auth.tokenEnv` → `auth.type: "integration"` → none.

## Method 2: plugin `tokenFile` (no options needed)

Set `classification.auth.tokenFile` in the router config. The plugin reads the file itself on every activation, so a GitHub install with a user config needs no `options` entry at all.

```json
{
  "classification": {
    "provider": "laya",
    "baseUrl": "https://classifier.example.com",
    "auth": {
      "type": "bearer",
      "tokenFile": "~/.laya-token"
    }
  }
}
```

The path may be absolute or start with `~/`. Surrounding whitespace and CR/LF are trimmed. Store the token outside tracked directories and restrict permissions:

```bash
printf '%s' '<value>' > ~/.laya-token
chmod 600 ~/.laya-token
```

Never commit the secret file. Precedence for the Laya token: `options.token` → `auth.tokenFile` → `auth.tokenEnv` → none. If the file is missing, unreadable, or empty, the plugin logs the cause (`tokenFile unreadable: <path>` or `tokenFile empty: <path>`) without printing the content, then falls through to `auth.tokenEnv`. Laya is disabled only when no source yields a token. An `auth` object without an explicit `type` still resolves the file; only `type: "none"` skips resolution. A file readable by group or other also logs a non-blocking `tokenFile permissions` warning.

The fallback classifier never inherits this token. It can declare its own `tokenFile`/`tokenEnv` under `classification.fallback.auth`.

## Method 3: OpenCode file reference

Use `{file:~/...}` as the option token. OpenCode resolves the file reference before the plugin runs, so the plugin receives the credential without reading the file itself.

```json
{
  "token": "{file:~/.laya-token}"
}
```

OpenCode reads it again on each plugin call, so credential rotation needs no restart.

## Method 4: environment reference

Use `{env:VAR}` when the variable is present in the OpenCode server process. Bun automatically loads only `.env` files from the directory where OpenCode is launched. It does not discover `~/.config/opencode/.env`, and an already-running server keeps the environment captured at startup.

After changing an environment variable, restart the OpenCode service.

## Method 5: OpenCode service environment

Set the service variable through OpenCode:

```bash
opencode service set env LAYA_API_KEY '<value>'
```

OpenCode stores the value with mode `0600` and injects it into the service environment. Restart the service before using the new value.

## Security and failure behavior

- The plugin never logs the credential. Debug output identifies only its source: `options`, `file:<path>`, `env:<NAME>`, `integration:<id>`, or `none`.
- A missing credential makes Laya inactive with `inactive: no token`. When a `tokenFile` was configured but failed, the log names the cause (`tokenFile unreadable: <path>` or `tokenFile empty: <path>`) and the plugin still tries `tokenEnv` before disabling Laya. Delegations continue through the remaining routing chain.
- A token file readable by group or other logs `tokenFile permissions: <path> is readable by group/other`; this is a warning only.
- The optional fallback classifier has a separate, independent credential. A failing fallback `tokenFile` falls back to the fallback's own `tokenEnv`; the Laya token is never reused.
- Keep secret files outside tracked directories and use the narrowest file permissions.

## Rotating a credential

For `tokenFile`, replace the file content; no restart is required because the plugin reads the file on each activation. For `{file:...}`, OpenCode also reads the file per call. For environment-based methods, update the variable and restart the server process.
