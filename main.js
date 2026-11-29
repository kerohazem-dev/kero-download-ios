const UA='Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.0 Mobile/15E148 Safari/604.1';
const HTML="<!doctype html>\n<html lang=\"ar\" dir=\"rtl\"><head>\n<meta charset=\"utf-8\">\n<meta name=\"viewport\" content=\"width=device-width,initial-scale=1,viewport-fit=cover\">\n<title>Kero Download</title>\n<style>\n:root{color-scheme:dark}\nbody{margin:0;font-family:-apple-system,system-ui,sans-serif;background:#0b1530;color:#fff;padding:20px;padding-top:max(20px,env(safe-area-inset-top))}\nh1{margin:0 0 4px;font-size:26px;background:linear-gradient(90deg,#ff9a3c,#c0394f);-webkit-background-clip:text;color:transparent}\np.s{margin:0 0 16px;color:#9fb0d6;font-size:14px}\ninput{width:100%;box-sizing:border-box;padding:14px;border-radius:12px;border:1px solid #2a3a66;background:#121e3f;color:#fff;font-size:16px;direction:ltr}\nbutton,a.b{display:block;width:100%;box-sizing:border-box;text-align:center;margin-top:10px;padding:14px;border:0;border-radius:12px;background:linear-gradient(90deg,#ff9a3c,#c0394f);color:#fff;font-size:16px;font-weight:600;text-decoration:none}\nbutton.g,a.g{background:#1c2b57}\n.card{background:#121e3f;border-radius:14px;padding:12px;margin-top:12px;word-break:break-all}\n.card small{color:#9fb0d6;direction:ltr;display:block;margin-bottom:6px}\n.tip{background:#2a2410;border:1px solid #6b5a1a;border-radius:12px;padding:10px;margin-top:14px;font-size:13px;line-height:1.6;color:#ffe08a}\n#msg{margin-top:12px;color:#ffb4b4}\nfooter{margin-top:24px;text-align:center;color:#6f80aa;font-size:12px}\n</style></head><body>\n<h1>Kero Download</h1>\n<p class=\"s\">الصق رابط صفحة أو ملف فيديو/صوت</p>\n<input id=\"u\" type=\"url\" inputmode=\"url\" placeholder=\"https://...\" autocapitalize=\"off\" autocorrect=\"off\">\n<button id=\"go\">بحث عن ملفات للتحميل</button>\n<div id=\"msg\"></div>\n<div id=\"out\"></div>\n<div class=\"tip\" id=\"tip\">افتح الموقع من Safari مباشرة (مش من الأيقونة على الشاشة الرئيسية)، لأن آيفون بيمنع التحميل داخل التطبيقات المضافة للشاشة. بعد الضغط على تحميل، الملف بيتحفظ في تطبيق الملفات (Files) ← Downloads.</div>\n<footer>creat by KeRo Hazem</footer>\n<script>\nconst $=id=>document.getElementById(id);\nconst standalone = navigator.standalone===true || matchMedia('(display-mode: standalone)').matches;\nif(standalone) $('tip').textContent='⚠️ أنت فاتح من أيقونة الشاشة الرئيسية. التحميل هنا بيفشل على آيفون. افتح نفس الرابط من Safari مباشرة، أو استخدم زر \"مشاركة\" لكل ملف.';\nconst q=new URLSearchParams(location.search).get('url')||new URLSearchParams(location.search).get('text');\nif(q){$('u').value=q;setTimeout(go,100)}\n$('go').onclick=go;\nasync function go(){\n  const v=$('u').value.trim(); if(!v)return;\n  $('msg').textContent='جاري البحث...'; $('out').innerHTML='';\n  try{\n    const r=await fetch('/api/extract?url='+encodeURIComponent(v)); const d=await r.json();\n    if(d.error){$('msg').textContent=d.error;return}\n    $('msg').textContent=d.note||'';\n    const t=d.title||'kero-download';\n    d.items.forEach((it,i)=>{\n      const c=document.createElement('div');c.className='card';\n      const sm=document.createElement('small');sm.textContent=(it.kind==='audio'?'🎵 ':'🎬 ')+it.label+' '+it.url.slice(0,70);c.appendChild(sm);\n      if(it.hls){const p=document.createElement('div');p.textContent='بث HLS (m3u8): مش ممكن حفظه كملف واحد من الويب.';c.appendChild(p)}\n      else{\n        const a=document.createElement('a');a.className='b';a.textContent='تحميل إلى الملفات';\n        a.href='/api/dl?url='+encodeURIComponent(it.url)+'&name='+encodeURIComponent(t);c.appendChild(a);\n        if(navigator.share){const b=document.createElement('button');b.className='g';b.textContent='مشاركة / حفظ (لحد 300MB تقريبا)';\n          b.onclick=async()=>{b.textContent='جاري التجهيز...';try{\n            const rr=await fetch('/api/dl?inline=1&url='+encodeURIComponent(it.url));const bl=await rr.blob();\n            const ext=(bl.type.split('/')[1]||'mp4').split(';')[0];\n            const f=new File([bl],'kero-download.'+ext,{type:bl.type});\n            await navigator.share({files:[f]});b.textContent='تم';}catch(e){b.textContent='فشل: '+e.message}};\n          c.appendChild(b)}\n      }\n      $('out').appendChild(c);\n    });\n  }catch(e){$('msg').textContent='خطأ: '+e.message}\n}\n</script></body></html>\n";
const MEDIA=/\.(mp4|m4v|mov|webm|m3u8|mp3|m4a|aac|ogg|wav|flac)(\?|#|$)/i;
function unesc(s){return s.replace(/\\u002F/gi,'/').replace(/\\\//g,'/').replace(/&amp;/g,'&').replace(/\\u0026/g,'&').replace(/\\u0025/g,'%');}
function check(u){
  let url;try{url=new URL(u)}catch(e){throw new Error('رابط غير صالح')}
  if(!/^https?:$/.test(url.protocol))throw new Error('http/https فقط');
  const h=url.hostname.toLowerCase();
  if(h==='localhost'||h.endsWith('.local')||h.endsWith('.internal')||/^\[/.test(h)||/^(10|127|0)\./.test(h)||/^169\.254\./.test(h)||/^192\.168\./.test(h)||/^172\.(1[6-9]|2\d|3[01])\./.test(h))throw new Error('عنوان غير مسموح');
  return url;
}
const json=(o)=>new Response(JSON.stringify(o),{headers:{'content-type':'application/json; charset=utf-8','cache-control':'no-store'}});
async function extract(target){
  try{
    const url=check(String(target||'').trim());
    const items=new Map();
    const add=(u,kind,label)=>{try{const abs=new URL(unesc(u),url).href;if(!/^https?:/.test(abs)||items.has(abs))return;items.set(abs,{url:abs,kind,label:label||''})}catch(e){}};
    const r=await fetch(url,{headers:{'User-Agent':UA,'Accept-Language':'en-US,en;q=0.9'},redirect:'follow'});
    const ct=(r.headers.get('content-type')||'').toLowerCase();
    let t0;try{t0=decodeURIComponent(url.pathname.split('/').pop()||url.hostname)}catch(e){t0=url.hostname}
    if(/^(video|audio)\//.test(ct)||/octet-stream/.test(ct)||/mpegurl/.test(ct)){
      const len=r.headers.get('content-length');try{await r.body.cancel()}catch(e){}
      return json({title:t0,items:[{url:url.href,kind:/^audio/.test(ct)?'audio':'video',label:ct+(len?' · '+(len/1048576).toFixed(1)+' MB':''),hls:/mpegurl/.test(ct)}]});
    }
    const html=(await r.text()).slice(0,3000000);
    const tm=html.match(/<meta[^>]+property=["']og:title["'][^>]+content=["']([^"']+)/i)||html.match(/<title[^>]*>([^<]*)/i);
    const title=tm?unesc(tm[1]).trim():t0;
    let m;
    const a=/<meta[^>]+(?:property|name)=["'](og:video(?::secure_url|:url)?|og:audio(?::secure_url)?|twitter:player:stream)["'][^>]+content=["']([^"']+)/gi;
    while((m=a.exec(html)))add(m[2],/audio/.test(m[1])?'audio':'video','meta');
    const b=/<meta[^>]+content=["']([^"']+)["'][^>]+(?:property|name)=["'](og:video(?::secure_url|:url)?|og:audio)["']/gi;
    while((m=b.exec(html)))add(m[1],/audio/.test(m[2])?'audio':'video','meta');
    const c=/<(video|audio|source)\b[^>]*?\bsrc=["']([^"']+)["']/gi;
    while((m=c.exec(html)))add(m[2],m[1]==='audio'?'audio':'video',m[1]);
    const d=/"contentUrl"\s*:\s*"([^"]+)"/gi;
    while((m=d.exec(html)))add(m[1],'video','json-ld');
    const e=/"(?:video_url|playable_url|playable_url_quality_hd|browser_native_hd_url|browser_native_sd_url|hd_src|sd_src|src|file|url)"\s*:\s*"(https?:[^"]+?)"/gi;
    while((m=e.exec(html))){const u=unesc(m[1]);if(MEDIA.test(u)||/video|mime_type=video/i.test(u))add(u,'video','page')}
    const f=/https?:\\?\/\\?\/[^\s"'<>\\]+?\.(?:mp4|m4a|mp3|webm|m3u8)(?:\?[^\s"'<>\\]*)?/gi;
    while((m=f.exec(html)))add(m[0],/m4a|mp3/i.test(m[0])?'audio':'video','page');
    const list=[...items.values()].slice(0,30).map(i=>({...i,hls:/\.m3u8/i.test(i.url)}));
    return json({title,items:list,note:list.length?'':'لم أجد ملفات قابلة للتحميل في هذه الصفحة (المواقع الكبيرة مثل يوتيوب وتيك توك غالبا تحجب هذا).'});
  }catch(e){return json({error:String(e.message||e),items:[]})}
}
async function dl(q,req){
  try{
    const url=check(q.get('url')||'');
    const headers={'User-Agent':UA,Referer:url.origin+'/'};
    const rg=req.headers.get('range');if(rg)headers.Range=rg;
    const r=await fetch(url,{headers,redirect:'follow'});
    if(!r.ok&&r.status!==206)return new Response('المصدر رفض الطلب: '+r.status,{status:502});
    const ct=r.headers.get('content-type')||'application/octet-stream';
    let name=(q.get('name')||'').replace(/[^\w\u0600-\u06FF .()-]/g,'').trim().slice(0,80)||'kero-download';
    const ext=(url.pathname.match(/\.(mp4|m4v|mov|webm|mp3|m4a|aac|ogg|wav|flac)$/i)||[])[1]||(/audio/.test(ct)?'m4a':'mp4');
    const h=new Headers({'Content-Type':ct,'Accept-Ranges':'bytes','Access-Control-Allow-Origin':'*'});
    for(const k of['content-length','content-range']){const v=r.headers.get(k);if(v)h.set(k,v)}
    if(q.get('inline')!=='1')h.set('Content-Disposition',"attachment; filename=\"kero-download."+ext+"\"; filename*=UTF-8''"+encodeURIComponent(name)+'.'+ext);
    return new Response(r.body,{status:r.status,headers:h});
  }catch(e){return new Response(String(e.message||e),{status:400})}
}
async function handler(req){
  const u=new URL(req.url);
  if(u.pathname==='/api/extract')return extract(u.searchParams.get('url'));
  if(u.pathname==='/api/dl')return dl(u.searchParams,req);
  return new Response(HTML,{headers:{'content-type':'text/html; charset=utf-8'}});
}
export default {fetch:handler};
if(typeof Deno!=='undefined')Deno.serve(handler);
