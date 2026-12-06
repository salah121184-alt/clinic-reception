// «مساعدي» service worker: shows the push notifications and opens the chat when tapped.
self.addEventListener('install', () => self.skipWaiting());
self.addEventListener('activate', e => e.waitUntil(self.clients.claim()));
self.addEventListener('push', e => {
  let m = {};
  try { m = e.data ? e.data.json() : {}; } catch { m = { title: 'My Assistant', body: e.data?.text() }; }
  e.waitUntil((async () => {
    await self.registration.showNotification(m.title || 'My Assistant', {
      body: m.body || '', tag: m.tag, renotify: true, icon: 'icons/icon-192.png', badge: 'icons/icon-192.png',
      data: { url: m.url || './doctor.html' }, dir: 'auto',
    });
    if (navigator.setAppBadge) { const n = (await self.registration.getNotifications()).length; navigator.setAppBadge(n).catch(() => {}); }
  })());
});
self.addEventListener('notificationclick', e => {
  e.notification.close();
  const url = new URL(e.notification.data?.url || './doctor.html', self.registration.scope).href;
  e.waitUntil((async () => {
    const all = await self.clients.matchAll({ type: 'window', includeUncontrolled: true });
    for (const c of all) if (c.url.includes('doctor.html')) { await c.focus(); c.postMessage({ open: url }); return; }
    await self.clients.openWindow(url);
  })());
});
