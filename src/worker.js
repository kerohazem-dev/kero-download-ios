import HTML from './index.html';
const UA='Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.0 Mobile/15E148 Safari/604.1';
const MEDIA=/\.(mp4|m4v|mov|webm|m3u8|mp3|m4a|aac|ogg|wav|flac)(\?|#|$)/i;
function unesc(s){return s.replace(/\\u002F/gi,'/').replace(/\\\//g,'/').replace(/&lt;/g,'<').replace(/&gt;/g,'>').replace(/&quot;/g,'"').replace(/&#0?39;/g,"'").replace(/&amp;/g,'&').replace(/\\u0026/g,'&').replace(/\\u0025/g,'%');}
function check(u){
  let url;try{url=new URL(u)}catch(e){throw new Error('رابط غير صالح')}
  if(!/^https?:$/.test(url.protocol))throw new Error('http/https فقط');
  const h=url.hostname.toLowerCase();
  if(h==='localhost'||h.endsWith('.local')||h.endsWith('.internal')||/^\[/.test(h)||/^(10|127|0)\./.test(h)||/^169\.254\./.test(h)||/^192\.168\./.test(h)||/^172\.(1[6-9]|2\d|3[01])\./.test(h))throw new Error('عنوان غير مسموح');
  return url;
}
const json=(o)=>new Response(JSON.stringify(o),{headers:{'content-type':'application/json; charset=utf-8','cache-control':'no-store'}});
async function probe(list){
  await Promise.all(list.map(async it=>{
    if(it.hls){it.label='بث HLS';return}
    try{
      const ctl=new AbortController();const tm=setTimeout(()=>ctl.abort(),5000);
      const r=await fetch(it.url,{headers:{'User-Agent':UA,Range:'bytes=0-0',Referer:new URL(it.url).origin+'/'},redirect:'follow',signal:ctl.signal});
      clearTimeout(tm);
      try{await r.body.cancel()}catch(e){}
      const ct=(r.headers.get('content-type')||'').toLowerCase();
      const cr=r.headers.get('content-range');
      const size=cr?+cr.split('/')[1]:+(r.headers.get('content-length')||0);
      if(/^audio\//.test(ct))it.kind='audio';
      it.size=size>1?size:0;
      const fmt=(ct.split('/')[1]||'').split(';')[0].replace('mpeg','mp3').toUpperCase();
      it.label=[fmt,it.size?(it.size/1048576).toFixed(1)+' MB':''].filter(Boolean).join(' · ')||it.kind;
      it.ok=(r.ok||r.status===206)&&!/^text\/|json|xml/.test(ct);
    }catch(e){it.label=it.label||it.kind;it.ok=true}
  }));
  const ok=list.filter(i=>i.ok!==false);
  ok.sort((a,b)=>(b.size||0)-(a.size||0));
  const firstVideo=ok.find(i=>i.kind==='video'&&!i.hls);if(firstVideo&&ok.filter(i=>i.kind==='video').length>1)firstVideo.best=true;
  return ok;
}
async function extract(target){
  try{
    const url=check(String(target||'').trim());
    if(/(^|\.)(youtube\.com|youtu\.be|tiktok\.com|instagram\.com|facebook\.com|fb\.watch)$/.test(url.hostname.toLowerCase()))return json({title:url.hostname,items:[],note:'المنصة دي (يوتيوب / تيك توك / انستجرام / فيسبوك) بتحجب التحميل من السيرفرات، فمش هتشتغل هنا. جرب روابط ملفات فيديو/صوت مباشرة أو مواقع تانية.'});
    const items=new Map();
    const add=(u,kind,label)=>{try{const abs=new URL(unesc(u),url).href;if(!/^https?:/.test(abs)||items.has(abs))return;items.set(abs,{url:abs,kind,label:label||''})}catch(e){}};
    const r=await fetch(url,{headers:{'User-Agent':UA,'Accept-Language':'en-US,en;q=0.9'},redirect:'follow'});
    const ct=(r.headers.get('content-type')||'').toLowerCase();
    let t0;try{t0=decodeURIComponent(url.pathname.split('/').pop()||url.hostname)}catch(e){t0=url.hostname}
    if(/^(video|audio)\//.test(ct)||/ogg|octet-stream/.test(ct)||/mpegurl/.test(ct)){
      const len=r.headers.get('content-length');try{await r.body.cancel()}catch(e){}
      return json({title:t0,items:[{url:url.href,kind:/^audio|ogg/.test(ct)?'audio':'video',label:ct+(len>2048?' · '+(len/1048576).toFixed(1)+' MB':''),hls:/mpegurl/.test(ct)}]});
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
    const list=await probe([...items.values()].slice(0,20).map(i=>({...i,hls:/\.m3u8/i.test(i.url)})));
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
