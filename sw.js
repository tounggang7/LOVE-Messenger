
const CACHE_NAME="love-messenger-v10";
const STATIC_ASSETS=["./","./index.html","./style.css","./config.js","./app.js","./sw-register.js","./manifest.json","./assets/love-icon.svg","./assets/icon-192.png","./sw.js"];

self.addEventListener("install",(event)=>{
 event.waitUntil(caches.open(CACHE_NAME).then((cache)=>cache.addAll(STATIC_ASSETS)).then(()=>self.skipWaiting()));
});

self.addEventListener("activate",(event)=>{
 event.waitUntil(caches.keys().then((keys)=>Promise.all(keys.filter((key)=>key!==CACHE_NAME).map((key)=>caches.delete(key)))).then(()=>self.clients.claim()));
});

self.addEventListener("fetch",(event)=>{
 const request=event.request;
 if(request.method!=="GET")return;
 const url=new URL(request.url);
 if(url.origin!==self.location.origin)return;
 event.respondWith(
  fetch(request).then((response)=>{
   if(response.ok){
    const copy=response.clone();
    caches.open(CACHE_NAME).then((cache)=>cache.put(request,copy));
   }
   return response;
  }).catch(()=>caches.match(request).then((cached)=>cached||caches.match("./index.html")))
 );
});

self.addEventListener("push", (event) => {
  let data = {};
  try {
    data = event.data ? event.data.json() : {};
  } catch (error) {
    data = { body: event.data ? event.data.text() : "" };
  }

  event.waitUntil((async () => {
    // Une fenêtre visible reçoit déjà le message en direct : on n'affiche pas de doublon.
    const windows = await clients.matchAll({ type: "window", includeUncontrolled: true });
    if (windows.some((client) => client.visibilityState === "visible")) return;

    await self.registration.showNotification(data.title || "BARODA MESSENGER", {
      body: data.body || "Nouveau message",
      icon: data.icon || "./assets/icon-192.png",
      badge: "./assets/icon-192.png",
      // Une seule notification par discussion : la suivante remplace la précédente.
      tag: data.tag || "love-messenger",
      renotify: Boolean(data.tag),
      vibrate: [200, 100, 200],
      data: { url: data.url || "./" }
    });
  })());
});

self.addEventListener("notificationclick", (event) => {
  event.notification.close();

  const url = event.notification.data?.url || "./";

  event.waitUntil(
    clients.matchAll({
      type: "window",
      includeUncontrolled: true
    }).then((windows) => {
      for (const client of windows) {
        if ("focus" in client) {
          client.postMessage({ type: "open", url });
          return client.focus();
        }
      }

      return clients.openWindow(url);
    })
  );
});
