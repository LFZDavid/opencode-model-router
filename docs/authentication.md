# Authentication

## Principle

The credential is never stored in `opencode.json`. That file contains only a non-secret reference that OpenCode resolves.

## Method 1: file reference (recommended)

Use `{file:~/...}`. OpenCode resolves the file reference before the plugin runs, so the plugin receives the credential without reading the file itself.

```json
{
  "token": "{file:~/.config/opencode/secrets/laya-key}"
}
```

Create the file and restrict access:

```bash
mkdir -p ~/.config/opencode/secrets
printf '%s' '<value>' > ~/.config/opencode/secrets/laya-key
chmod 600 ~/.config/opencode/secrets/laya-key
```

Never commit the secret file. OpenCode reads it again on each plugin call, so credential rotation needs no restart.

## Method 2: environment reference

Use `{env:VAR}` when the variable is present in the OpenCode server process. Bun automatically loads only `.env` files from the directory where OpenCode is launched. It does not discover `~/.config/opencode/.env`, and an already-running server keeps the environment captured at startup.

After changing an environment variable, restart the OpenCode service.

## Method 3: OpenCode service environment

Set the service variable through OpenCode:

```bash
opencode service set env LAYA_API_KEY '<value>'
```

OpenCode stores the value with mode `0600` and injects it into the service environment. Restart the service before using the new value.

## Security and failure behavior

- The plugin never logs the credential. Debug output identifies only its source: `options`, `env:<NAME>`, or `none`.
- A missing credential makes Laya inactive with `inactive: no token`. Delegations continue through the remaining routing chain.
- The optional fallback classifier has a separate, independent credential.
- Keep secret files outside tracked directories and use the narrowest file permissions.

## Rotating a credential

For `{file:...}`, replace the file content; no restart is required because OpenCode reads the file per call. For environment-based methods, update the variable and restart the server process.
