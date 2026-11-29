import HTML from './index.html';
import SHORTCUTS from './shortcuts.html';
import SW from './sw.txt';
import ICON192 from './icon-192.bin';
import ICON512 from './icon-512.bin';
import ICON180 from './icon-180.bin';

const UA = 'Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.0 Mobile/15E148 Safari/604.1';
const MEDIA = /\.(mp4|m4v|mov|webm|m3u8|mpd|mp3|m4a|aac|ogg|wav|flac)(\?|#|$)/i;
const SOCIAL = /(^|\.)(youtube\.com|youtu\.be|youtube-nocookie\.com|tiktok\.com|instagram\.com|facebook\.com|fb\.watch|fb\.com)$/;
const COBALT_HOSTS = /(^|\.)(youtube\.com|youtu\.be|tiktok\.com|instagram\.com|facebook\.com|fb\.watch|fb\.com|x\.com|twitter\.com|reddit\.com|redd\.it|pinterest\.com|pin\.it|snapchat\.com|soundcloud\.com|twitch\.tv|vimeo\.com|dailymotion\.com|bsky\.app|streamable\.com|loom\.com|tumblr\.com|vk\.com|ok\.ru|bilibili\.com|rutube\.ru|xiaohongshu\.com)$/;
const MAX_HTML = 1200000;      // bytes of HTML we scan (Workers Free has a 10 ms CPU budget)
const MAX_PLAYLIST = 2000000;  // bytes of m3u8 / mpd we parse
const MAX_SEGMENTS = 3000;
const MAX_HOPS = 5;
const EXT_MIME = {
  mp4: 'video/mp4', m4v: 'video/mp4', mov: 'video/quicktime', webm: 'video/webm', ts: 'video/mp2t', m4s: 'video/mp4',
  mp3: 'audio/mpeg', m4a: 'audio/mp4', aac: 'audio/aac', ogg: 'audio/ogg', wav: 'audio/wav', flac: 'audio/flac',
};

/* ------------------------------------------------------------------ helpers */
const SEC = {
  'X-Content-Type-Options': 'nosniff',
  'Referrer-Policy': 'no-referrer',
  'X-Frame-Options': 'DENY',
};
function json(o, status, cache) {
  return new Response(JSON.stringify(o), {
    status: status || 200,
    headers: { 'content-type': 'application/json; charset=utf-8', 'cache-control': cache || 'no-store', ...SEC },
  });
}
function unesc(s) {
  return s.replace(/\\u002F/gi, '/').replace(/\\\//g, '/').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"')
    .replace(/&#0?39;/g, "'").replace(/&amp;/g, '&').replace(/\\u0026/g, '&').replace(/\\u0025/g, '%');
}
class UserError extends Error {
  constructor(code, text, hint) { super(text); this.code = code; this.hint = hint; }
}

/* ------------------------------------------------------------- SSRF guard */
function privateV4(h) {
  const m = h.match(/^(\d+)\.(\d+)\.(\d+)\.(\d+)$/);
  if (!m) return false;
  const [a, b] = [+m[1], +m[2]];
  return a === 0 || a === 10 || a === 127 || a >= 224 ||
    (a === 169 && b === 254) || (a === 172 && b >= 16 && b <= 31) || (a === 192 && b === 168) ||
    (a === 100 && b >= 64 && b <= 127) || (a === 192 && b === 0 && +m[3] === 0) || (a === 198 && (b === 18 || b === 19));
}
function checkUrl(u, env) {
  let url;
  try { url = new URL(String(u || '').trim()); } catch (e) { throw new UserError('bad_url', 'رابط غير صالح'); }
  const dev = env && env.ALLOW_PRIVATE === '1'; // local testing only, never set in production
  if (url.protocol !== 'https:' && !(dev && url.protocol === 'http:')) throw new UserError('bad_url', 'الروابط لازم تبدأ بـ https:// فقط');
  if (url.username || url.password) throw new UserError('bad_url', 'الرابط فيه اسم مستخدم/كلمة سر، غير مسموح');
  if (url.port && url.port !== '443' && !dev) throw new UserError('bad_url', 'منفذ غير مسموح');
  const h = url.hostname.toLowerCase().replace(/\.$/, '');
  if (!dev) {
    if (h.startsWith('[') || h.includes(':')) throw new UserError('bad_url', 'عنوان غير مسموح');
    if (privateV4(h) || !h.includes('.') || h === 'localhost' || /\.(localhost|local|internal|lan|home\.arpa|localdomain|intranet|corp)$/.test(h) ||
      h === 'metadata.google.internal' || h === 'instance-data' || /^\d+$/.test(h) || /^0x[0-9a-f]+$/i.test(h))
      throw new UserError('bad_url', 'عنوان غير مسموح');
  }
  return url;
}
/** fetch with manual redirects, re-validating every hop. No cookies or custom headers from the client. */
async function safeFetch(u, env, init, ms) {
  let url = checkUrl(u, env);
  for (let hop = 0; hop <= MAX_HOPS; hop++) {
    const ctl = new AbortController();
    const tm = setTimeout(() => ctl.abort(), ms || 9000);
    let r;
    try {
      r = await fetch(url.href, { ...(init || {}), redirect: 'manual', signal: ctl.signal });
    } catch (e) {
      if (e && e.name === 'AbortError') throw new UserError('timeout', 'الموقع بطيء ومردش في الوقت المناسب');
      throw new UserError('network', 'مقدرتش أوصل للموقع ده من السيرفر');
    } finally { clearTimeout(tm); }
    if (r.status >= 300 && r.status < 400 && r.headers.get('location')) {
      try { await r.body.cancel(); } catch (e) {}
      url = checkUrl(new URL(r.headers.get('location'), url).href, env);
      continue;
    }
    r.finalUrl = url;
    return r;
  }
  throw new UserError('redirects', 'الرابط بيحوّل لعدد كبير من الصفحات');
}
function clientIp(req) { return req.headers.get('cf-connecting-ip') || 'unknown'; }
const mem = new Map(); // best effort per-isolate fallback when the rate limit binding is missing
async function limited(env, name, req, limit) {
  const key = clientIp(req);
  try {
    if (env && env[name] && env[name].limit) return !(await env[name].limit({ key })).success;
  } catch (e) {}
  const now = Date.now(), k = name + key, e = mem.get(k);
  if (!e || now - e.t > 60000) { mem.set(k, { t: now, n: 1 }); if (mem.size > 500) mem.clear(); return false; }
  e.n++; return e.n > limit;
}
const tooMany = () => json({ error: 'طلبات كتير في وقت قصير. استنى دقيقة وحاول تاني.', status: { code: 'rate_limited', text: 'طلبات كتير، استنى دقيقة' }, items: [] }, 429);

/* --------------------------------------------------------------- HLS parse */
function attrs(s) {
  const o = {};
  const re = /([A-Z0-9-]+)=("([^"]*)"|[^,]*)/g;
  let m;
  while ((m = re.exec(s))) o[m[1]] = m[3] !== undefined ? m[3] : m[2];
  return o;
}
function parseM3U8(text, base) {
  const lines = text.split(/\r?\n/).map(l => l.trim()).filter(Boolean);
  if (!lines.length || lines[0] !== '#EXTM3U') throw new UserError('bad_playlist', 'ملف m3u8 غير صالح');
  const abs = u => new URL(u, base).href;
  const out = { type: 'media', variants: [], audio: [], segments: [], live: true, encrypted: false, keyMethod: null, map: null, byterange: false, duration: 0, fmp4: false, drm: false };
  let pendingInf = null, dur = 0, pendingDur = 0;
  for (let i = 0; i < lines.length; i++) {
    const l = lines[i];
    if (l.startsWith('#EXT-X-STREAM-INF:')) {
      const a = attrs(l.slice(18));
      const next = lines[i + 1];
      if (!next || next.startsWith('#')) continue;
      out.type = 'master';
      const res = (a.RESOLUTION || '').match(/(\d+)x(\d+)/);
      out.variants.push({
        url: abs(next), bandwidth: +a.BANDWIDTH || 0, avg: +a['AVERAGE-BANDWIDTH'] || 0, codecs: a.CODECS || '',
        width: res ? +res[1] : 0, height: res ? +res[2] : 0, audioGroup: a.AUDIO || '', frameRate: +a['FRAME-RATE'] || 0,
      });
      i++;
    } else if (l.startsWith('#EXT-X-MEDIA:')) {
      const a = attrs(l.slice(13));
      if (a.TYPE === 'AUDIO' && a.URI) out.audio.push({ group: a['GROUP-ID'] || '', name: a.NAME || '', lang: a.LANGUAGE || '', url: abs(a.URI), def: a.DEFAULT === 'YES' });
    } else if (l.startsWith('#EXT-X-KEY:')) {
      const a = attrs(l.slice(11));
      if (a.METHOD && a.METHOD !== 'NONE') { out.encrypted = true; out.keyMethod = a.METHOD; if (/fairplay|streamingkeydelivery|widevine|playready/i.test(a.KEYFORMAT || '')) out.drm = true; }
    } else if (l.startsWith('#EXT-X-SESSION-KEY:')) {
      const a = attrs(l.slice(19));
      if (a.METHOD && a.METHOD !== 'NONE') { out.encrypted = true; out.keyMethod = a.METHOD; }
    } else if (l.startsWith('#EXT-X-MAP:')) {
      const a = attrs(l.slice(11));
      if (a.URI) { out.map = abs(a.URI); out.fmp4 = true; }
      if (a.BYTERANGE) out.byterange = true;
    } else if (l.startsWith('#EXT-X-BYTERANGE:')) {
      out.byterange = true;
    } else if (l.startsWith('#EXTINF:')) {
      pendingDur = parseFloat(l.slice(8)) || 0; pendingInf = true;
    } else if (l === '#EXT-X-ENDLIST') {
      out.live = false;
    } else if (!l.startsWith('#') && pendingInf) {
      if (out.segments.length < MAX_SEGMENTS + 1) out.segments.push(abs(l));
      dur += pendingDur; pendingInf = null;
      if (/\.(m4s|mp4|cmfv|cmfa)(\?|$)/i.test(l)) out.fmp4 = true;
    }
  }
  if (out.type === 'master') out.live = false;
  out.duration = Math.round(dur);
  return out;
}
function hlsLabel(v) {
  const q = v.height ? v.height + 'p' : '';
  const br = (v.avg || v.bandwidth) ? Math.round((v.avg || v.bandwidth) / 1000) + ' kbps' : '';
  return [q, br].filter(Boolean).join(' · ') || 'HLS';
}
async function readText(r, max) {
  const txt = await r.text();
  return txt.length > max ? txt.slice(0, max) : txt;
}
async function loadPlaylist(u, env) {
  const r = await safeFetch(u, env, { headers: { 'User-Agent': UA, Accept: '*/*' } }, 9000);
  if (!r.ok) throw new UserError('upstream_blocked', 'الموقع رفض طلب الـ m3u8 (' + r.status + ')');
  const txt = await readText(r, MAX_PLAYLIST);
  return parseM3U8(txt, r.finalUrl.href);
}

/* -------------------------------------------------------------- DASH parse */
function parseMPD(xml, base) {
  const out = { live: /type=["']dynamic["']/i.test(xml), drm: /<ContentProtection/i.test(xml), periods: (xml.match(/<Period\b/g) || []).length, reps: [] };
  const per = (xml.match(/<Period\b[\s\S]*?(<\/Period>|$)/i) || [xml])[0];
  const rootBase = (xml.match(/<MPD\b[\s\S]*?<BaseURL>([^<]+)<\/BaseURL>/i) || [])[1];
  const sets = per.match(/<AdaptationSet\b[\s\S]*?<\/AdaptationSet>/gi) || [];
  for (const set of sets) {
    const head = set.match(/<AdaptationSet\b[^>]*>/i)[0];
    const sa = attrs(head.slice(14).replace(/([a-zA-Z:]+)=/g, m => m.toUpperCase().replace(/:/g, '-')));
    const kind = /audio/i.test(sa.CONTENTTYPE || sa.MIMETYPE || '') ? 'audio' : 'video';
    const segmented = /<SegmentTemplate|<SegmentList/i.test(set);
    for (const rep of set.match(/<Representation\b[\s\S]*?(<\/Representation>|\/>)/gi) || []) {
      const ra = attrs(rep.match(/<Representation\b[^>]*>/i)[0].slice(15).replace(/([a-zA-Z:]+)=/g, m => m.toUpperCase().replace(/:/g, '-')));
      const bu = (rep.match(/<BaseURL>([^<]+)<\/BaseURL>/i) || [])[1];
      let url = '';
      if (bu && !segmented) { try { url = new URL(unesc(bu), rootBase ? new URL(rootBase, base).href : base).href; } catch (e) {} }
      out.reps.push({
        kind, id: ra.ID || '', bandwidth: +ra.BANDWIDTH || 0, width: +ra.WIDTH || 0, height: +ra.HEIGHT || 0,
        codecs: ra.CODECS || sa.CODECS || '', mime: ra.MIMETYPE || sa.MIMETYPE || '', url, segmented: segmented || !url,
      });
    }
  }
  return out;
}

/* ------------------------------------------------------------- extraction */
function metaContent(html, key) {
  const a = html.match(new RegExp('<meta[^>]+(?:property|name)=["\']' + key + '["\'][^>]*content=["\']([^"\']*)', 'i'));
  if (a) return unesc(a[1]);
  const b = html.match(new RegExp('<meta[^>]+content=["\']([^"\']*)["\'][^>]+(?:property|name)=["\']' + key + '["\']', 'i'));
  return b ? unesc(b[1]) : '';
}
function walkLd(node, f, depth) {
  if (!node || depth > 6) return;
  if (Array.isArray(node)) { node.forEach(n => walkLd(n, f, depth + 1)); return; }
  if (typeof node !== 'object') return;
  const t = node['@type'];
  if (t === 'VideoObject' || (Array.isArray(t) && t.includes('VideoObject')) || t === 'AudioObject') f(node);
  for (const k of Object.keys(node)) if (typeof node[k] === 'object') walkLd(node[k], f, depth + 1);
}
function qualityFromUrl(u) {
  const m = u.match(/(?:^|[^\d])(2160|1440|1080|720|480|360|240|144)p?(?:[^\d]|$)/);
  return m ? m[1] + 'p' : '';
}
/** pure parser: html + base url -> {title, thumbnail, items[], flags} (used by /api/extract and /api/parse) */
function parseHtml(html, base) {
  html = html.slice(0, MAX_HTML);
  const items = new Map();
  const flags = { blob: false, drm: false };
  const add = (u, kind, src, extra) => {
    try {
      u = unesc(String(u));
      if (/^blob:/i.test(u)) { flags.blob = true; return; }
      const abs = new URL(u, base).href;
      if (!/^https?:/.test(abs) || items.has(abs)) return;
      items.set(abs, { url: abs, kind, src, ...(extra || {}) });
    } catch (e) {}
  };
  let m;
  const tm = metaContent(html, 'og:title') || (html.match(/<title[^>]*>([^<]*)/i) || [])[1] || '';
  const thumb = metaContent(html, 'og:image') || metaContent(html, 'twitter:image');
  for (const key of ['og:video', 'og:video:url', 'og:video:secure_url', 'twitter:player:stream']) { const v = metaContent(html, key); if (v) add(v, 'video', 'meta'); }
  for (const key of ['og:audio', 'og:audio:secure_url']) { const v = metaContent(html, key); if (v) add(v, 'audio', 'meta'); }
  const c = /<(video|audio|source)\b[^>]*?\bsrc=["']([^"']+)["']/gi;
  while ((m = c.exec(html))) {
    let kind = m[1] === 'audio' ? 'audio' : 'video';
    const tag = m[0];
    const ty = (tag.match(/type=["']([^"']+)/i) || [])[1] || '';
    if (/^audio\//i.test(ty)) kind = 'audio';
    if (/^application\/(x-mpegurl|vnd\.apple\.mpegurl)|dash\+xml/i.test(ty) || /\.(m3u8|mpd)/i.test(m[2])) { add(m[2], 'video', m[1]); continue; }
    add(m[2], kind, m[1], { mime: ty.split(';')[0] });
  }
  const ld = /<script[^>]+type=["']application\/ld\+json["'][^>]*>([\s\S]*?)<\/script>/gi;
  let ldTitle = '', ldThumb = '';
  while ((m = ld.exec(html))) {
    try {
      walkLd(JSON.parse(m[1].trim()), n => {
        if (n.contentUrl) add(n.contentUrl, n['@type'] === 'AudioObject' ? 'audio' : 'video', 'json-ld');
        if (!ldTitle && n.name) ldTitle = String(n.name);
        if (!ldThumb && n.thumbnailUrl) ldThumb = String(Array.isArray(n.thumbnailUrl) ? n.thumbnailUrl[0] : n.thumbnailUrl);
      });
    } catch (e) {}
  }
  const d = /"contentUrl"\s*:\s*"([^"]+)"/gi;
  while ((m = d.exec(html))) add(m[1], 'video', 'json-ld');
  const e = /"(?:video_url|playable_url|playable_url_quality_hd|browser_native_hd_url|browser_native_sd_url|hd_src|sd_src|src|file|url|contentUrl)"\s*:\s*"(https?:[^"]+?)"/gi;
  while ((m = e.exec(html))) { const u = unesc(m[1]); if (MEDIA.test(u)) add(u, /\.(m4a|mp3|aac)(\?|$)/i.test(u) ? 'audio' : 'video', 'page'); }
  const f = /https?:\\?\/\\?\/[^\s"'<>\\]+?\.(?:mp4|m4a|mp3|webm|m3u8|mpd)(?:\?[^\s"'<>\\]*)?/gi;
  while ((m = f.exec(html))) add(m[0], /\.(m4a|mp3)(\?|$)/i.test(m[0]) ? 'audio' : 'video', 'page');
  if (/<video\b[^>]*\bsrc=["']blob:/i.test(html) || /MediaSource/.test(html.slice(0, 400000))) flags.blob = true;
  if (/widevine|playready|fairplay|<ContentProtection/i.test(html.slice(0, 400000))) flags.drm = true;
  return { title: (unesc(tm).trim() || ldTitle).slice(0, 200), thumbnail: thumb || ldThumb, items: [...items.values()], flags };
}
async function probe(list, env, lenient) {
  await Promise.all(list.map(async it => {
    if (it.hls || it.dash) return;
    try {
      const r = await safeFetch(it.url, env, { headers: { 'User-Agent': UA, Range: 'bytes=0-0', Referer: new URL(it.url).origin + '/' } }, 5000);
      try { await r.body.cancel(); } catch (e) {}
      const ct = (r.headers.get('content-type') || '').toLowerCase().split(';')[0];
      const cr = r.headers.get('content-range');
      const size = cr ? +cr.split('/')[1] : +(r.headers.get('content-length') || 0);
      if (/^audio\//.test(ct)) it.kind = 'audio';
      it.size = size > 1 ? size : 0;
      it.mime = ct || it.mime || '';
      it.status = r.status;
      it.ok = (r.ok || r.status === 206) && !/^text\/|json|xml/.test(ct);
      if (!it.ok && lenient && r.status >= 400) it.ok = true; // phone-side parse: server may be refused while the phone is not
    } catch (e) { it.ok = true; it.probeFailed = true; }
  }));
}
function fmtLabel(it) {
  const f = (it.mime || '').split('/')[1] || (it.url.match(/\.([a-z0-9]{2,4})(\?|#|$)/i) || [])[1] || '';
  const fm = f.replace('mpeg', 'mp3').replace('quicktime', 'mov').toUpperCase();
  return [it.quality, fm, it.size ? (it.size / 1048576).toFixed(1) + ' MB' : ''].filter(Boolean).join(' · ') || (it.kind === 'audio' ? 'صوت' : 'فيديو');
}
function finishItems(list) {
  let i = 0;
  const done = list.filter(x => x.ok !== false).map(x => {
    const it = { id: 'i' + (i++), url: x.url, kind: x.kind, mime: x.mime || '', size: x.size || 0, quality: x.quality || qualityFromUrl(x.url), hasAudio: x.kind === 'audio' ? true : x.hasAudio !== false };
    for (const k of ['hls', 'dash', 'live', 'encrypted', 'drm', 'height', 'bandwidth', 'audioGroup', 'note', 'segmented', 'lang']) if (x[k] !== undefined && x[k] !== false && x[k] !== '') it[k] = x[k];
    it.label = x.label || fmtLabel(it);
    return it;
  });
  done.sort((a, b) => (b.height || 0) - (a.height || 0) || (b.size || b.bandwidth || 0) - (a.size || a.bandwidth || 0));
  const vids = done.filter(x => x.kind === 'video' && !x.segmented);
  if (vids.length > 1) vids[0].best = true;
  return done;
}
const ST = {
  direct: { code: 'direct', text: 'تنزيل مباشر' },
  hls: { code: 'hls', text: 'بث HLS: اختار الجودة، الحفظ كملف .ts (مش MP4)' },
  dash: { code: 'dash', text: 'ملف DASH: فيه بيانات الجودة بس، التحميل المباشر للملفات الكاملة فقط' },
  none: { code: 'no_media', text: 'مفيش ملفات قابلة للتحميل في الصفحة دي من السيرفر' },
  blocked: { code: 'blocked_site', text: 'الموقع يمنع الاستخراج من الخادم' },
  shortcut: { code: 'needs_shortcut', text: 'يتطلب اختصار iOS' },
};
async function expandHls(it, env, items, ctx) {
  // master -> variants; media -> single item with plan info
  const pl = await loadPlaylist(it.url, env);
  if (pl.type === 'master') {
    const hasAud = v => !v.audioGroup;
    pl.variants.slice(0, 30).forEach(v => items.push({
      url: v.url, kind: 'video', hls: true, ok: true, height: v.height, bandwidth: v.avg || v.bandwidth, hasAudio: hasAud(v) || undefined,
      audioGroup: v.audioGroup || '', encrypted: pl.encrypted, drm: pl.drm, label: hlsLabel(v) + (v.audioGroup ? ' · صوت منفصل' : ''),
    }));
    pl.audio.slice(0, 6).forEach(a => items.push({
      url: a.url, kind: 'audio', hls: true, ok: true, lang: a.lang, label: 'صوت HLS' + (a.name ? ' · ' + a.name : ''), encrypted: pl.encrypted,
    }));
    ctx.hlsFound = true;
  } else {
    items.push({
      url: it.url, kind: it.kind, hls: true, ok: true, live: pl.live, encrypted: pl.encrypted, drm: pl.drm,
      label: 'HLS · ' + (pl.live ? 'بث مباشر' : pl.segments.length + ' مقطع · ' + Math.round(pl.duration / 60 * 10) / 10 + ' دقيقة'),
    });
    ctx.hlsFound = true;
  }
}
async function buildResult(parsed, env, opts) {
  const ctx = {};
  const list = parsed.items;
  const plain = [], extra = [];
  for (const it of list.slice(0, 25)) {
    if (/\.m3u8(\?|#|$)/i.test(it.url)) it.hls = true;
    if (/\.mpd(\?|#|$)/i.test(it.url)) it.dash = true;
  }
  const hlsItems = list.filter(i => i.hls).slice(0, 2);
  const dashItems = list.filter(i => i.dash).slice(0, 1);
  const direct = list.filter(i => !i.hls && !i.dash).slice(0, 15);
  await Promise.all(hlsItems.map(i => expandHls(i, env, extra, ctx).catch(e => { ctx.hlsErr = e; })));
  for (const d of dashItems) {
    try {
      const r = await safeFetch(d.url, env, { headers: { 'User-Agent': UA } }, 8000);
      const x = parseMPD(await readText(r, MAX_PLAYLIST), r.finalUrl.href);
      ctx.dashFound = true;
      if (x.drm) ctx.drm = true;
      for (const rep of x.reps.slice(0, 20)) {
        if (x.live || x.periods > 1 || rep.segmented) { extra.push({ url: d.url, kind: rep.kind, dash: true, segmented: true, ok: true, height: rep.height, bandwidth: rep.bandwidth, hasAudio: rep.kind === 'video' ? false : true, label: (rep.height ? rep.height + 'p' : rep.kind === 'audio' ? 'صوت' : 'فيديو') + ' · ' + Math.round(rep.bandwidth / 1000) + ' kbps · DASH مقسّم (غير قابل للتحميل هنا)' }); }
        else direct.push({ url: rep.url, kind: rep.kind, mime: rep.mime, height: rep.height, hasAudio: rep.kind === 'video' ? false : true, quality: rep.height ? rep.height + 'p' : '' });
      }
    } catch (e) { ctx.dashErr = e; }
  }
  await probe(direct, env, opts && opts.lenient);
  const probedBad = direct.filter(i => i.ok === false);
  const all = finishItems([...direct, ...extra]);
  // video-only / audio-only honesty (DASH)
  const anyVideoNoAudio = all.some(i => i.kind === 'video' && i.hasAudio === false && !i.audioGroup);
  let status, note = '';
  if (all.length) {
    if (all.some(i => i.hls) && !all.some(i => !i.hls)) status = ST.hls;
    else if (all.some(i => i.dash) && !all.some(i => !i.dash)) status = ST.dash;
    else status = ST.direct;
    if (all.some(i => i.hls && i.live)) note += ' · فيه بث مباشر (غير قابل للحفظ)';
    if (all.some(i => i.encrypted || i.drm)) note += ' · فيه محتوى مشفّر/DRM ومش هيتحمّل';
    if (anyVideoNoAudio) note += ' · بعض ملفات الفيديو بدون صوت، حمّل ملف الصوت لوحده';
    if (all.some(i => i.audioGroup)) note += ' · الصوت منفصل عن الفيديو في HLS، حمّل الاتنين لوحدهم';
    status = { ...status, text: status.text + note };
  } else if (probedBad.length) {
    status = { code: 'upstream_blocked', text: 'لقيت روابط بس سيرفرها بيرفض الطلب من الخادم (' + (probedBad[0].status || '?') + ')', hint: 'جرّب اختصار iOS من صفحة الاختصارات: بيشتغل من جوالك مش من السيرفر.' };
  } else if (ctx.hlsErr || ctx.dashErr) {
    const e = ctx.hlsErr || ctx.dashErr;
    status = { code: e.code || 'playlist_error', text: 'لقيت بث بس معرفتش أقرأ ملف الجودة: ' + e.message };
  } else if (ctx.drm || parsed.flags.drm) {
    status = { code: 'drm', text: 'المحتوى محمي (DRM) ومش هينفع تحميله' };
  } else if (parsed.flags.blob) {
    status = { ...ST.shortcut, hint: 'الصفحة بتشغّل الفيديو بتقنية بث (blob/MediaSource). افتح الصفحة في Safari واستخدم اختصار "الصفحة الحالية" من صفحة الاختصارات.' };
  } else status = ST.none;
  return { items: all, status };
}
/** Self-hosted cobalt (key stays in the COBALT_KEY Worker secret, never sent to the browser). Returns a result object or null to fall back. */
async function cobaltCall(env, pageUrl, mode) {
  const ctl = new AbortController();
  const tm = setTimeout(() => ctl.abort(), 25000);
  try {
    const r = await fetch(String(env.COBALT_URL).replace(/\/+$/, '') + '/', {
      method: 'POST', redirect: 'manual', signal: ctl.signal,
      headers: { 'Content-Type': 'application/json', Accept: 'application/json', Authorization: 'Api-Key ' + env.COBALT_KEY },
      body: JSON.stringify({ url: pageUrl, videoQuality: '1080', downloadMode: mode, filenameStyle: 'basic', youtubeVideoCodec: 'h264' }),
    });
    const d = await r.json().catch(() => null);
    return d && typeof d === 'object' ? d : null;
  } catch (e) { return null; } finally { clearTimeout(tm); }
}
async function cobaltExtract(url, env) {
  if (!env.COBALT_KEY || !env.COBALT_URL) return null;
  const [v, a] = await Promise.all([cobaltCall(env, url.href, 'auto'), cobaltCall(env, url.href, 'audio')]);
  const items = [];
  let title = '';
  const add = (d, kind) => {
    if (!d) return;
    if (d.status === 'tunnel' || d.status === 'redirect') {
      if (!/^https:\/\//.test(d.url || '')) return;
      title = title || String(d.filename || '').replace(/\.[a-z0-9]{2,4}$/i, '');
      const isAudio = kind === 'audio' || /\.(mp3|m4a|opus|ogg|wav)$/i.test(d.filename || '');
      items.push({ url: d.url, kind: isAudio ? 'audio' : 'video', label: isAudio ? 'صوت' : 'أعلى جودة متاحة', hasAudio: true, ok: true, via: 'cobalt' });
    } else if (d.status === 'picker' && Array.isArray(d.picker)) {
      d.picker.slice(0, 10).forEach((p, i) => {
        if (p && /^https:\/\//.test(p.url || '')) items.push({ url: p.url, kind: p.type === 'video' ? 'video' : 'video', label: 'ملف ' + (i + 1), hasAudio: true, ok: true, via: 'cobalt' });
      });
    }
  };
  add(v, 'video');
  if (!(v && v.status === 'picker')) add(a, 'audio');
  if (!items.length) return null;
  return { title: title || url.hostname, items, status: { code: 'ok', text: 'جاهز للتحميل (عبر سيرفر Kero)' } };
}
async function extract(target, env) {
  try {
    const url = checkUrl(target, env);
    if (COBALT_HOSTS.test(url.hostname.toLowerCase())) {
      const cb = await cobaltExtract(url, env);
      if (cb) return json(cb);
    }
    if (SOCIAL.test(url.hostname.toLowerCase())) {
      return json({
        title: url.hostname, items: [],
        status: { ...ST.blocked, hint: 'يوتيوب / تيك توك / انستجرام / فيسبوك بيحجبوا سيرفرات Cloudflare. استخدم اختصار iOS (بيشتغل من جوالك) من صفحة الاختصارات.' },
        note: 'المنصة دي بتحجب التحميل من السيرفرات. استخدم اختصار iOS من صفحة "الاختصارات".',
      });
    }
    const r = await safeFetch(url.href, env, { headers: { 'User-Agent': UA, 'Accept-Language': 'en-US,en;q=0.9', Accept: 'text/html,application/xhtml+xml,*/*;q=0.8' } }, 9000);
    const ct = (r.headers.get('content-type') || '').toLowerCase();
    const final = r.finalUrl;
    let t0; try { t0 = decodeURIComponent(final.pathname.split('/').pop() || final.hostname); } catch (e) { t0 = final.hostname; }
    if (!r.ok) {
      try { await r.body.cancel(); } catch (e) {}
      const blocked = [401, 403, 429, 503].includes(r.status);
      return json({ title: t0, items: [], status: { code: blocked ? 'upstream_blocked' : 'http_' + r.status, text: blocked ? 'الموقع رفض الطلب من السيرفر (' + r.status + '): غالبا بيحجب سيرفرات الاستضافة' : 'الصفحة رجّعت خطأ ' + r.status, hint: blocked ? 'جرّب اختصار iOS من صفحة الاختصارات.' : '' } });
    }
    const isM3U8 = /mpegurl/.test(ct) || /\.m3u8(\?|#|$)/i.test(final.pathname + final.search);
    const isMPD = /dash\+xml/.test(ct) || /\.mpd(\?|#|$)/i.test(final.pathname);
    if (isM3U8 || isMPD) {
      try { await r.body.cancel(); } catch (e) {}
      const res = await buildResult({ items: [{ url: final.href, kind: 'video', hls: isM3U8, dash: isMPD }], flags: {} }, env);
      return json({ title: t0, thumbnail: '', ...res }, 200, 'public, max-age=15');
    }
    if (/^(video|audio)\//.test(ct) || /ogg|octet-stream/.test(ct)) {
      const len = +(r.headers.get('content-length') || 0);
      try { await r.body.cancel(); } catch (e) {}
      const kind = /^audio|ogg/.test(ct) ? 'audio' : 'video';
      const mime = ct.split(';')[0];
      const items = finishItems([{ url: final.href, kind, mime, size: len > 2048 ? len : 0, ok: true }]);
      return json({ title: t0, thumbnail: '', items, status: ST.direct }, 200, 'public, max-age=60');
    }
    const html = await readText(r, MAX_HTML);
    const parsed = parseHtml(html, final.href);
    const res = await buildResult(parsed, env);
    return json({ title: parsed.title || t0, thumbnail: parsed.thumbnail || '', ...res, note: res.status.text }, 200, res.items.length ? 'public, max-age=60' : 'no-store');
  } catch (e) {
    if (e instanceof UserError) return json({ error: e.message, items: [], status: { code: e.code, text: e.message, hint: e.hint || '' } });
    return json({ error: 'حصل خطأ غير متوقع في الاستخراج', items: [], status: { code: 'internal', text: 'حصل خطأ غير متوقع في الاستخراج' } });
  }
}
/** Shortcut backend: the phone fetched the page itself (its own IP) and posts the html here to be parsed. */
async function parseEndpoint(req, env) {
  if (req.method !== 'POST') return json({ error: 'POST فقط', items: [] }, 405);
  try {
    const len = +(req.headers.get('content-length') || 0);
    if (len > 4000000) return json({ error: 'الصفحة كبيرة جدا', items: [] }, 413);
    const raw = (await req.text()).slice(0, 4000000);
    let body;
    try { body = JSON.parse(raw); } catch (e) { body = { html: raw }; }
    const base = checkUrl(body.url || 'https://example.com/', env).href;
    const html = typeof body.html === 'string' ? body.html : '';
    const urls = Array.isArray(body.urls) ? body.urls.slice(0, 30) : [];
    const parsed = parseHtml(html, base);
    for (const u of urls) { try { const a = new URL(String(u), base).href; if (/^https?:/.test(a) && !parsed.items.find(x => x.url === a)) parsed.items.push({ url: a, kind: /\.(m4a|mp3|aac)(\?|$)/i.test(a) ? 'audio' : 'video', src: 'phone' }); } catch (e) {} }
    const res = await buildResult(parsed, env, { lenient: true });
    return json({ title: parsed.title, thumbnail: parsed.thumbnail, ...res });
  } catch (e) {
    const m = e instanceof UserError ? e.message : 'خطأ غير متوقع';
    return json({ error: m, items: [], status: { code: (e && e.code) || 'internal', text: m } });
  }
}
async function hlsEndpoint(q, env) {
  try {
    const pl = await loadPlaylist(q.get('url'), env);
    if (pl.type === 'master') return json({ type: 'master', variants: pl.variants, audio: pl.audio, encrypted: pl.encrypted, drm: pl.drm }, 200, 'public, max-age=15');
    const tooBig = pl.segments.length > MAX_SEGMENTS;
    return json({
      type: 'media', live: pl.live, encrypted: pl.encrypted, drm: pl.drm, keyMethod: pl.keyMethod, fmp4: pl.fmp4, map: pl.map, byterange: pl.byterange,
      duration: pl.duration, count: Math.min(pl.segments.length, MAX_SEGMENTS), tooBig, segments: pl.segments.slice(0, MAX_SEGMENTS),
    }, 200, pl.live ? 'no-store' : 'public, max-age=15');
  } catch (e) {
    const m = e instanceof UserError ? e.message : 'خطأ غير متوقع';
    return json({ error: m, code: (e && e.code) || 'internal' }, 200);
  }
}

/* --------------------------------------------------------------- download */
function extOf(url, ct) {
  const m = url.pathname.match(/\.(mp4|m4v|mov|webm|mp3|m4a|aac|ogg|wav|flac|ts|m4s)$/i);
  if (m) return m[1].toLowerCase();
  if (/audio\/mp4|x-m4a/.test(ct)) return 'm4a';
  if (/audio\/mpeg/.test(ct)) return 'mp3';
  if (/webm/.test(ct)) return 'webm';
  if (/mp2t/.test(ct)) return 'ts';
  return /audio/.test(ct) ? 'm4a' : 'mp4';
}
async function dl(req, q, env) {
  try {
    const url = checkUrl(q.get('url'), env);
    const headers = { 'User-Agent': UA, Referer: url.origin + '/', Accept: '*/*' };
    for (const k of ['range', 'if-range', 'if-none-match', 'if-modified-since']) { const v = req.headers.get(k); if (v) headers[k] = v; }
    const r = await safeFetch(url.href, env, { headers }, 15000);
    const status = r.status;
    if (status === 304) return new Response(null, { status: 304, headers: { 'Cache-Control': 'no-store', ...SEC } });
    if (!r.ok && status !== 206 && status !== 416) {
      try { await r.body.cancel(); } catch (e) {}
      const msg = status === 404 || status === 410 ? 'الملف مش موجود أو الرابط انتهت صلاحيته' : [401, 403].includes(status) ? 'المصدر رفض الطلب (' + status + '): غالبا الرابط مربوط بالموقع الأصلي أو انتهت صلاحيته' : 'المصدر رجّع خطأ ' + status;
      return new Response(msg, { status: 502, headers: { 'content-type': 'text/plain; charset=utf-8', 'cache-control': 'no-store', ...SEC } });
    }
    let ct = (r.headers.get('content-type') || '').split(';')[0].trim().toLowerCase();
    const finalUrl = r.finalUrl;
    const ext = extOf(finalUrl, ct);
    if (!ct || ct === 'application/octet-stream' || ct === 'binary/octet-stream' || /^text\//.test(ct) || ct === 'application/x-mpegurl' && ext !== 'm3u8') ct = EXT_MIME[ext] || 'application/octet-stream';
    if (q.get('kind') === 'audio' && ct === 'video/mp4') ct = 'audio/mp4';
    const fext = q.get('kind') === 'audio' && ext === 'mp4' ? 'm4a' : ext;
    const h = new Headers({ 'Content-Type': ct, 'Accept-Ranges': 'bytes', 'Cache-Control': 'no-store', 'Access-Control-Expose-Headers': 'Content-Length, Content-Range, Content-Disposition', ...SEC });
    const enc = r.headers.get('content-encoding');
    for (const k of ['content-range', 'etag', 'last-modified']) { const v = r.headers.get(k); if (v) h.set(k, v); }
    if (!enc) { const v = r.headers.get('content-length'); if (v) h.set('Content-Length', v); }
    let name = (q.get('name') || '').replace(/[^\w\u0600-\u06FF .()-]/g, '').trim().slice(0, 80) || 'kero-download';
    if (q.get('inline') !== '1') h.set('Content-Disposition', 'attachment; filename="kero-download.' + fext + '"; filename*=UTF-8\'\'' + encodeURIComponent(name) + '.' + fext);
    return new Response(req.method === 'HEAD' ? null : r.body, { status, headers: h });
  } catch (e) {
    const m = e instanceof UserError ? e.message : 'خطأ غير متوقع';
    return new Response(m, { status: 400, headers: { 'content-type': 'text/plain; charset=utf-8', 'cache-control': 'no-store', ...SEC } });
  }
}

/* ----------------------------------------------------------------- routing */
const CSP = "default-src 'self'; script-src 'self' 'unsafe-inline'; style-src 'self' 'unsafe-inline'; img-src https: data: blob:; media-src https: blob: 'self'; connect-src 'self'; manifest-src 'self'; worker-src 'self'; frame-ancestors 'none'; base-uri 'none'; form-action 'self'";
function page(body, cache) {
  return new Response(body, { headers: { 'content-type': 'text/html; charset=utf-8', 'cache-control': cache || 'no-cache', 'Content-Security-Policy': CSP, ...SEC } });
}
const MANIFEST = JSON.stringify({
  name: 'Kero Download', short_name: 'Kero DL', lang: 'ar', dir: 'rtl', start_url: '/', scope: '/', display: 'standalone',
  background_color: '#0b1530', theme_color: '#0b1530',
  icons: [{ src: '/icon-192.png', sizes: '192x192', type: 'image/png', purpose: 'any' }, { src: '/icon-512.png', sizes: '512x512', type: 'image/png', purpose: 'any' }, { src: '/icon-512.png', sizes: '512x512', type: 'image/png', purpose: 'maskable' }],
});
const LOGO = '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 100 100"><defs><linearGradient id="g" x1="0" y1="0" x2="1" y2="1"><stop offset="0" stop-color="#ffa63f"/><stop offset="1" stop-color="#b8344f"/></linearGradient></defs><rect x="8" y="8" width="84" height="84" rx="24" fill="url(#g)"/><rect x="41" y="24" width="18" height="30" rx="3" fill="#fff"/><polygon points="26,50 74,50 50,74" fill="#fff"/><rect x="28" y="77" width="44" height="5" rx="2.5" fill="#fff"/></svg>';
function icon(buf) { return new Response(buf, { headers: { 'content-type': 'image/png', 'cache-control': 'public, max-age=31536000, immutable', ...SEC } }); }

async function handler(req, env) {
  const u = new URL(req.url);
  const p = u.pathname;
  if (p === '/api/extract') {
    if (await limited(env, 'RL_EXTRACT', req, 10)) return tooMany();
    return extract(u.searchParams.get('url'), env);
  }
  if (p === '/api/parse') {
    if (await limited(env, 'RL_EXTRACT', req, 10)) return tooMany();
    return parseEndpoint(req, env);
  }
  if (p === '/api/hls') {
    if (await limited(env, 'RL_HLS', req, 40)) return tooMany();
    return hlsEndpoint(u.searchParams, env);
  }
  if (p === '/api/dl') {
    if (req.method !== 'GET' && req.method !== 'HEAD') return new Response('GET فقط', { status: 405 });
    if (await limited(env, 'RL_DL', req, 400)) return new Response('طلبات كتير، استنى دقيقة', { status: 429, headers: { 'content-type': 'text/plain; charset=utf-8' } });
    return dl(req, u.searchParams, env);
  }
  if (p === '/sw.js') return new Response(SW, { headers: { 'content-type': 'application/javascript; charset=utf-8', 'cache-control': 'no-cache', ...SEC } });
  if (p === '/manifest.webmanifest') return new Response(MANIFEST, { headers: { 'content-type': 'application/manifest+json', 'cache-control': 'public, max-age=86400', ...SEC } });
  if (p === '/logo.svg' || p === '/favicon.ico') return new Response(LOGO, { headers: { 'content-type': 'image/svg+xml', 'cache-control': 'public, max-age=86400', ...SEC } });
  if (p === '/icon-192.png') return icon(ICON192);
  if (p === '/icon-512.png') return icon(ICON512);
  if (p === '/apple-touch-icon.png' || p === '/apple-touch-icon-precomposed.png') return icon(ICON180);
  if (p === '/shortcuts') return page(SHORTCUTS);
  if (p === '/' || p === '/index.html') return page(HTML);
  return new Response('Not found', { status: 404, headers: { 'content-type': 'text/plain; charset=utf-8', ...SEC } });
}
export default { fetch: handler };
export { parseM3U8, parseMPD, parseHtml, checkUrl };
