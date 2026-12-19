# rdp-eval

Evaluate a JS expression (may return a Promise) in the add-on's background page (or another extension frame) over the Firefox Remote Debugging Protocol.

- Desktop: `npx --yes web-ext@10.8.0 run -s . --verbose …`, read the port from `start-debugger-server <port>` in the log, then `node tools/rdp-eval/rdp_eval.js <port> Spotlight '<expr>'`.
- Fenix: `adb forward tcp:6123 localabstract:org.mozilla.firefox/firefox-debugger-socket`, then `node tools/rdp-eval/rdp_eval.js 6123 Spotlight '<expr>'`.
- Env: `TARGET=<regex>` (default `_generated_background_page`, e.g. `player.html`), `RELOAD=1` (reload add-on if the background sleeps – closes extension tabs!), `V=1` (protocol log).
- `PARENT=1`: evaluate in the privileged main process instead (addon name ignored; needs `--pref=devtools.chrome.enabled=true` on `web-ext run`), e.g. to grant a host permission via `ExtensionPermissions.add(id, perms, WebExtensionPolicy.getByID(id).extension)`.
