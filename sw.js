// Bump the version when the app changes. Never cache API results or commands.
const CACHE='pump-controller-shell-v7';
const ASSETS=['./','./index.html','./styles.css?v=7','./app.js?v=7','./api.js?v=7','./protocol.js?v=7','./manifest.webmanifest','./icon.svg'];
self.addEventListener('install',event=>event.waitUntil(
  caches.open(CACHE).then(c=>c.addAll(ASSETS)).then(()=>self.skipWaiting())
));
self.addEventListener('activate',event=>event.waitUntil(caches.keys().then(keys=>Promise.all(
  keys.filter(key=>(key.startsWith('pump-controller-shell-')||key.startsWith('feed-reader-shell-'))&&key!==CACHE).map(key=>caches.delete(key))
)).then(()=>self.clients.claim())));
self.addEventListener('fetch',event=>{
  const url=new URL(event.request.url);
  if(event.request.method!=='GET'||url.origin!==self.location.origin||!url.href.startsWith(self.registration.scope))return;
  event.respondWith(fetch(event.request).catch(()=>caches.match(event.request).then(cached=>cached||Response.error())));
});
