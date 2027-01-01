# Koine developer bridge

The developer bridge is a local, authenticated HTTP API for AI agents, scripts
and developer tools. It is disabled by default and lives in the normal Koine
build.

## Enabling

1. Open **Settings -> About** and click the version number five times to enable
   developer mode.
2. Open **Settings -> Developer**.
3. Click **Enable...**, complete the five security acknowledgement steps, and
   set a debug password (at least 8 characters), port (default `17331`) and IP
   whitelist.
4. Use `tools/koine-dev.mjs` or call the HTTP API directly.

Disabling developer mode stops the bridge and clears every active session. The
bridge also stops on application exit; if it was enabled it starts again on the
next launch using the saved configuration.

Configuration is stored in the Koine config directory (`dev-bridge.toml`), with
the password hashed using Argon2 and, on Unix, file permissions `0600`. The
plaintext password is never stored.

## Security model

- The listener only runs while developer mode and the bridge are enabled.
- Default whitelist: `127.0.0.1` and `::1`; binding is loopback-only for a
  loopback whitelist.
- A password is required to create a session (`POST /v1/auth`). Sessions are
  random 256-bit bearer tokens, bound to the authenticating IP, expire after 12
  hours and can be revoked.
- Failed authentication attempts are limited to 8 per IP per minute.
- POST requests require `Content-Type: application/json`; all requests require
  a Host header matching the connected peer (or `localhost` for loopback).
- Body size is limited to 32 MiB, at most 32 requests run concurrently, and
  frontend commands time out after 30 seconds.
- The API exposes document editing, whitelisted editor commands, settings read,
  build log read and plugin inspection/reload. It does not expose arbitrary
  shell execution or arbitrary URL downloads.
- The transport is plain HTTP. Do not add non-loopback whitelist entries on an
  untrusted network.

## Protocol v1

### Health

```http
GET /v1/health
```

Returns `ok`, `protocol`, `app`, `version` and the supported `features` list.
No authentication is required.

### Authentication

```http
POST /v1/auth
Content-Type: application/json

{"password":"your debug password"}
```

Returns `{"ok":true,"token":"<token>"}`. Use `Authorization: Bearer <token>` on
every RPC call.

### RPC

```http
POST /v1/rpc
Content-Type: application/json
Authorization: Bearer <token>

{"method":"editor.status","params":{}}
```

Success: `{"ok":true,"result":{...}}`.

RPC failure: HTTP 200 with
`{"ok":false,"error":{"code":"rpc_failed","message":"..."}}`.

Malformed requests, authentication failures and transport errors use non-200
HTTP status codes.

### Methods

| Method | Parameters | Result |
|---|---|---|
| `app.info` | none | App/version/protocol/plugin API/features/plugin count |
| `editor.status` | none | Active document, all open documents, root path, build/watch flags |
| `documents.list` | none | Open document summaries |
| `documents.read` | optional `id` (`path` or `active`) | Live document text and metadata |
| `documents.write` | `text`, optional `id` | Replaces a live document through the editor transaction path (undoable) |
| `documents.open` | `path` | Opens a file in a tab |
| `commands.invoke` | `command`, optional `args` | Runs a whitelisted editor command |
| `settings.read` | none | Current UI settings |
| `plugins.list` | none | Installed plugins |
| `plugins.inspect` | `id` or `path` | Plugin info or parsed manifest |
| `plugins.reload` | none | Reloads the plugin registry (development plugins included) |
| `plugins.setEnabled` | `id`, `enabled` | Enables/disables an installed user plugin |
| `diagnostics.info` | none | Version, OS/arch, debug flag, features, plugin count |
| `logs.read` | none | Latest build log text |

Whitelisted `commands.invoke` names: `save`, `saveAll`, `build`, `cancelBuild`,
`reloadPreview`, `setViewMode` (`edit` / `split` / `preview`),
`setSidebarTab` (`files` / `outline` / `symbols` / `stats`), `toggleSidebar`,
`closeDoc`.

`documents.write` edits the in-memory editor buffer; it does not save to disk.
Call `commands.invoke` with `save` or `saveAll` to persist.

## CLI

`tools/koine-dev.mjs` is a zero-dependency Node.js CLI for the bridge.

```sh
export KOINE_DEV_PASSWORD='your debug password'
node tools/koine-dev.mjs doctor
node tools/koine-dev.mjs status
node tools/koine-dev.mjs docs
node tools/koine-dev.mjs read /path/to/doc.tex
node tools/koine-dev.mjs write /path/to/doc.tex --file ./replacement.tex
node tools/koine-dev.mjs open /path/to/doc.tex
node tools/koine-dev.mjs command build
node tools/koine-dev.mjs plugins list
node tools/koine-dev.mjs plugins inspect tex
node tools/koine-dev.mjs plugins reload
node tools/koine-dev.mjs logs
node tools/koine-dev.mjs settings
```

Options: `--host`, `--port`, `--password`, `--timeout`, `--json`, `--file`,
`--args`. `--json` produces stable machine-readable output for automation.
A local `.koine-dev.json` file (`{"koine":{"host":"127.0.0.1","port":17331}}`)
may store non-secret defaults; avoid putting passwords in project files.

## Notes

- `documents.read` / `documents.write` operate on open tabs. Open a file with
  `documents.open` first if it is not already open.
- The developer bridge is separate from plugin UI panels. Plugin panels are
  shown in the rightmost column to the right of the preview pane.
