// RATHWAY service worker: कोई कैश नहीं (हमेशा ताज़ा फ़ाइलें) + नोटिफ़िकेशन
self.addEventListener('install',function(){self.skipWaiting()});
self.addEventListener('activate',function(e){e.waitUntil(caches.keys().then(function(k){return Promise.all(k.map(function(n){return caches.delete(n)}))}).then(function(){return self.clients.claim()}))});
self.addEventListener('fetch',function(e){if(e.request.mode==='navigate'){e.respondWith(fetch(e.request).catch(function(){return new Response('<meta charset=utf-8><body style="font-family:sans-serif;text-align:center;padding:40px"><h2>इंटरनेट नहीं है</h2><p>कनेक्शन चेक करके दोबारा खोलें</p>',{headers:{'Content-Type':'text/html; charset=utf-8'}})}))}});
self.addEventListener('push',function(e){
 var d={};try{d=e.data?e.data.json():{}}catch(x){d={title:'RATHWAY',body:e.data?e.data.text():''}}
 e.waitUntil(self.registration.showNotification(d.title||'RATHWAY',{body:d.body||'',tag:d.tag||'rathway',renotify:true,requireInteraction:true,vibrate:[300,150,300,150,300],icon:'/icons/icon-192.png',badge:'/icons/icon-192.png',data:{url:d.url||'/'}}))});
self.addEventListener('notificationclick',function(e){
 e.notification.close();var url=(e.notification.data&&e.notification.data.url)||'/';
 e.waitUntil(self.clients.matchAll({type:'window',includeUncontrolled:true}).then(function(l){for(var i=0;i<l.length;i++){if('focus' in l[i])return l[i].focus()}return self.clients.openWindow(url)}))});
