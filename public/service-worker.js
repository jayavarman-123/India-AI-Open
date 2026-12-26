const version = 'krikbuzz-shell-v15';
const matchCache = 'krikbuzz-match-data-v1';
const shell = ['/', '/demo', '/cricket.js', '/hub.css', '/reference-ui.js', '/styles.css', '/app.js', '/ask.js', '/engagement.js', '/voice-recording.js', '/match-search.js', '/match-details.js', '/over-data.js', '/browser-account.js', '/stadium.jpg', '/flag-india.svg', '/flag-australia.svg', '/manifest.webmanifest', '/icon-192.png', '/icon-512.png'];
const internationalMatch = /^\/api\/international(?:\/(?:wiki-[a-f0-9]{20}|(?:cs|sr)-\d{1,20}))?$/;

self.addEventListener('install', event => {
  event.waitUntil(caches.open(version).then(cache => cache.addAll(shell)).then(() => self.skipWaiting()));
});

self.addEventListener('activate', event => {
  event.waitUntil((async () => {
    const keys = await caches.keys();
    await Promise.all(keys.filter(key => key.startsWith('krikbuzz-shell-') && key !== version).map(key => caches.delete(key)));
    await self.clients.claim();
  })());
});

self.addEventListener('fetch', event => {
  const url = new URL(event.request.url);
  if (event.request.method !== 'GET' || url.origin !== self.location.origin) return;
  if (!url.search && internationalMatch.test(url.pathname)) {
    const cache = caches.open(matchCache).catch(() => null);
    event.respondWith((async () => {
      try {
        const response = await fetch(event.request, { signal: AbortSignal.timeout(6500) });
        if (response.ok) {
          const copy = response.clone();
          await cache.then(async store => {
            if (!store) return;
            await store.put(url.pathname, copy);
            const scorecards = (await store.keys()).filter(request => new URL(request.url).pathname !== '/api/international');
            await Promise.all(scorecards.slice(0, Math.max(0, scorecards.length - 20)).map(request => store.delete(request)));
          }).catch(() => {});
        }
        return response;
      } catch {
        const saved = await cache.then(store => store?.match(url.pathname)).catch(() => null);
        if (!saved) return Response.error();
        const headers = new Headers(saved.headers);
        headers.set('X-Krikbuzz-Offline', '1');
        return new Response(saved.body, { status: saved.status, headers });
      }
    })());
    return;
  }
  if (!shell.includes(url.pathname)) return;
  event.respondWith((async () => {
    const cache = await caches.open(version);
    const key = url.pathname;
    try {
      const response = await fetch(event.request);
      if (response.ok) await cache.put(key, response.clone()).catch(() => {});
      return response;
    } catch {
      return await cache.match(key) ?? Response.error();
    }
  })());
});

self.addEventListener('push', event => {
  let message;
  try {
    message = event.data?.json();
  } catch {
    return;
  }
  if (message?.type !== 'wicket' || !Number.isSafeInteger(message.seq) ||
      typeof message.title !== 'string' || typeof message.body !== 'string') return;
  event.waitUntil(self.registration.showNotification(message.title, {
    body: message.body, icon: '/icon-192.png', tag: 'wicket-' + message.seq,
  }));
});

self.addEventListener('notificationclick', event => {
  event.notification.close();
  event.waitUntil((async () => {
    const windows = await self.clients.matchAll({ type: 'window', includeUncontrolled: true });
    const match = windows.find(client => {
      const url = new URL(client.url);
      return url.origin === self.location.origin && url.pathname === '/demo';
    });
    if (match) return match.focus();
    return self.clients.openWindow('/demo#match');
  })());
});
