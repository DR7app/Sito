/*
 * 22/12/2026: service worker SOLO per le notifiche DR7 (Web Push).
 * Nessuna cache, nessun fetch: il sito funziona esattamente come prima.
 * Si registra solo quando il cliente preme "Attiva notifiche".
 */
self.addEventListener('install', function () { self.skipWaiting(); });
self.addEventListener('activate', function (e) { e.waitUntil(self.clients.claim()); });

self.addEventListener('push', function (event) {
  var dati = {};
  try { dati = event.data ? event.data.json() : {}; } catch (e) { dati = { titolo: 'DR7', testo: event.data ? event.data.text() : '' }; }
  var titolo = dati.titolo || 'DR7';
  var opzioni = {
    body: dati.testo || '',
    icon: '/favicon-192x192.png',
    badge: '/favicon-192x192.png',
    image: dati.immagine || undefined,
    tag: dati.tag || undefined,
    data: { link: dati.link || '/' },
  };
  event.waitUntil(self.registration.showNotification(titolo, opzioni));
});

self.addEventListener('notificationclick', function (event) {
  event.notification.close();
  var link = (event.notification.data && event.notification.data.link) || '/';
  var url = new URL(link, self.location.origin).href;
  event.waitUntil(
    self.clients.matchAll({ type: 'window', includeUncontrolled: true }).then(function (lista) {
      for (var i = 0; i < lista.length; i++) {
        if (lista[i].url.indexOf(self.location.origin) === 0 && 'focus' in lista[i]) {
          lista[i].navigate(url);
          return lista[i].focus();
        }
      }
      return self.clients.openWindow(url);
    })
  );
});
