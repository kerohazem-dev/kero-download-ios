const { Readable } = require('stream');
const { UA, check } = require('./_util');
module.exports = async (req, res) => {
  try {
    const url = await check(String(req.query.url || ''));
    const headers = { 'User-Agent': UA, Referer: url.origin + '/' };
    if (req.headers.range) headers.Range = req.headers.range;
    const r = await fetch(url, { headers, redirect: 'follow' });
    if (!r.ok && r.status !== 206) { res.status(502).send('المصدر رفض الطلب: ' + r.status); return; }
    const ct = r.headers.get('content-type') || 'application/octet-stream';
    let name = String(req.query.name || '').replace(/[^\w\u0600-\u06FF .()-]/g, '').trim().slice(0, 80);
    const ext = (url.pathname.match(/\.(mp4|m4v|mov|webm|mp3|m4a|aac|ogg|wav|flac)$/i) || [])[1] || (/audio/.test(ct) ? 'm4a' : 'mp4');
    if (!name) name = 'kero-download';
    res.status(r.status);
    res.setHeader('Content-Type', ct);
    const len = r.headers.get('content-length'); if (len) res.setHeader('Content-Length', len);
    const cr = r.headers.get('content-range'); if (cr) res.setHeader('Content-Range', cr);
    res.setHeader('Accept-Ranges', 'bytes');
    if (req.query.inline !== '1') res.setHeader('Content-Disposition', `attachment; filename="kero-download.${ext}"; filename*=UTF-8''${encodeURIComponent(name)}.${ext}`);
    res.setHeader('Access-Control-Allow-Origin', '*');
    Readable.fromWeb(r.body).on('error', () => res.end()).pipe(res);
  } catch (e) {
    res.status(400).send(String(e.message || e));
  }
};
