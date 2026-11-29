const { UA, check } = require('./_util');
const MEDIA = /\.(mp4|m4v|mov|webm|m3u8|mp3|m4a|aac|ogg|wav|flac)(\?|#|$)/i;
function unesc(s) {
  return s.replace(/\\u002F/gi, '/').replace(/\\\//g, '/').replace(/&amp;/g, '&').replace(/\\u0026/g, '&').replace(/\\u0025/g, '%');
}
module.exports = async (req, res) => {
  res.setHeader('Cache-Control', 'no-store');
  try {
    const target = String(req.query.url || '').trim();
    const url = await check(target);
    const items = new Map();
    const add = (u, kind, label) => {
      try {
        const abs = new URL(unesc(u), url).href;
        if (!/^https?:/.test(abs) || items.has(abs)) return;
        items.set(abs, { url: abs, kind, label: label || '' });
      } catch (e) {}
    };
    const r = await fetch(url, { headers: { 'User-Agent': UA, 'Accept-Language': 'en-US,en;q=0.9' }, redirect: 'follow', signal: AbortSignal.timeout(15000) });
    const ct = (r.headers.get('content-type') || '').toLowerCase();
    const title0 = decodeURIComponent((url.pathname.split('/').pop() || url.hostname));
    if (/^(video|audio)\//.test(ct) || /octet-stream/.test(ct) || /mpegurl/.test(ct)) {
      const len = r.headers.get('content-length');
      try { r.body.cancel(); } catch (e) {}
      return res.json({ title: title0, items: [{ url: url.href, kind: /^audio/.test(ct) ? 'audio' : 'video', label: ct + (len ? ' · ' + (len / 1048576).toFixed(1) + ' MB' : '') }] });
    }
    const html = (await r.text()).slice(0, 3000000);
    const tm = html.match(/<meta[^>]+property=["']og:title["'][^>]+content=["']([^"']+)/i) || html.match(/<title[^>]*>([^<]*)/i);
    const title = tm ? unesc(tm[1]).trim() : title0;
    let m;
    const metaRe = /<meta[^>]+(?:property|name)=["'](og:video(?::secure_url|:url)?|og:audio(?::secure_url)?|twitter:player:stream)["'][^>]+content=["']([^"']+)/gi;
    while ((m = metaRe.exec(html))) add(m[2], /audio/.test(m[1]) ? 'audio' : 'video', 'meta');
    const metaRe2 = /<meta[^>]+content=["']([^"']+)["'][^>]+(?:property|name)=["'](og:video(?::secure_url|:url)?|og:audio)["']/gi;
    while ((m = metaRe2.exec(html))) add(m[1], /audio/.test(m[2]) ? 'audio' : 'video', 'meta');
    const tagRe = /<(video|audio|source)\b[^>]*?\bsrc=["']([^"']+)["']/gi;
    while ((m = tagRe.exec(html))) add(m[2], m[1] === 'audio' ? 'audio' : 'video', m[1]);
    const jl = /"contentUrl"\s*:\s*"([^"]+)"/gi;
    while ((m = jl.exec(html))) add(m[1], 'video', 'json-ld');
    const kv = /"(?:video_url|playable_url|playable_url_quality_hd|browser_native_hd_url|browser_native_sd_url|hd_src|sd_src|contentUrl|src|file|url)"\s*:\s*"(https?:[^"]+?)"/gi;
    while ((m = kv.exec(html))) { const u = unesc(m[1]); if (MEDIA.test(u) || /video|\.mp4|mime_type=video/i.test(u)) add(u, 'video', 'page'); }
    const raw = /https?:\\?\/\\?\/[^\s"'<>\\]+?\.(?:mp4|m4a|mp3|webm|m3u8)(?:\?[^\s"'<>\\]*)?/gi;
    while ((m = raw.exec(html))) add(m[0], /m4a|mp3/i.test(m[0]) ? 'audio' : 'video', 'page');
    const list = [...items.values()].slice(0, 30).map(i => ({ ...i, hls: /\.m3u8/i.test(i.url) }));
    res.json({ title, items: list, note: list.length ? '' : 'لم أجد ملفات قابلة للتحميل في هذه الصفحة (المواقع الكبيرة مثل يوتيوب وتيك توك غالبا تحجب هذا).' });
  } catch (e) {
    res.status(200).json({ error: String(e.message || e), items: [] });
  }
};
