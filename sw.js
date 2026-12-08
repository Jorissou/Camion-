var CACHE='camion-v10';
var FILES=['./','index.html','config.js','manifest.json','icon-192.png','icon-512.png','apple-touch-icon.png','badge.png'];
self.addEventListener('install',function(e){e.waitUntil(caches.open(CACHE).then(function(c){return c.addAll(FILES)}).then(function(){return self.skipWaiting()}))});
self.addEventListener('activate',function(e){e.waitUntil(caches.keys().then(function(ks){return Promise.all(ks.filter(function(k){return k.indexOf('camion-')===0&&k!==CACHE}).map(function(k){return caches.delete(k)}))}).then(function(){return self.clients.claim()}))});
self.addEventListener('fetch',function(e){
  var u=new URL(e.request.url);
  if(e.request.method!=='GET'||u.origin!==location.origin)return;
  // réseau d'abord (toujours la dernière version), cache en secours hors connexion
  e.respondWith(fetch(e.request).then(function(r){var c=r.clone();caches.open(CACHE).then(function(x){x.put(e.request,c)});return r}).catch(function(){return caches.match(e.request).then(function(m){return m||caches.match('index.html')})}));
});
// Notification du matin envoyée par Supabase
self.addEventListener('push',function(e){
  var d={};try{d=e.data?e.data.json():{}}catch(x){d={body:e.data?e.data.text():''}}
  e.waitUntil(self.registration.showNotification(d.title||'Stock du camion',{body:d.body||'',icon:'icon-192.png',badge:'badge.png',tag:'camion-rappel',renotify:true,data:{url:'./?vue=racheter'}}));
});
self.addEventListener('notificationclick',function(e){
  e.notification.close();
  var url=new URL((e.notification.data&&e.notification.data.url)||'./',self.registration.scope).href;
  e.waitUntil(clients.matchAll({type:'window',includeUncontrolled:true}).then(function(ws){
    for(var i=0;i<ws.length;i++){if(ws[i].url.indexOf(self.registration.scope)===0&&'focus' in ws[i]){ws[i].navigate(url);return ws[i].focus()}}
    return clients.openWindow(url);
  }));
});
