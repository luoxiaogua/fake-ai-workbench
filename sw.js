const CACHE = 'personal-os-shell-v5.8-chat-navigation';
const SHELL = ['./', './index.html', './styles.css', './team.css', './team.html', './cloud.html', './src/cloud-panel.js', './src/cloud-client.js', './src/team-panel.js', './src/team-view.js', './src/team-drafts.js', './src/mausbot-panel.js', './src/main.js', './src/opportunities.js', './src/command.js', './src/ai.js', './src/repository.js', './src/storage-panel.js', './src/data.js', './src/seed.js', './src/review.js', './src/finance.js', './src/review-view.js', './src/backup.js', './src/drafts.js', './manifest.webmanifest', './app-icon.svg'];
self.addEventListener('install', event => event.waitUntil(caches.open(CACHE).then(cache=>cache.addAll(SHELL.map(url=>new Request(url,{cache:'reload'})))).then(()=>self.skipWaiting())));
self.addEventListener('activate', event => event.waitUntil(caches.keys().then(keys=>Promise.all(keys.filter(key=>key.startsWith('personal-os-shell-')&&key!==CACHE).map(key=>caches.delete(key)))).then(()=>self.clients.claim())));
self.addEventListener('fetch', event => {
  const url=new URL(event.request.url);
  if(event.request.method!=='GET'||url.origin!==self.location.origin) return;
  // Network first: updates should not leave the app pinned to an old cached version.
  if(!SHELL.some(path=>new URL(path,self.location.href).pathname===url.pathname)) return;
  event.respondWith(fetch(event.request,{cache:'no-store'}).then(response=>{
    if(response.ok){const copy=response.clone();event.waitUntil(caches.open(CACHE).then(cache=>cache.put(event.request,copy)));}
    return response;
  }).catch(async()=> (await caches.match(event.request)) || (event.request.mode==='navigate'?caches.match('./index.html'):Response.error())));
});
