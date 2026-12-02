# Authentication

## Principle

The credential is never stored in `opencode.json`. That file contains only a non-secret reference that OpenCode resolves, or no reference at all when the router config names a token file.

## Method 1: plugin `tokenFile` (recommended, no options needed)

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

## Method 2: OpenCode file reference

Use `{file:~/...}` as the option token. OpenCode resolves the file reference before the plugin runs, so the plugin receives the credential without reading the file itself.

```json
{
  "token": "{file:~/.laya-token}"
}
```

OpenCode reads it again on each plugin call, so credential rotation needs no restart.

## Method 3: environment reference

Use `{env:VAR}` when the variable is present in the OpenCode server process. Bun automatically loads only `.env` files from the directory where OpenCode is launched. It does not discover `~/.config/opencode/.env`, and an already-running server keeps the environment captured at startup.

After changing an environment variable, restart the OpenCode service.

## Method 4: OpenCode service environment

Set the service variable through OpenCode:

```bash
opencode service set env LAYA_API_KEY '<value>'
```

OpenCode stores the value with mode `0600` and injects it into the service environment. Restart the service before using the new value.

## Security and failure behavior

- The plugin never logs the credential. Debug output identifies only its source: `options`, `file:<path>`, `env:<NAME>`, or `none`.
- A missing credential makes Laya inactive with `inactive: no token`. When a `tokenFile` was configured but failed, the log names the cause (`tokenFile unreadable: <path>` or `tokenFile empty: <path>`) and the plugin still tries `tokenEnv` before disabling Laya. Delegations continue through the remaining routing chain.
- A token file readable by group or other logs `tokenFile permissions: <path> is readable by group/other`; this is a warning only.
- The optional fallback classifier has a separate, independent credential. A failing fallback `tokenFile` falls back to the fallback's own `tokenEnv`; the Laya token is never reused.
- Keep secret files outside tracked directories and use the narrowest file permissions.

## Rotating a credential

For `tokenFile`, replace the file content; no restart is required because the plugin reads the file on each activation. For `{file:...}`, OpenCode also reads the file per call. For environment-based methods, update the variable and restart the server process.
