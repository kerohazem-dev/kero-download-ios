# Kero Download (iPhone web app)

Cloudflare Worker (Free plan) with an Arabic RTL UI. Paste a page or media link, get video (by quality/size) and audio-only files where the page exposes them directly, and save to Files from Safari.

- `src/worker.js`: `/api/extract` (page, direct media, HLS .m3u8, DASH .mpd), `/api/parse` (POST: html fetched by the phone), `/api/hls` (playlist plan), `/api/dl` (streaming proxy: Range, ETag, Content-Disposition, MIME fixes)
- `src/index.html`: UI (paste, domain detection, queue, IndexedDB history, share-sheet save, HLS to .ts, PWA)
- `src/shortcuts.html`: Arabic page for the iOS Shortcut / bookmarklet route for YouTube, TikTok, Instagram, Facebook
- `src/sw.txt`: service worker (offline shell only, never touches /api)
- Security: https only, no URL credentials, port 443 only, private/loopback/link-local/metadata hosts blocked, redirects followed manually and re-validated on every hop, no cookies or client headers forwarded, rate limit bindings (`RL_EXTRACT`, `RL_DL`, `RL_HLS`), CSP and nosniff headers
- Deploy: `npx wrangler deploy`
- Local test: put `ALLOW_PRIVATE=1` in `.dev.vars` (never in production) and run `npx wrangler dev`

Limits: YouTube, TikTok, Instagram and Facebook are blocked from Cloudflare IPs (use the Shortcuts page). No DRM/encrypted HLS, no live streams, no merging or transcoding. HLS is saved as one .ts (or fragmented MP4) up to 150 MB, in the browser.
