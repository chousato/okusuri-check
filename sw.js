// 全ファイルを同じ版で揃え、旧画面の終了後に切り替える。
const PREFIX = 'okusuri-v2:'+self.registration.scope+':';
const CACHE=PREFIX+'2.0.5';
const ASSETS = [
  './js/sync.js','./js/integrity.js',
  './js/plan.js','./js/backup.js','./js/records.js',
  './',
  './index.html',
  './style.css',
  './manifest.json',
  './icons/icon-180.png',
  './icons/icon-192.png',
  './icons/icon-512.png',
  './js/app.js',
  './js/filestore.js',
  './js/ui.js',
  './js/db.js',
  './js/rules.js',
  './js/jahis.js',
  './js/qr.js',
  './js/ocr.js',
  './js/receipt.js',
  './js/photo.js',
  './js/screens/today.js',
  './js/screens/calendar.js',
  './js/screens/day.js',
  './js/screens/meds.js',
  './js/screens/medform.js',
  './js/screens/qrscan.js',
  './js/screens/ocrscan.js',
  './js/screens/settings.js',
  './lib/zxing/zxing-reader.js',
  './lib/zxing/zxing_reader.wasm',
  './lib/tesseract/tesseract.min.js',
  './lib/tesseract/worker.min.js',
  './lib/tesseract/core/tesseract-core-simd-lstm.wasm.js',
  './lib/tesseract/core/tesseract-core-lstm.wasm.js',
  './lib/tesseract/lang/jpn.traineddata.gz',
];

const urls=ASSETS.map(p=>new URL(p,self.registration.scope).href);
self.addEventListener('install',event=>event.waitUntil((async()=>{
  const responses=await Promise.all(urls.map(async url=>{
    const r=await fetch(url,{cache:'reload'});
    const type=r.headers.get('content-type')||'';
    // .gz（文字読み取りの辞書）は、配信元によって application/gzip か application/octet-stream になる。
    const expected=url.endsWith('.js')?/javascript/:url.endsWith('.wasm')?/application\/wasm/:
      url.endsWith('.gz')?/application\/(?:x-)?gzip|application\/octet-stream/:
      url.endsWith('.css')?/text\/css/:url.endsWith('.png')?/image\/png/:url.endsWith('.json')?/json/:/html/;
    if(!r.ok||!expected.test(type))throw Error('配信内容を確認してください。');
    return r;
  }));
  const cache=await caches.open(CACHE);
  await Promise.all(urls.map((url,i)=>cache.put(url,responses[i])));
})()));
self.addEventListener('activate',event=>event.waitUntil((async()=>{
  for(const key of await caches.keys())if(key.startsWith(PREFIX)&&key!==CACHE)await caches.delete(key);
  await self.clients.claim();
})()));
self.addEventListener('fetch',event=>{
  const req=event.request;
  if(req.method!=='GET') return;
  const url=new URL(req.url);
  url.search='';url.hash='';
  if(!urls.includes(url.href))return;
  event.respondWith((async()=>{
    const cache=await caches.open(CACHE);
    const hit=await cache.match(url.href);
    if(hit)return hit;
    return fetch(req);
  })());
});
