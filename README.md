# Kero Download (iPhone web app)

Cloudflare Worker with an Arabic UI. Paste a page or media link, get video (by size/quality) and audio-only files where the page exposes them directly, and save to Files from Safari.

- `src/worker.js` : /api/extract, /api/dl (proxy with Content-Disposition attachment, SSRF guard)
- `src/index.html` : the UI
- Deploy: `npx wrangler deploy`

Limits: YouTube, TikTok, Instagram and Facebook are not supported (server-side blocks).
