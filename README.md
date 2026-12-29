# Adafruit Feed Reader

Read-only, installable web app for testing an Adafruit IO GET endpoint. No framework, server, compilation, pump commands or automatic polling.

## Use
1. Open the deployed HTTPS site.
2. Enter an Adafruit IO username and feed **key**.
3. Prefer a public, non-sensitive test feed. For a private test feed, enter the API key locally; it is held in page memory only and cleared by a full reload.
4. Save & fetch. Opening, reloading or returning to the app triggers a fresh GET when feed settings are saved. Refresh data also fetches immediately.
5. The recorded timestamp is the feed data's timestamp; the fetch timestamp is the browser's time of retrieval. Neither proves that a controller is currently reachable.

## API
GET https://io.adafruit.com/api/v2/{username}/feeds/{feed-key}/data/last

A private feed uses the X-AIO-Key header. No API key is stored in source, the service worker cache, URL or local storage. Username and feed key are saved in local storage on the user's device. A successful GET is not a pump execution acknowledgement. The app has no writes.

## GitHub Pages
Make a dedicated repository, place these files at the repository root, and in Settings > Pages select Deploy from a branch, main, / (root). The URL is https://USERNAME.github.io/REPOSITORY/. On Android, Chrome's Install app or Add to Home screen option enables the launcher shortcut, subject to browser support.

## Local testing
Run `npm test` (no dependencies). For a local UI preview, run `python3 -m http.server 8000` from this directory and open http://localhost:8000. If the browser blocks cross-origin API requests, inspect the error and use an authenticated server-side proxy rather than disabling browser security.

For real pump control, use an authenticated backend and device-side safety checks. Never put an account-wide Adafruit IO key in publicly hosted code.
