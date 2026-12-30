# Water Pump Controller v2

A plain HTML/CSS/JavaScript PWA for ESP32-C3 and Adafruit IO. No Android SDK, framework, bundler, or package dependencies.

## What changed
- **GET** latest status from `pump-input` on open, refresh, return to foreground, and every 5 seconds while visible (1 second while waiting for ACK).
- **POST** a manual relay-1 time command (whole minutes converted to seconds, such as `1-120` for 2 minutes) or `1-0` for STOP to `pump-command`.
- **Check & install update** reads `./firmware/manifest.json`, refreshes `pump-input` and `pump-ota-status`, and sends one `action: "update"` JSON command to `pump-ota-command` only after a newer image, confirmed device, matching boot ID, safe relay state, and user confirmation.
- START duration is limited to 1–60 whole minutes in both the app and firmware.
- Relay 2–4 command formats are implemented in `buildCommand()`, but their UI controls and network writes are disabled.
- Distinguishes cloud acceptance from a matching device ACK and latest relay status; records unresolved command outcome across reloads on this browser. Never sends a command on launch, reconnect, timeout or background polling.
- Optional remembered API key for auto login; stored only in local browser storage after explicit opt-in. Not a secure vault. Use a dedicated Adafruit account on a trusted device. Do not commit credentials. For production, place an authenticated backend between the frontend and Adafruit.
- Live command sending is disabled by default. START requires recent valid v1 status, OFF state, fault 0, and no pending command. STOP remains available during a reported fault but is disabled when status is offline or unknown. OTA also requires a recent safe pump status and confirmed, non-busy OTA status.
- The connection card shows the latest device report time. A green check marks a reported running pump; a red X marks a failed command; an octagonal overlay locks the controls while pump status is unknown.
- Current legacy integer 0/1 data is shown in diagnostics but is never interpreted as pump state.

## Setup and test
Read DEVICE_PROTOCOL.md first. Use a dummy feed/bench relay with real pump disconnected to test. Open the app, enter username and feed names (defaults: `pump-input`, `pump-command`, `pump-ota-status`, and `pump-ota-command`), enter the Adafruit API key locally, and optionally choose Remember key on this device. Enable live command sending only when ready. Save & fetch.

**Never place real account keys in source code or Git.** The settings opt-in is for a personal prototype: same-origin scripts and browser compromise can read stored keys. Use a scoped/dedicated account and a server-side proxy for production. The API key is sent only in the HTTPS X-AIO-Key header and never in URL.

## REST API
- GET https://io.adafruit.com/api/v2/{username}/feeds/pump-input/data/last
- POST https://io.adafruit.com/api/v2/{username}/feeds/pump-command/data
- POST JSON body: {"value":"1-20"} or {"value":"1-0"}
- GET https://io.adafruit.com/api/v2/{username}/feeds/pump-ota-status/data/last
- POST https://io.adafruit.com/api/v2/{username}/feeds/pump-ota-command/data with `value` set to the compact OTA command JSON string.

The OTA button fetches the same-origin `firmware/manifest.json` and checks the matching versioned binary with HEAD before showing a confirmation prompt. It creates a UUID request ID and an expiry 120 seconds ahead, using the latest OTA `boot_id` and `session_id`. Each POST is sent once; an uncertain response is not retried.

Cloud acceptance is not device execution. A matching device ACK is best-effort with the legacy string format; if unconfirmed, the UI says unknown and will not retry automatically. See DEVICE_PROTOCOL.md for details.

## Local development
Run `npm test` (Node 18+). Tests use mocks, never real commands. To serve the UI:
```bash
python -m http.server 8000
```
Open http://localhost:8000. To test on another phone, use HTTPS deployment for installability. Do not disable browser security if a CORS issue occurs.

## Manual Git update
Extract all files from the ZIP into the existing cloned repository root, replacing the old app files. Do not add a nested directory. Verify `git status` and run `npm test`. Then use:
```bash
git add index.html styles.css app.js api.js protocol.js manifest.webmanifest sw.js icon.svg package.json api.test.js protocol.test.js app.test.js README.md DEVICE_PROTOCOL.md .nojekyll
git commit -m "Add timed pump control and device status protocol"
git push origin main
```
Never add any API keys, .env files, or browser credentials. Alternatively use the GitHub Add file > Upload files UI, uploading the extracted root files, not the ZIP itself.

GitHub Pages: Settings > Pages > Deploy from a branch > main > / (root) > Save. Wait for the Pages workflow under Actions. A private repository on GitHub Free cannot host GitHub Pages; you must keep it public, use a supported plan, or use a different host. If switching visibility, you may need to re-enable Pages.

The service worker uses network-first app-shell caching; API reads and commands are never cached. Publish `index.html`, `app.js`, `api.js`, `protocol.js`, `styles.css`, and `sw.js` together on the Pages branch. The page requests versioned asset URLs so an older cached script cannot be paired with newer markup. After deployment, close and reopen the installed app or hard refresh the page to release an older service worker.
